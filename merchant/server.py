#!/usr/bin/env python3
"""Demo merchant for the Guarded Agent Wallet (Stellar testnet) — stdlib only.

One command to start:

    python3 merchant/server.py            # listens on http://127.0.0.1:8000

Endpoints:
    GET  /  (or /item)   HTML page: the item, its price, vault/merchant addresses.
    GET  /status         JSON: price, caps, vault, merchant, guard parameters.
    POST /buy            Charge exactly 0.01 USDC (100,000 smallest units).
                         Settles by calling the guarded vault's ``pay`` on
                         Stellar testnet (via scripts/testnet-invoke.py) and
                         verifies the transaction on Horizon before answering.

Response JSON (POST /buy):
    {"outcome": "settled", "tx_hash": "<64-hex>", "ledger": 6285xxx,
     "reason": null, "amount": 100000, "amount_usdc": "0.01",
     "recipient": "<merchant G...>", "vault": "<vault C...>",
     "guard": {"max_staleness_a": 3600, "max_staleness_b": 43200, "max_deviation_bps": 200},
     "policy": "per_tx_cap=50000000 daily_cap=200000000 spent_today_before=100000000"}
  or, on a block:
    {"outcome": "blocked", "tx_hash": null, "ledger": null,
     "reason": "PriceGuardBlocked", "detail": "<vault revert text>",
     "amount": ..., ...}

What is real vs simulated — see merchant/README.md. Short version: the
USDC movement is a REAL on-chain vault ``pay`` on Stellar testnet, verified
against Horizon; the "merchant" itself is a demo HTTP server, not a real
x402/MPP facilitator (those settle by direct SAC transfer and would bypass
this vault's guard/caps — see README.md).

No secrets are read, printed or logged here. The vault ``pay`` is signed by
scripts/testnet-invoke.py using the owner's Stellar CLI identity, exactly as
in the Phase 1-3 proofs. This server never touches that identity file.
"""
import json
import os
import re
import subprocess
import sys
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# --- Configuration (all testnet, all public values) ---------------------------
VAULT = "CDGSYZ72HPEUFCJH2W7FWUN4K3S4YZXTUG6YZ2NF4YQVRH5FHOQYVVOP"  # vault #7
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"
USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"

PRICE_UNITS = 100_000          # 0.01 USDC at 7 decimals — the ONLY amount sold
PRICE_USDC = "0.01"
PER_TX_CAP = 50_000_000        # 5 USDC (vault #7 get_config, verified live)
DAILY_CAP = 200_000_000        # 20 USDC (vault #7 get_config, verified live)
MAX_STALENESS_A = 3600         # Reflector bound (s) — Phase 7 per-feed guard
MAX_STALENESS_B = 43200        # RedStone bound (s) — Phase 7, final, measured
MAX_DEVIATION_BPS = 200

ITEM_NAME = "Guarded Wallet demo item"
ITEM_DESCRIPTION = "One demo download — 0.01 testnet USDC, paid through the guarded vault."

HORIZON = "https://horizon-testnet.stellar.org"
REPO_ROOT = Path(__file__).resolve().parent.parent
INVOKE_SCRIPT = REPO_ROOT / "scripts" / "testnet-invoke.py"
# Python with stellar-sdk installed (see docs/RUN.md); override with env.
INVOKE_PYTHON = os.environ.get(
    "MERCHANT_INVOKE_PYTHON", "/tmp/stellar-venv/bin/python")

# --- Vault revert classification ----------------------------------------------
# Contract error codes (contracts/guarded_wallet): #5 RecipientNotAllowed,
# #6 OverPerTxCap, #7 OverDailyCap, #10 Expired, #11 BadCap,
# #12 PriceGuardBlocked. A Soroban revert is never submitted, so a blocked
# pay has NO tx hash — the simulation error + diagnostic event is the proof.
ERROR_NAMES = {
    5: "RecipientNotAllowed",
    6: "OverPerTxCap",
    7: "OverDailyCap",
    10: "Expired",
    11: "BadCap",
    12: "PriceGuardBlocked",
}

_TX_HASH_RE = re.compile(r"tx hash: ([0-9a-f]{64})")
_UINT64_RE = re.compile(r"uint64=(\d+)")
_ERROR_CODE_RE = re.compile(r"Error\(Contract, #(\d+)\)")


def parse_tx_hash(text):
    """Extract the 64-hex tx hash printed by testnet-invoke.py, or None."""
    m = _TX_HASH_RE.search(text or "")
    return m.group(1) if m else None


def parse_spent_today(text):
    """Extract spent_today from a get_spent_today simulation result, or None."""
    m = _UINT64_RE.search(text or "")
    return int(m.group(1)) if m else None


def classify_revert(text):
    """Map a vault revert / simulation error to (reason, detail).

    Returns (reason, detail) where reason is the contract error name
    (e.g. "PriceGuardBlocked") or "UnknownRevert", and detail keeps the
    diagnostic fragment (incl. the blocked:price reason symbol such as
    ``stale`` / ``deviation`` when present) so the caller never has to
    guess why the pay was blocked.
    """
    text = text or ""
    m = _ERROR_CODE_RE.search(text)
    reason = ERROR_NAMES.get(int(m.group(1)), "UnknownRevert") if m else "UnknownRevert"
    detail = text.strip().replace("\n", " ")[:600]
    for symbol in ("stale", "deviation", "missing", "unconfigured",
                   "call_failed", "nonpositive"):
        if symbol in text:
            detail = f"{reason}: guard reason {symbol}. {detail}"
            break
    return reason, detail


def validate_amount(amount):
    """Pre-chain validation. Returns (ok, reason).

    Only exactly PRICE_UNITS may be charged. Anything else — wrong amount,
    over the per-tx cap, non-integer, missing — is refused HERE, before any
    chain call is made.
    """
    if amount is None:
        return False, "amount_missing"
    if isinstance(amount, bool) or not isinstance(amount, int):
        return False, "amount_must_be_integer_units"
    if amount != PRICE_UNITS:
        if amount > PER_TX_CAP:
            return False, "amount_over_per_tx_cap"
        return False, "amount_must_be_exactly_100000_units_0.01_USDC"
    return True, None


# --- Chain access (injectable for tests) --------------------------------------
def invoke_vault(*args, timeout=180):
    """Run scripts/testnet-invoke.py against vault #7.

    Returns (returncode, stdout, stderr). Read-only fns (get_*) only
    simulate; state-changing fns (pay) sign and submit with the owner's
    identity, exactly as in the Phase 1-3 proofs.
    """
    proc = subprocess.run(
        [INVOKE_PYTHON, str(INVOKE_SCRIPT), VAULT, *args],
        capture_output=True, text=True, timeout=timeout)
    return proc.returncode, proc.stdout, proc.stderr


def horizon_transaction(tx_hash, timeout=30):
    """Verify a tx on Horizon. Returns (ledger, successful) or (None, None)."""
    try:
        with urllib.request.urlopen(
                f"{HORIZON}/transactions/{tx_hash}", timeout=timeout) as resp:
            data = json.load(resp)
        return data.get("ledger"), bool(data.get("successful"))
    except Exception:
        return None, None


def horizon_usdc_balance(account, timeout=30):
    """USDC balance of a classic account on Horizon, as a string, or None."""
    try:
        with urllib.request.urlopen(
                f"{HORIZON}/accounts/{account}", timeout=timeout) as resp:
            data = json.load(resp)
        for bal in data.get("balances", []):
            if bal.get("asset_code") == "USDC":
                return bal.get("balance")
        return None
    except Exception:
        return None


def base_response(amount):
    return {
        "amount": amount,
        "amount_usdc": PRICE_USDC,
        "recipient": MERCHANT,
        "vault": VAULT,
        "item": ITEM_NAME,
        "guard": {"max_staleness_a": MAX_STALENESS_A,
                  "max_staleness_b": MAX_STALENESS_B,
                  "max_deviation_bps": MAX_DEVIATION_BPS},
    }


def do_buy(amount=PRICE_UNITS, invoke=invoke_vault,
           horizon_tx=horizon_transaction):
    """Run one buy. Returns (http_status, response_dict).

    Order: (1) pre-chain amount validation — no chain call on failure;
    (2) best-effort pre-flight spent_today read — if it parses and the pay
    would breach the daily cap, refuse pre-chain; if the read itself fails,
    proceed and let the vault enforce the cap on-chain (never silently
    loosen anything); (3) vault ``pay``; (4) Horizon verification of the
    submitted tx before reporting success.
    """
    ok, reason = validate_amount(amount)
    if not ok:
        resp = base_response(amount)
        resp.update({"outcome": "blocked", "tx_hash": None, "ledger": None,
                     "reason": reason,
                     "detail": "Refused before any chain call: this merchant "
                               f"sells exactly {PRICE_UNITS} units "
                               f"({PRICE_USDC} USDC) per request.",
                     "policy": f"per_tx_cap={PER_TX_CAP} "
                               f"daily_cap={DAILY_CAP}"})
        return 400, resp

    spent_before = None
    try:
        rc, out, _err = invoke("get_spent_today", timeout=60)
        if rc == 0:
            spent_before = parse_spent_today(out)
    except Exception:
        spent_before = None
    policy = (f"per_tx_cap={PER_TX_CAP} daily_cap={DAILY_CAP} "
              f"spent_today_before={spent_before}")
    if spent_before is not None and spent_before + amount > DAILY_CAP:
        resp = base_response(amount)
        resp.update({"outcome": "blocked", "tx_hash": None, "ledger": None,
                     "reason": "OverDailyCap",
                     "detail": f"Refused before any chain call: spent_today "
                               f"{spent_before} + {amount} would exceed "
                               f"daily_cap {DAILY_CAP}.",
                     "policy": policy})
        return 402, resp

    rc, out, err = invoke("pay", MERCHANT, str(amount), timeout=180)
    combined = (out or "") + "\n" + (err or "")
    if rc != 0:
        reason, detail = classify_revert(combined)
        resp = base_response(amount)
        resp.update({"outcome": "blocked", "tx_hash": None, "ledger": None,
                     "reason": reason, "detail": detail, "policy": policy})
        return 402, resp

    tx_hash = parse_tx_hash(out)
    if not tx_hash:
        resp = base_response(amount)
        resp.update({"outcome": "blocked", "tx_hash": None, "ledger": None,
                     "reason": "UnknownRevert",
                     "detail": "Invoke exited 0 but printed no tx hash; "
                               "not counted as settled. Raw output: "
                               + combined.strip().replace("\n", " ")[:600],
                     "policy": policy})
        return 402, resp

    ledger, successful = horizon_tx(tx_hash)
    if successful is False:
        resp = base_response(amount)
        resp.update({"outcome": "blocked", "tx_hash": tx_hash,
                     "ledger": ledger, "reason": "TxNotSuccessful",
                     "detail": f"Horizon reports tx {tx_hash} on ledger "
                               f"{ledger} as not successful.",
                     "policy": policy})
        return 402, resp

    resp = base_response(amount)
    resp.update({"outcome": "settled", "tx_hash": tx_hash, "ledger": ledger,
                 "reason": None,
                 "detail": "Vault pay settled on Stellar testnet and "
                           "verified on Horizon.",
                 "policy": policy})
    return 200, resp


# --- HTTP server ---------------------------------------------------------------
class MerchantHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # keep stdout clean; errors still raise
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send_json(self, status, payload):
        body = json.dumps(payload, indent=2).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_html(self, status, html):
        body = html.encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path in ("/", "/item"):
            self._send_html(200, ITEM_PAGE)
        elif self.path == "/status":
            self._send_json(200, {
                "item": ITEM_NAME,
                "price_units": PRICE_UNITS,
                "price_usdc": PRICE_USDC,
                "vault": VAULT,
                "owner": OWNER,
                "merchant": MERCHANT,
                "usdc_contract": USDC,
                "usdc_issuer": USDC_ISSUER,
                "per_tx_cap": PER_TX_CAP,
                "daily_cap": DAILY_CAP,
                "guard": {"max_staleness_a": MAX_STALENESS_A,
                          "max_staleness_b": MAX_STALENESS_B,
                          "max_deviation_bps": MAX_DEVIATION_BPS},
                "network": "testnet",
            })
        else:
            self._send_json(404, {"error": "not_found",
                                  "detail": f"No route for {self.path}"})

    def do_POST(self):
        if self.path != "/buy":
            self._send_json(404, {"error": "not_found",
                                  "detail": f"No route for POST {self.path}"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        amount = PRICE_UNITS
        if raw:
            try:
                body = json.loads(raw.decode())
                if isinstance(body, dict) and "amount" in body:
                    amount = body["amount"]
            except (ValueError, UnicodeDecodeError):
                self._send_json(400, {"outcome": "blocked", "tx_hash": None,
                                      "reason": "invalid_json_body",
                                      "detail": "POST /buy takes an optional "
                                                "JSON body {\"amount\": 100000}."})
                return
        status, payload = do_buy(amount)
        self._send_json(status, payload)


ITEM_PAGE = f"""<!doctype html>
<html><head><meta charset="utf-8"><title>{ITEM_NAME}</title></head>
<body>
<h1>{ITEM_NAME}</h1>
<p>{ITEM_DESCRIPTION}</p>
<p><strong>Price: {PRICE_USDC} USDC</strong> ({PRICE_UNITS} smallest units, 7 decimals)</p>
<p>Vault (testnet): <code>{VAULT}</code><br>
Merchant (testnet): <code>{MERCHANT}</code><br>
USDC contract (testnet): <code>{USDC}</code></p>
<p>Guard: max staleness Reflector {MAX_STALENESS_A}s / RedStone {MAX_STALENESS_B}s, max deviation {MAX_DEVIATION_BPS} bps
(Reflector + RedStone, fail-closed). Caps: {PER_TX_CAP} per tx / {DAILY_CAP} per day (smallest units).</p>
<form method="post" action="/buy"><button type="submit">Buy for {PRICE_USDC} USDC</button></form>
<p>Or: <code>curl -X POST http://127.0.0.1:8000/buy</code></p>
<p>Demo only — testnet, no real funds. See <code>merchant/README.md</code> for what is real vs simulated.</p>
</body></html>
"""


def main():
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("127.0.0.1", port), MerchantHandler)
    print(f"Guarded Wallet demo merchant on http://127.0.0.1:{port}/")
    print(f"Item: {ITEM_NAME} — {PRICE_USDC} USDC ({PRICE_UNITS} units)")
    print(f"Vault: {VAULT}")
    print(f"Merchant: {MERCHANT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping merchant.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
