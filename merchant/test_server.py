#!/usr/bin/env python3
"""Tests for the demo merchant (merchant/server.py). Stdlib unittest only.

No chain calls are made: settlement and Horizon lookups are stubbed via the
injectable ``invoke`` / ``horizon_tx`` arguments of ``do_buy``. Realistic
inputs are used throughout — the exact 0.01 USDC charge, wrong amounts,
over-cap amounts, and real vault revert text from the Phase 2/3 proofs.

Run:  python3 -m unittest discover -s merchant -v
"""
import json
import sys
import threading
import unittest
import urllib.request
import urllib.error
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import server
from server import (PRICE_UNITS, PER_TX_CAP, DAILY_CAP, MERCHANT, VAULT,
                    classify_revert, do_buy, parse_spent_today, parse_tx_hash,
                    validate_amount, MerchantHandler)

# Real revert text shapes from the Phase 2/3 testnet proofs.
PRICE_GUARD_REVERT = (
    "HostError: Error(Contract, #12)\n"
    "diagnostic events: topics [blocked, price], data deviation")
OVER_CAP_REVERT = "HostError: Error(Contract, #6)\n diagnostic: blocked per_tx_cap"
EXPIRED_REVERT = "HostError: Error(Contract, #10)\n diagnostic: blocked expired"
GOOD_PAY_OUTPUT = (
    "function: pay\n"
    "tx hash: f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2\n"
    "result: ()\n")
SPENT_TODAY_OUTPUT = (
    "function: get_spent_today\n"
    "result: <SCVal [type=10, i128=<Int128Parts [hi=<Int64 [int64=0]>, "
    "lo=<Uint64 [uint64=200000]>]>]>\n")


def fake_invoke_factory(calls, pay_rc=0, pay_out=GOOD_PAY_OUTPUT, pay_err="",
                        spent_out=SPENT_TODAY_OUTPUT):
    """Stub for invoke_vault; records every call so tests can prove that a
    refused request made ZERO chain calls."""
    def fake(*args, timeout=180):
        calls.append(args)
        if args and args[0] == "get_spent_today":
            return 0, spent_out, ""
        if args and args[0] == "pay":
            return pay_rc, pay_out, pay_err
        return 0, "", ""
    return fake


def fake_horizon_ok(tx_hash, calls=None):
    if calls is not None:
        calls.append(tx_hash)
    return 6285280, True


class TestValidateAmount(unittest.TestCase):
    def test_exact_charge_is_the_only_valid_amount(self):
        self.assertEqual(validate_amount(100_000), (True, None))

    def test_wrong_amount_refused(self):
        ok, reason = validate_amount(99_999)
        self.assertFalse(ok)
        self.assertIn("exactly_100000", reason)

    def test_zero_and_negative_refused(self):
        self.assertFalse(validate_amount(0)[0])
        self.assertFalse(validate_amount(-100_000)[0])

    def test_over_per_tx_cap_refused(self):
        ok, reason = validate_amount(PER_TX_CAP + 1)
        self.assertFalse(ok)
        self.assertEqual(reason, "amount_over_per_tx_cap")

    def test_non_integer_and_missing_refused(self):
        self.assertFalse(validate_amount("100000")[0])
        self.assertFalse(validate_amount(100000.0)[0])
        self.assertFalse(validate_amount(None)[0])

    def test_amount_at_cap_but_not_price_refused(self):
        # 500,000 is within the per-tx cap but is not the listed price.
        self.assertFalse(validate_amount(PER_TX_CAP)[0])


class TestParsing(unittest.TestCase):
    def test_parse_tx_hash(self):
        self.assertEqual(
            parse_tx_hash(GOOD_PAY_OUTPUT),
            "f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2")
        self.assertIsNone(parse_tx_hash("function: pay\nresult: ()\n"))

    def test_parse_spent_today(self):
        self.assertEqual(parse_spent_today(SPENT_TODAY_OUTPUT), 200_000)
        self.assertIsNone(parse_spent_today("no numbers here"))

    def test_classify_price_guard_block(self):
        reason, detail = classify_revert(PRICE_GUARD_REVERT)
        self.assertEqual(reason, "PriceGuardBlocked")
        self.assertIn("deviation", detail)

    def test_classify_other_blocks(self):
        self.assertEqual(classify_revert(OVER_CAP_REVERT)[0], "OverPerTxCap")
        self.assertEqual(classify_revert(EXPIRED_REVERT)[0], "Expired")

    def test_classify_unknown_revert_keeps_raw_text(self):
        reason, detail = classify_revert("something odd happened")
        self.assertEqual(reason, "UnknownRevert")
        self.assertIn("something odd", detail)


class TestDoBuy(unittest.TestCase):
    def test_settled_buy_shape(self):
        calls = []
        status, resp = do_buy(
            PRICE_UNITS,
            invoke=fake_invoke_factory(calls),
            horizon_tx=fake_horizon_ok)
        self.assertEqual(status, 200)
        self.assertEqual(resp["outcome"], "settled")
        self.assertEqual(resp["tx_hash"],
                         "f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2")
        self.assertEqual(resp["ledger"], 6285280)
        self.assertIsNone(resp["reason"])
        self.assertEqual(resp["amount"], PRICE_UNITS)
        self.assertEqual(resp["amount_usdc"], "0.01")
        self.assertEqual(resp["recipient"], MERCHANT)
        self.assertEqual(resp["vault"], VAULT)
        self.assertEqual(resp["guard"]["max_staleness_a"], 3600)
        self.assertEqual(resp["guard"]["max_staleness_b"], 43200)
        self.assertEqual(resp["guard"]["max_deviation_bps"], 200)
        # Pre-flight read + one pay: exactly two vault calls, pay last.
        self.assertEqual(calls[0][0], "get_spent_today")
        self.assertEqual(calls[1], ("pay", MERCHANT, "100000"))

    def test_wrong_amount_refused_before_any_chain_call(self):
        calls = []
        status, resp = do_buy(50_000, invoke=fake_invoke_factory(calls),
                              horizon_tx=fake_horizon_ok)
        self.assertEqual(status, 400)
        self.assertEqual(resp["outcome"], "blocked")
        self.assertIsNone(resp["tx_hash"])
        self.assertEqual(calls, [])  # zero chain calls

    def test_over_cap_refused_before_any_chain_call(self):
        calls = []
        status, resp = do_buy(60_000_000, invoke=fake_invoke_factory(calls),
                              horizon_tx=fake_horizon_ok)
        self.assertEqual(status, 400)
        self.assertEqual(resp["outcome"], "blocked")
        self.assertEqual(resp["reason"], "amount_over_per_tx_cap")
        self.assertEqual(calls, [])

    def test_daily_cap_breach_refused_before_pay(self):
        # spent_today 199,950,000 + 100,000 > daily cap 200,000,000.
        spent = SPENT_TODAY_OUTPUT.replace("200000", "199950000")
        calls = []
        status, resp = do_buy(
            PRICE_UNITS,
            invoke=fake_invoke_factory(calls, spent_out=spent),
            horizon_tx=fake_horizon_ok)
        self.assertEqual(status, 402)
        self.assertEqual(resp["outcome"], "blocked")
        self.assertEqual(resp["reason"], "OverDailyCap")
        self.assertIsNone(resp["tx_hash"])
        self.assertNotIn(("pay", MERCHANT, "100000"), calls)

    def test_blocked_pay_returns_visible_reason_and_no_tx_hash(self):
        calls = []
        status, resp = do_buy(
            PRICE_UNITS,
            invoke=fake_invoke_factory(calls, pay_rc=1, pay_out="",
                                       pay_err=PRICE_GUARD_REVERT),
            horizon_tx=fake_horizon_ok)
        self.assertEqual(status, 402)
        self.assertEqual(resp["outcome"], "blocked")
        self.assertIsNone(resp["tx_hash"])
        self.assertIsNone(resp["ledger"])
        self.assertEqual(resp["reason"], "PriceGuardBlocked")
        self.assertIn("deviation", resp["detail"])

    def test_pay_without_tx_hash_is_not_counted_as_settled(self):
        calls = []
        status, resp = do_buy(
            PRICE_UNITS,
            invoke=fake_invoke_factory(calls, pay_out="function: pay\n"),
            horizon_tx=fake_horizon_ok)
        self.assertEqual(status, 402)
        self.assertEqual(resp["outcome"], "blocked")
        self.assertIsNone(resp["tx_hash"])


class TestHttpEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Stub settlement at module level so the live HTTP server never
        # touches the chain; restore afterwards.
        cls._orig_do_buy = server.do_buy
        server.do_buy = lambda amount=PRICE_UNITS, **kw: (200, {
            "outcome": "settled", "tx_hash": "a" * 64, "ledger": 1,
            "reason": None, "amount": amount, "amount_usdc": "0.01",
            "recipient": MERCHANT, "vault": VAULT,
            "guard": {"max_staleness_a": 3600, "max_staleness_b": 43200, "max_deviation_bps": 200}})
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), MerchantHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever,
                                      daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        server.do_buy = cls._orig_do_buy

    def _get(self, path):
        with urllib.request.urlopen(
                f"http://127.0.0.1:{self.port}{path}", timeout=10) as r:
            return r.status, r.read().decode()

    def test_get_item_page_shows_price_and_addresses(self):
        status, body = self._get("/")
        self.assertEqual(status, 200)
        self.assertIn("0.01 USDC", body)
        self.assertIn(VAULT, body)
        self.assertIn(MERCHANT, body)

    def test_get_status_json(self):
        status, body = self._get("/status")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertEqual(data["price_units"], 100_000)
        self.assertEqual(data["vault"], VAULT)
        self.assertEqual(data["network"], "testnet")

    def test_post_buy_returns_settled_json(self):
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/buy",
            data=b"{}", headers={"Content-Type": "application/json"},
            method="POST")
        with urllib.request.urlopen(req, timeout=10) as r:
            self.assertEqual(r.status, 200)
            data = json.load(r)
        self.assertEqual(data["outcome"], "settled")
        self.assertEqual(data["tx_hash"], "a" * 64)

    def test_unknown_route_404(self):
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self._get("/nope")
        self.assertEqual(cm.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
