/* Live status panel — Guarded Agent Wallet (Stellar testnet).
 *
 * Vault #7 USDC balance: read live from Soroban RPC (getLedgerEntries) with
 * the precomputed ledger key for the USDC SAC balance of the vault contract.
 * The key is static: token contract CBIELTK6... + key vec["Balance", vault].
 * The returned entry is an XDR ScVal map {amount: i128, authorized: bool,
 * clawback: bool}; the i128 amount sits 20 bytes after the ASCII "amount".
 *
 * Owner / merchant balances: live from Horizon testnet (G-accounts only —
 * Horizon rejects contract IDs, so the vault cannot be read that way).
 *
 * On ANY failure a field shows "unavailable" — never a stale or invented
 * number. Last verified vault balance (89.97 USDC, 21 Dec 2026, ledger
 * 6354622) is stated in the page text, labelled as last verified.
 */
(function () {
  "use strict";

  var RPC_URL = "https://soroban-testnet.stellar.org";
  var HORIZON_URL = "https://horizon-testnet.stellar.org";
  var VAULT_KEY_B64 =
    "AAAABgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAABAAAAABAAAAAgAAAA8AAAAHQmFsYW5jZQAAAAASAAAAAc0sZ/o7yUKJJ9W+W1G8VuXMZvOhvYzppeYhWJ+lO6GKAAAAAQ==";
  var OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3";
  var MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX";
  var USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  var USDC_DECIMALS = 7;

  var $ = function (id) { return document.getElementById(id); };
  var TIMEOUT_MS = 15000;

  function fetchJson(url, options) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
    return fetch(url, Object.assign({ signal: controller.signal }, options || {}))
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .finally(function () { clearTimeout(timer); });
  }

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  // Decode the SAC balance entry value (base64 XDR) -> amount in stroops (BigInt).
  function decodeSacBalance(valB64) {
    var bytes = b64ToBytes(valB64);
    // Find ASCII "amount" (the map key). Layout after it:
    //   "amount" (6 bytes) + 2 pad + SCVal discriminant i128 (4 bytes)
    //   + hi int64 (8 bytes) + lo uint64 (8 bytes).
    var needle = [0x61, 0x6d, 0x6f, 0x75, 0x6e, 0x74]; // "amount"
    var idx = -1;
    outer: for (var i = 0; i + 6 <= bytes.length; i++) {
      for (var j = 0; j < 6; j++) {
        if (bytes[i + j] !== needle[j]) continue outer;
      }
      idx = i;
      break;
    }
    if (idx < 0) throw new Error("amount field not found in entry value");
    var off = idx + 6 + 2 + 4; // skip "amount", pad, i128 discriminant
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var hi = view.getBigInt64(off, false);
    var lo = view.getBigUint64(off + 8, false);
    return hi * (2n ** 64n) + lo;
  }

  function formatUsdc(stroops) {
    var scale = 10n ** BigInt(USDC_DECIMALS);
    var whole = stroops / scale;
    var frac = stroops % scale;
    var fracStr = frac.toString().padStart(USDC_DECIMALS, "0").slice(0, 2);
    return whole.toString() + "." + fracStr + " USDC";
  }

  function formatXlm(balanceStr) {
    var n = parseFloat(balanceStr);
    if (isNaN(n)) throw new Error("bad XLM balance");
    return n.toLocaleString("en-US", { maximumFractionDigits: 2 }) + " XLM";
  }

  function getVaultBalance() {
    return fetchJson(RPC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLedgerEntries",
        params: { keys: [VAULT_KEY_B64] }
      })
    }).then(function (resp) {
      var entries = resp && resp.result && resp.result.entries;
      if (!entries || entries.length === 0) throw new Error("no ledger entry returned");
      var xdr = entries[0].xdr || entries[0].val;
      if (!xdr) throw new Error("ledger entry has no value");
      return formatUsdc(decodeSacBalance(xdr));
    });
  }

  function getAccountBalances(accountId) {
    return fetchJson(HORIZON_URL + "/accounts/" + accountId).then(function (data) {
      var out = { usdc: null, xlm: null };
      (data.balances || []).forEach(function (b) {
        if (b.asset_type === "native") out.xlm = b.balance;
        if (b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER) out.usdc = b.balance;
      });
      if (out.usdc === null) throw new Error("no USDC balance for " + accountId);
      return out;
    });
  }

  function setText(id, text) { var el = $(id); if (el) el.textContent = text; }

  function refresh() {
    var dot = $("live-dot"), state = $("live-state");
    dot.className = "dot";
    state.textContent = "Loading live data…";
    ["vault-balance", "owner-usdc", "owner-xlm", "merchant-usdc"].forEach(function (id) {
      setText(id, "—");
    });

    var jobs = [
      getVaultBalance().then(
        function (v) { setText("vault-balance", v); return true; },
        function (e) { setText("vault-balance", "unavailable"); return false; }
      ),
      getAccountBalances(OWNER).then(
        function (b) {
          setText("owner-usdc", formatUsdc(BigInt(Math.round(parseFloat(b.usdc) * 1e7))));
          setText("owner-xlm", formatXlm(b.xlm));
          return true;
        },
        function (e) { setText("owner-usdc", "unavailable"); setText("owner-xlm", "unavailable"); return false; }
      ),
      getAccountBalances(MERCHANT).then(
        function (b) { setText("merchant-usdc", formatUsdc(BigInt(Math.round(parseFloat(b.usdc) * 1e7)))); return true; },
        function (e) { setText("merchant-usdc", "unavailable"); return false; }
      )
    ];

    Promise.all(jobs).then(function (results) {
      var ok = results.filter(Boolean).length;
      var now = new Date().toLocaleString("en-GB", { timeZone: "Asia/Jakarta" });
      if (ok === results.length) {
        dot.className = "dot live";
        state.textContent = "Live — updated " + now + " WIB (Soroban RPC + Horizon testnet)";
      } else if (ok > 0) {
        dot.className = "dot error";
        state.textContent = "Partially live (" + ok + "/" + results.length + " sources) — updated " + now + " WIB. Failed fields show “unavailable”.";
      } else {
        dot.className = "dot error";
        state.textContent = "Could not load live data — check your connection and try Refresh. No balances are shown.";
      }
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    $("refresh-btn").addEventListener("click", refresh);
    refresh();
  });
})();
