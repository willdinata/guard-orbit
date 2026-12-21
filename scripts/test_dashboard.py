#!/usr/bin/env python3
"""Tests for the Phase 4 dashboard + audit log (stdlib unittest).

Run: /tmp/stellar-venv/bin/python -m unittest scripts.test_dashboard -v
(or: /tmp/stellar-venv/bin/python scripts/test_dashboard.py)

Covers: deviation math, stale/divergent feed verdicts, vault-config SCVal
decoding with realistic inputs, guard snapshot logic, audit-log
append/read round-trip, and dashboard HTML rendering (live values shown,
staleness caveat present).
"""
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import guard_data  # noqa: E402

SPEC = importlib.util.spec_from_file_location(
    "dashboard_serve", ROOT / "dashboard" / "serve.py")
serve = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(serve)


class TestDeviationMath(unittest.TestCase):
    def test_agreeing_feeds_near_zero(self):
        # Live Phase 3 numbers: Reflector $0.99986841 vs RedStone $0.99984383
        self.assertEqual(guard_data.deviation_bps(99986841, 99984383), 0)

    def test_exact_agreement(self):
        self.assertEqual(guard_data.deviation_bps(100_000_000, 100_000_000), 0)

    def test_two_percent_is_200_bps(self):
        # |102M - 100M| * 10000 / mean(101M) = 198 bps
        self.assertEqual(guard_data.deviation_bps(102_000_000, 100_000_000), 198)

    def test_large_divergence(self):
        self.assertGreater(guard_data.deviation_bps(110_000_000, 100_000_000), 900)

    def test_nonpositive_rejected(self):
        with self.assertRaises(ValueError):
            guard_data.deviation_bps(0, 100_000_000)


class TestGuardVerdict(unittest.TestCase):
    def _feed(self, a_age=300, b_age=5000, a=99986840, b=99984383):
        return {"reflector_price": a * 10 ** 6, "reflector_price_8dec": a,
                "redstone_price": b, "reflector_age_s": a_age,
                "redstone_age_s": b_age}

    def test_fresh_agreeing_feeds_pass(self):
        self.assertIsNone(guard_data.guard_would_block(
            self._feed(), 3600, 14400, 200))

    def test_slow_redstone_tick_passes(self):
        # Phase 7: an 8,000 s old RedStone tick blocked under the old single
        # 7200 s bound; under the per-feed bounds (RedStone 14400 s) it passes.
        self.assertIsNone(guard_data.guard_would_block(
            self._feed(b_age=8000), 3600, 14400, 200))

    def test_redstone_beyond_new_bound_blocks(self):
        # A genuinely dead RedStone feed is still caught: 15,000 s > 14400 s.
        self.assertEqual(guard_data.guard_would_block(
            self._feed(b_age=15000), 3600, 14400, 200), "stale")

    def test_stale_reflector_blocks(self):
        # The loose RedStone bound does not leak to Reflector: 3601 s > 3600 s.
        self.assertEqual(guard_data.guard_would_block(
            self._feed(a_age=3601), 3600, 14400, 200), "stale")

    def test_exactly_at_bound_is_fresh(self):
        self.assertIsNone(guard_data.guard_would_block(
            self._feed(b_age=14400), 3600, 14400, 200))
        self.assertIsNone(guard_data.guard_would_block(
            self._feed(a_age=3600), 3600, 14400, 200))

    def test_divergent_feeds_block(self):
        self.assertEqual(guard_data.guard_would_block(
            self._feed(a=110_000_000), 3600, 14400, 200), "deviation")

    def test_zero_deviation_limit_blocks_any_difference(self):
        # The forced-block trick used in the replay: max_deviation_bps = 0.
        self.assertEqual(guard_data.guard_would_block(
            self._feed(), 3600, 14400, 0), "deviation")

    def test_missing_feed_blocks(self):
        feed = self._feed()
        feed["redstone_price"] = None
        self.assertEqual(guard_data.guard_would_block(
            feed, 3600, 14400, 200), "missing")

    def test_nonpositive_blocks(self):
        self.assertEqual(guard_data.guard_would_block(
            self._feed(a=0), 3600, 14400, 200), "nonpositive")

    def test_band_both_feeds_wrong_together_blocks(self):
        # Phase 3c: both feeds at $0.85 — deviation is 0, so only the
        # absolute band ($0.95-$1.05) can catch this.
        self.assertEqual(guard_data.guard_would_block(
            self._feed(a=85_000_000, b=85_000_000), 3600, 14400, 200,
            95_000_000, 105_000_000), "out_of_band")

    def test_band_in_band_passes_and_disabled_band_skips(self):
        self.assertIsNone(guard_data.guard_would_block(
            self._feed(), 3600, 14400, 200, 95_000_000, 105_000_000))
        # No band (old vaults, None) or a disabled band (0, 0): the
        # both-wrong case passes the mirror — exactly as the contract does.
        self.assertIsNone(guard_data.guard_would_block(
            self._feed(a=85_000_000, b=85_000_000), 3600, 14400, 200))
        self.assertIsNone(guard_data.guard_would_block(
            self._feed(a=85_000_000, b=85_000_000), 3600, 14400, 200, 0, 0))

    def test_band_boundaries_pass_just_outside_blocks(self):
        self.assertIsNone(guard_data.guard_would_block(
            self._feed(a=95_000_000, b=95_000_000), 3600, 14400, 200,
            95_000_000, 105_000_000))
        self.assertIsNone(guard_data.guard_would_block(
            self._feed(a=105_000_000, b=105_000_000), 3600, 14400, 200,
            95_000_000, 105_000_000))
        self.assertEqual(guard_data.guard_would_block(
            self._feed(a=94_999_999, b=94_999_999), 3600, 14400, 200,
            95_000_000, 105_000_000), "out_of_band")
        self.assertEqual(guard_data.guard_would_block(
            self._feed(a=105_000_001, b=105_000_001), 3600, 14400, 200,
            95_000_000, 105_000_000), "out_of_band")

    def test_per_feed_status(self):
        # Reflector fresh with margin, RedStone slow but inside its bound.
        st = guard_data.per_feed_status(self._feed(a_age=300, b_age=8000),
                                        3600, 14400)
        self.assertEqual(st["reflector"], {"status": "fresh", "bound_s": 3600,
                                           "margin_s": 3300})
        self.assertEqual(st["redstone"], {"status": "fresh", "bound_s": 14400,
                                          "margin_s": 6400})
        st = guard_data.per_feed_status(self._feed(a_age=4000, b_age=15000),
                                        3600, 14400)
        self.assertEqual(st["reflector"]["status"], "stale")
        self.assertEqual(st["redstone"]["status"], "stale")


class TestScvalDecoding(unittest.TestCase):
    def test_vault_config_map(self):
        from stellar_sdk import scval
        raw = scval.to_map({
            scval.to_symbol("per_tx_cap"): scval.to_int128(50_000_000),
            scval.to_symbol("daily_cap"): scval.to_int128(200_000_000),
            scval.to_symbol("expiry"): scval.to_uint64(1828986027),
            scval.to_symbol("revoked"): scval.to_bool(False),
            scval.to_symbol("owner"): scval.to_address(
                "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"),
            scval.to_symbol("token"): scval.to_address(
                "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"),
        })
        cfg = guard_data.decode_scval(raw)
        self.assertEqual(cfg["per_tx_cap"], 50_000_000)
        self.assertEqual(cfg["daily_cap"], 200_000_000)
        self.assertEqual(cfg["expiry"], 1828986027)
        self.assertIs(cfg["revoked"], False)
        self.assertEqual(cfg["owner"],
                         "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3")
        self.assertEqual(cfg["token"],
                         "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA")

    def test_allowlist_vec(self):
        from stellar_sdk import scval
        raw = scval.to_vec([scval.to_address(
            "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX")])
        self.assertEqual(guard_data.decode_scval(raw),
                         ["GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"])

    def test_oracle_price_maps(self):
        from stellar_sdk import scval
        refl = scval.to_map({
            scval.to_symbol("price"): scval.to_int128(99_986_840_917_808),
            scval.to_symbol("timestamp"): scval.to_uint64(1797450000),
        })
        d = guard_data.decode_scval(refl)
        self.assertEqual(d["price"], 99_986_840_917_808)
        self.assertEqual(d["timestamp"], 1797450000)
        rs = scval.to_map({
            scval.to_symbol("price"): scval.to_uint256(99_984_383),
            scval.to_symbol("package_timestamp"): scval.to_uint64(1797444800000),
        })
        d2 = guard_data.decode_scval(rs)
        self.assertEqual(d2["price"], 99_984_383)
        self.assertEqual(d2["package_timestamp"], 1797444800000)


class TestAuditLog(unittest.TestCase):
    def test_append_read_round_trip(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "audit.json"
            guard_data.append_entry({"phase": "phase-4", "kind": "good",
                                     "amount": 100000, "tx_hash": "abc",
                                     "ledger": 1}, path)
            guard_data.append_entry({"phase": "phase-4", "kind": "blocked",
                                     "amount": 100000, "tx_hash": None,
                                     "ledger": None, "reason": "deviation"}, path)
            entries = guard_data.read_entries(path)
            self.assertEqual(len(entries), 2)
            self.assertEqual(entries[0]["kind"], "good")
            self.assertEqual(entries[1]["reason"], "deviation")
            self.assertIsNone(entries[1]["tx_hash"])
            # JSON Lines: one object per line
            lines = path.read_text().strip().split("\n")
            self.assertEqual(len(lines), 2)
            self.assertEqual(json.loads(lines[0])["kind"], "good")

    def test_seed_phase3_idempotent(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "audit.json"
            self.assertEqual(guard_data.seed_phase3(path), 3)
            self.assertEqual(guard_data.seed_phase3(path), 0)
            entries = guard_data.read_entries(path)
            self.assertEqual(len(entries), 3)
            self.assertEqual(entries[0]["tx_hash"],
                             "f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2")
            self.assertEqual(entries[0]["ledger"], 6285280)
            self.assertIsNone(entries[1]["tx_hash"])  # blocked revert
            self.assertEqual(entries[1]["reason"], "deviation")
            self.assertEqual(entries[2]["tx_hash"],
                             "c35d337803905b045c091ac7a50a32ca7c5abd8f249ee3cb9ff40d212fe67362")
            self.assertEqual(entries[2]["ledger"], 6285283)

    def test_format_usdc(self):
        self.assertEqual(guard_data.format_usdc(100000), "0.0100000")
        self.assertEqual(guard_data.format_usdc(9800000), "0.9800000")


class TestDashboardRender(unittest.TestCase):
    def _data(self):
        return {
            "generated_at": "2026-12-17T02:00:00Z", "vault": {
                "vault": "CDZU4ZWT73AOFLCCBAFOQEIJKHUQWLQ6L5XM6FBISNY5XGCBTQVCNIPO",
                "owner": "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3",
                "token": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
                "per_tx_cap": 50000000, "daily_cap": 200000000,
                "expiry": 1828986027, "revoked": False, "spent_today": 100000000,
                "balance": 90000000,
                "allowlist": ["GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"],
                "guard": {"feed_a": "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63",
                          "feed_b": "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3",
                          "max_staleness_a": 3600, "max_staleness_b": 14400,
                          "max_deviation_bps": 200}},
            "feeds": {"reflector_price_usd": 0.99986841, "reflector_ts": 1797450000,
                      "reflector_age_s": 266, "redstone_price_usd": 0.99984383,
                      "redstone_ts": 1797444800, "redstone_age_s": 5466,
                      "deviation_bps": 0},
            "guard_params": {"max_staleness_a": 3600, "max_staleness_b": 14400,
                             "max_deviation_bps": 200},
            "feed_status": {"reflector": {"status": "fresh", "bound_s": 3600,
                                          "margin_s": 3334},
                            "redstone": {"status": "fresh", "bound_s": 14400,
                                         "margin_s": 8934}},
            "guard_verdict": None,
            "balances": {"owner_usdc": "2.0000000", "merchant_usdc": "0.0400000"},
            "audit": [{"timestamp": "2026-12-17T01:00:00Z", "phase": "phase-3",
                       "kind": "good", "amount_usdc": "0.0100000",
                       "outcome": "success", "reason": None,
                       "tx_hash": "f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2",
                       "ledger": 6285280, "guard": {"deviation_bps": 0},
                       "note": "seed"}],
        }

    def test_render_shows_live_values(self):
        out = serve.render(self._data())
        self.assertIn("9.0000000 USDC", out)
        self.assertIn("10.0000000", out)  # spent today 100,000,000 units
        self.assertIn("5.0000000 USDC", out)  # per-tx cap
        self.assertIn("5466", out)  # RedStone age
        self.assertIn("f38c3945f966", out)
        self.assertIn("6285280", out)

    def test_render_shows_staleness_caveat(self):
        out = serve.render(self._data())
        self.assertIn("RedStone testnet USDC ticks", out)
        self.assertIn("fail-closes", out)

    def test_render_blocked_verdict(self):
        d = self._data()
        d["guard_verdict"] = "stale"
        out = serve.render(d)
        self.assertIn("WOULD BLOCK (stale)", out)

    def test_render_revert_row_has_no_tx_link(self):
        d = self._data()
        d["audit"] = [{"timestamp": "2026-12-17T01:00:00Z", "phase": "phase-4",
                       "kind": "blocked", "amount_usdc": "0.0100000",
                       "outcome": "blocked", "reason": "deviation",
                       "tx_hash": None, "ledger": None,
                       "guard": {"deviation_bps": 0}, "note": "forced block"}]
        out = serve.render(d)
        self.assertIn("no tx hash — revert, never submitted", out)

    def test_render_shows_feed_margin_and_block_guidance(self):
        out = serve.render(self._data())
        # Fixture RedStone age 5466 of 14400 -> 8934 s of freshness left.
        self.assertIn("FRESH", out)
        self.assertIn("8934 s of freshness left", out)
        self.assertIn("If the guard blocks", out)
        self.assertIn("set_guard_params 3600 43200 200", out)
        self.assertIn("Never loosen it silently", out)

    def test_render_shows_stale_feed(self):
        d = self._data()
        d["feeds"]["redstone_age_s"] = 15000
        d["guard_verdict"] = "stale"
        out = serve.render(d)
        self.assertIn("STALE", out)
        self.assertIn("600 s past its 14400 s limit", out)


class TestFeedStatus(unittest.TestCase):
    def test_fresh_with_margin(self):
        # Live clone-fresh case: RedStone 6,635 s of a 7,200 s bound.
        self.assertEqual(guard_data.feed_status(6635, 7200), ("fresh", 565))

    def test_stale_by_margin(self):
        self.assertEqual(guard_data.feed_status(7369, 7200), ("stale", -169))

    def test_missing(self):
        self.assertEqual(guard_data.feed_status(None, 7200), ("missing", None))


if __name__ == "__main__":
    unittest.main()
