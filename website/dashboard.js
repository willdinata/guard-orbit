/* Owner dashboard — Guard Orbit (Stellar testnet).
 *
 * Behind the judges' demo login (login.html). Live data comes from the
 * same sources as the public site: Soroban RPC for vault USDC balances
 * (getLedgerEntries, precomputed SAC ledger keys) and Horizon testnet
 * for the live activity feed. On ANY failure a field shows
 * "unavailable" — never a stale or invented number.
 *
 * Memos: the chain knows who, when and how much — never "for what".
 * A memo is a short note the owner attaches to a payment ("API credits",
 * "agent groceries"), saved in this browser only (localStorage, keyed
 * by transaction hash). Nothing about memos touches the chain.
 *
 * Blocked attempts have no transaction hash by design (a Soroban revert
 * is never submitted), so they are listed from the verified record with
 * their error code and the follow-up proof transaction.
 */
(function () {
  "use strict";

  // --- Demo auth gate: back to login unless this browser logged in.
  if (sessionStorage.getItem("guardorbit:owner") !== "test") {
    window.location.replace("login.html");
    return;
  }

  var RPC_URL = "https://soroban-testnet.stellar.org";
  var HORIZON_URL = "https://horizon-testnet.stellar.org";
  var MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX";
  var MERCHANT_SHORT = "GDUH…WNKX";
  var USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  var USDC_DECIMALS = 7;
  var EXPLORER_TX = "https://stellar.expert/explorer/testnet/tx/";
  var MEMO_PREFIX = "guardorbit:memo:";

  // Same four vaults as the public site (app.js) — same addresses,
  // same balance keys, same verified activity record.
  var VAULTS = [
    {
      id: "vault2",
      label: "Vault #2 · Will's vault",
      shortLabel: "Vault #2 · yours",
      address: "CBPNHMCBKJ7B4MZER7ZPASNWVCFJZNFFH3MNEME2VXN4XQKIY6YCNC2Z",
      addressShort: "CBPN…NC2Z",
      owner: "GCN4SXRJCY5BXW43TVT3I7RR5X4JJ34VO6UBTW5NJAXLK4FTOY2I6SLZ",
      ownerShort: "GCN4…SLZ",
      balanceKeyB64:
        "AAAABgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAABAAAAABAAAAAgAAAA8AAAAHQmFsYW5jZQAAAAASAAAAAV7TsEFSfh4zJI/y8Em2qIqctKU+2NIwmq3by8FIx7AmAAAAAQ==",
      contractScValB64:
        "AAAAEgAAAAFe07BBUn4eMySP8vBJtqiKnLSlPtjSMJqt28vBSMewJg==",
      needsSetup: false,
      version: "guarded-wallet 0.4.0",
      guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · no price band (0.4.0)",
      dailyCapUsdc: 20,
      spentLabel: "19.01 / 20 USDC",
      spentPct: 95,
      lastVerified: "Last verified vault balance: 80.99 USDC (21 Dec 2026, ledger 6363388).",
      activity: [
        { kind: "out", label: "Pay $5 — Will via Varial Wallet", sub: "Ledger 6363388", amount: "−5.00 USDC", hash: "5f20051cc38859f69c4cb2659cd119b9e447cb29c3393d8929c2768947e2c9d9" },
        { kind: "out", label: "Pay $5 — Will via Varial Wallet", sub: "Ledger 6363384", amount: "−5.00 USDC", hash: "ddb2b019fddfde704d0399d06f5715675263937b2d664bb5320145772dbfbc1b" },
        { kind: "out", label: "Pay $1 — Will via Varial Wallet", sub: "Ledger 6363209", amount: "−1.00 USDC", hash: "812bb56c968a7481ef2a1ca65be4de07d2c7cc6b07b03d52da8a76fcc18f1a55" },
        { kind: "out", label: "Pay $3 — Will via Varial Wallet", sub: "Ledger 6363114", amount: "−3.00 USDC", hash: "fecdc3ecdefbfde8020d3714e1a683f4cd03323d58bfddaa281b20f2db0e9b96" },
        { kind: "out", label: "Pay $5 — Will via Varial Wallet", sub: "Ledger 6363037", amount: "−5.00 USDC", hash: "486c15f088c339281a334bab413c06a4b9caa2497ccb7f67d4d81c59c687cb3f" },
        { kind: "out", label: "First pay — Will via Varial Wallet", sub: "Ledger 6362892", amount: "−0.01 USDC", hash: "24bdb5e4b66ab8576b6b1da4372ca996d7b129508ad54e10487f946f7e5624de" },
        { kind: "in", label: "Vault funded", sub: "Ledger 6362583", amount: "+100.00 USDC", hash: "77dcbd697e77148a03c4e91ad678589ce77a4d07e2b66a9b619a791206195e2c" },
        { kind: "in", label: "Vault created", sub: "Ledger 6362578", amount: "—", hash: "2108efbe255186dcfd3e63ae5d5098ada91c394bd6de8135223cf1b271c01c2a" },
      ],
    },
    {
      id: "vault7",
      label: "Vault #7 · demo vault",
      shortLabel: "Vault #7 · demo",
      address: "CDGSYZ72HPEUFCJH2W7FWUN4K3S4YZXTUG6YZ2NF4YQVRH5FHOQYVVOP",
      addressShort: "CDGS…VVOP",
      owner: "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3",
      ownerShort: "GAFT…SJ3",
      balanceKeyB64:
        "AAAABgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAABAAAAABAAAAAgAAAA8AAAAHQmFsYW5jZQAAAAASAAAAAc0sZ/o7yUKJJ9W+W1G8VuXMZvOhvYzppeYhWJ+lO6GKAAAAAQ==",
      contractScValB64:
        "AAAAEgAAAAHNLGf6O8lCiSfVvltRvFblzGbzob2M6aXmIVifpTuhig==",
      needsSetup: false,
      version: "guarded-wallet 0.4.0",
      guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · no price band (0.4.0)",
      dailyCapUsdc: 20,
      spentLabel: "0.00 / 20 USDC",
      spentPct: 0,
      lastVerified: "Last verified vault balance: 89.96 USDC (21 Dec 2026, ledger 6355064).",
      activity: [
        { kind: "out", label: "Good pay", sub: "Ledger 6353513", amount: "−5.00 USDC", hash: "97a5b45430e7abbbc488c415280850eb0b53989780b230ecc38dbb93e13ee45b" },
        { kind: "out", label: "Recovery pay", sub: "Ledger 6353516 · after a forced block", amount: "−5.00 USDC", hash: "b91097b3755421203eefd0f0527343c5c9e8093f0b8270f9f9b00b5721415e72" },
        { kind: "out", label: "Merchant buy", sub: "Ledger 6353553", amount: "−0.01 USDC", hash: "dca4224dcee2f23e223507eac529080d971db6f612db2f0d162101d74717a4a9" },
        { kind: "out", label: "Demo replay — good pay", sub: "Ledger 6353541", amount: "−0.01 USDC", hash: "4f9d69f778e88b0eb335ae829f9fd77cc69fb796805f8c87b1fc6be35fffefd6" },
        { kind: "out", label: "Demo replay — recovery pay", sub: "Ledger 6353546", amount: "−0.01 USDC", hash: "32fae2385d2052466f8adc622d73056544a943f53670679ba5b86ef132bb0a08" },
        { kind: "in", label: "Vault funded", sub: "Ledger 6353512", amount: "+100.00 USDC", hash: "117a33696dce21b6e9f5d5f018a659c2a027c0699fc18c380e0458e6bf1e3a52" },
        { kind: "in", label: "Vault created", sub: "Ledger 6353509", amount: "—", hash: "005f4fd6002dcdbd8d86a3a46548910ee06284f07ff93c0f315623c2e94c62f2" },
      ],
    },
    {
      id: "vault8",
      label: "Vault #8 · price-band demo vault",
      shortLabel: "Vault #8 · demo",
      address: "CBXTFSOQHWCMAYGKKVILLIRMYOLJIH2Z5T66MYAVONG3XGRBEDDHNVIB",
      addressShort: "CBXT…NVIB",
      owner: "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3",
      ownerShort: "GAFT…SJ3",
      balanceKeyB64:
        "AAAABgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAABAAAAABAAAAAgAAAA8AAAAHQmFsYW5jZQAAAAASAAAAAW8yydA9hMBgylVQtaIsw5aUH1ns/eZgFXNNu5ohIMZ2AAAAAQ==",
      contractScValB64:
        "AAAAEgAAAAFvMsnQPYTAYMpVULWiLMOWlB9Z7P3mYBVzTbuaISDGdg==",
      needsSetup: false,
      version: "guarded-wallet 0.5.0",
      guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · band $0.95–$1.05",
      dailyCapUsdc: 20,
      spentLabel: "10.00 / 20 USDC",
      spentPct: 50,
      lastVerified: "Last verified vault balance: 90.00 USDC (21 Dec 2026, ledger 6363535).",
      activity: [
        { kind: "out", label: "Good pay", sub: "Ledger 6363518", amount: "−5.00 USDC", hash: "976b9bc24f0ba60c6333ef99285fdaa61b07f68c6ee01dd56c85501ba7cb03f5" },
        { kind: "out", label: "Recovery pay", sub: "Ledger 6363521 · after a forced out-of-band block", amount: "−5.00 USDC", hash: "5848fd29cf62961f33d98c788884bd833ead69ae4e42427255a72b6340b21d55" },
        { kind: "in", label: "Vault funded", sub: "Ledger 6363516", amount: "+100.00 USDC", hash: "ad18cd33bba24d38534fe6233bc3ed0d729f166dc34ea67902c79b5952111eb6" },
        { kind: "in", label: "Vault initialized", sub: "Ledger 6363513", amount: "—", hash: "776158750c4c3bdf010f17e83d33f536737e804f02ba62f3565c37035785149d" },
      ],
    },
    {
      id: "vault9",
      label: "Vault #9 · agent-keys demo vault",
      shortLabel: "Vault #9 · agent keys",
      address: "CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K",
      addressShort: "CDGU…HT3K",
      owner: "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3",
      ownerShort: "GAFT…SJ3",
      balanceKeyB64:
        "AAAABgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAABAAAAABAAAAAgAAAA8AAAAHQmFsYW5jZQAAAAASAAAAAc1PFjEVggk+iluOnIA8E4qbIe6E8CBP8M4OWElgVViTAAAAAQ==",
      contractScValB64:
        "AAAAEgAAAAHNTxYxFYIJPopbjpyAPBOKmyHuhPAgT/DODlhJYFVYkw==",
      needsSetup: false,
      version: "guarded-wallet 0.6.0",
      guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · band $0.95–$1.05",
      agent: {
        address: "GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH",
        addressShort: "GDEK…YZXH",
        perTxCapUsdc: 1,
        dailyCapUsdc: 5,
        expiry: "28 Dec 2026 16:03 WIB",
        revoked: false,
        note: "Agent key GDEK…YZXH · 1 USDC/tx · 5 USDC/day · expires 28 Dec 2026 16:03 WIB · allowed.",
      },
      dailyCapUsdc: 20,
      spentLabel: "3.00 / 20 USDC",
      spentPct: 15,
      lastVerified: "Last verified vault balance: 97.00 USDC (21 Dec 2026, ledger 6364068).",
      activity: [
        { kind: "out", label: "Agent pay $1 — session key (MCP)", sub: "Ledger 6364053", amount: "−1.00 USDC", hash: "e519c863f77fa914027c750079d1ef6dd22f526673d696f24c9188dbf3e02ff9" },
        { kind: "in", label: "Agent key re-granted", sub: "Ledger 6364028", amount: "—", hash: "c6731541df28e11f31d12289bea7b67448433017a7aa55bec65b08e0e223810b" },
        { kind: "out", label: "Pay $1 — owner", sub: "Ledger 6364019", amount: "−1.00 USDC", hash: "bd2cb31e7a2b077828f4074fec41b9d3327f5fa7e529d8119ecc43b784c23d1a" },
        { kind: "out", label: "Agent pay $1 — session key", sub: "Ledger 6364017", amount: "−1.00 USDC", hash: "c41a52df22bae842d50d8f54f1d388a8380bc58c5d0a3d204884c3bab7bd1cc2" },
        { kind: "in", label: "Agent key granted", sub: "Ledger 6364015", amount: "—", hash: "7b5c754c65453dd051d9844ecf57952a7eb5614f67843ff4a12a26c30b394d65" },
        { kind: "in", label: "Vault funded", sub: "Ledger 6364014", amount: "+100.00 USDC", hash: "593fe33df2c2cb189f59f7b47839ee777ec51c77c0c6485df9cf4f95f0e788d0" },
        { kind: "in", label: "Vault initialized", sub: "Ledger 6364011", amount: "—", hash: "e59ded9b374a7e854ee3fb34cb2727898b4126b1465bcbf1c7fd1a336b7e3644" },
      ],
    },
  ];

  // Verified blocked attempts (21 Dec 2026). No transaction hash exists
  // for any of them — a Soroban revert is never submitted — so the proof
  // is the error code plus the follow-up transaction named here.
  var BLOCKED = [
    { vault: "vault2", attempted: "Pay $5", error: "Error #7", reason: "Daily cap — 19.01 / 20 USDC already spent that day", date: "21 Dec 2026", proof: "Cap resets 07:00 WIB 22 Dec 2026; no transaction hash exists for a blocked pay." },
    { vault: "vault7", attempted: "Pay $5 (forced stale price)", error: "Error #12", reason: "Price guard — stale/missing price", date: "21 Dec 2026", proof: "Recovery pay after the block: tx b91097b3… · ledger 6353516." },
    { vault: "vault8", attempted: "Pay $5 (band tightened to $0.90–$0.95)", error: "Error #12 / out_of_band", reason: "Absolute band — price outside $0.95–$1.05 even though both feeds agreed", date: "21 Dec 2026", proof: "Band set: tx e5b806da… · ledger 6363519. Band restored: tx f79bad86… · ledger 6363520. Recovery pay: tx 5848fd29… · ledger 6363521." },
    { vault: "vault9", attempted: "Agent pay $5", error: "Error #15", reason: "Agent over per-transaction cap (1 USDC/tx)", date: "21 Dec 2026", proof: "Agent key revoked (ledger 6364018), then re-granted: tx c6731541… · ledger 6364028." },
    { vault: "vault9", attempted: "Agent pay $1 after revoke", error: "Error #13", reason: "Agent not authorized — key was revoked", date: "21 Dec 2026", proof: "Owner pay still worked afterwards: tx bd2cb31e… · ledger 6364019." },
  ];

  var selectedVaultId = "vault2";
  var currentPage = "overview";
  var currentEntries = [];

  var $ = function (id) { return document.getElementById(id); };
  var TIMEOUT_MS = 15000;

  function selectedVault() {
    var found = null;
    VAULTS.forEach(function (v) { if (v.id === selectedVaultId) found = v; });
    return found || VAULTS[0];
  }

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

  function decodeSacBalance(valB64) {
    var bytes = b64ToBytes(valB64);
    var needle = [0x61, 0x6d, 0x6f, 0x75, 0x6e, 0x74];
    var idx = -1;
    outer: for (var i = 0; i + 6 <= bytes.length; i++) {
      for (var j = 0; j < 6; j++) {
        if (bytes[i + j] !== needle[j]) continue outer;
      }
      idx = i;
      break;
    }
    if (idx < 0) throw new Error("amount field not found in entry value");
    var off = idx + 6 + 2 + 4;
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

  function getVaultBalance(vault) {
    return fetchJson(RPC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLedgerEntries",
        params: { keys: [vault.balanceKeyB64] }
      })
    }).then(function (resp) {
      var entries = resp && resp.result && resp.result.entries;
      if (!entries || entries.length === 0) throw new Error("no ledger entry returned");
      var xdr = entries[0].xdr || entries[0].val;
      if (!xdr) throw new Error("ledger entry has no value");
      return formatUsdc(decodeSacBalance(xdr));
    });
  }

  function getUsdcBalance(accountId) {
    return fetchJson(HORIZON_URL + "/accounts/" + accountId).then(function (data) {
      var usdc = null;
      (data.balances || []).forEach(function (b) {
        if (b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER) usdc = b.balance;
      });
      if (usdc === null) return formatUsdc(0n);
      return formatUsdc(BigInt(Math.round(parseFloat(usdc) * 1e7)));
    });
  }

  function setText(id, text) { var el = $(id); if (el) el.textContent = text; }

  // --- Memos (this browser only) -------------------------------------
  function memoKey(hash) { return MEMO_PREFIX + hash; }
  function getMemo(hash) {
    try { return localStorage.getItem(memoKey(hash)) || ""; } catch (e) { return ""; }
  }
  function setMemo(hash, text) {
    try {
      if (text) localStorage.setItem(memoKey(hash), text);
      else localStorage.removeItem(memoKey(hash));
    } catch (e) { /* storage unavailable — memo stays unsaved */ }
  }

  // --- Live activity (same source as the public site) -----------------
  function scValBytes(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function scValSymbol(b64) {
    try {
      var bytes = scValBytes(b64);
      if (bytes.length < 8) return null;
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (view.getUint32(0, false) !== 15) return null;
      var len = view.getUint32(4, false);
      var s = "";
      for (var i = 0; i < len && 8 + i < bytes.length; i++) s += String.fromCharCode(bytes[8 + i]);
      return s;
    } catch (e) { return null; }
  }
  function scValI128(b64) {
    try {
      var bytes = scValBytes(b64);
      if (bytes.length < 20) return null;
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (view.getUint32(0, false) !== 10) return null;
      var hi = view.getBigInt64(4, false);
      var lo = view.getBigUint64(12, false);
      return hi * (2n ** 64n) + lo;
    } catch (e) { return null; }
  }
  function fmtTime(iso) {
    try {
      return new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }) + " WIB";
    } catch (e) { return iso; }
  }

  var LIVE_FN_LABELS = { pay: "Pay", agent_pay: "Agent pay", init: "Vault initialized", set_guard: "Guard set", add_recipient: "Merchant allowlisted", remove_recipient: "Recipient removed", set_price_band: "Price band set", set_guard_params: "Guard params set", grant_agent: "Agent key granted", revoke_agent: "Agent key revoked" };

  function liveActivityEntries(vault, ops) {
    var entries = [];
    var seen = {};
    ops.forEach(function (op) {
      if (!op.transaction_successful || seen[op.transaction_hash]) return;
      seen[op.transaction_hash] = true;
      if (op.type === "payment" && op.asset_code === "USDC" && op.to === vault.address) {
        entries.push({ kind: "in", label: "Vault funded", sub: fmtTime(op.created_at), amount: "+" + parseFloat(op.amount).toFixed(2) + " USDC", hash: op.transaction_hash });
        return;
      }
      if (op.type !== "invoke_host_function") return;
      var params = op.parameters || [];
      if (!params[0] || params[0].value !== vault.contractScValB64) return;
      var fn = params[1] ? scValSymbol(params[1].value) : null;
      if (!fn || !LIVE_FN_LABELS[fn]) return;
      if (fn === "pay") {
        var units = params[3] ? scValI128(params[3].value) : null;
        var usdc = units === null ? null : Number(units) / 1e7;
        var via = vault.id === "vault2" ? " — via Varial Wallet" : "";
        entries.push({ kind: "out", label: usdc === null ? "Pay" + via : "Pay $" + usdc.toFixed(2) + via, sub: fmtTime(op.created_at), amount: usdc === null ? "− USDC" : "−" + usdc.toFixed(2) + " USDC", hash: op.transaction_hash, units: units, day: (op.created_at || "").slice(0, 10) });
      } else if (fn === "agent_pay") {
        var aUnits = params[4] ? scValI128(params[4].value) : null;
        var aUsdc = aUnits === null ? null : Number(aUnits) / 1e7;
        entries.push({ kind: "out", label: aUsdc === null ? "Agent pay — session key" : "Agent pay $" + aUsdc.toFixed(2) + " — session key", sub: fmtTime(op.created_at), amount: aUsdc === null ? "− USDC" : "−" + aUsdc.toFixed(2) + " USDC", hash: op.transaction_hash, units: aUnits, day: (op.created_at || "").slice(0, 10) });
      } else {
        entries.push({ kind: "in", label: LIVE_FN_LABELS[fn], sub: fmtTime(op.created_at), amount: "—", hash: op.transaction_hash });
      }
    });
    return entries;
  }

  function refreshLiveActivity(vault) {
    vault = vault || selectedVault();
    if (!vault) return Promise.resolve(false);
    var fetches = [fetchJson(HORIZON_URL + "/accounts/" + vault.owner + "/operations?order=desc&limit=200")];
    if (vault.agent) {
      fetches.push(fetchJson(HORIZON_URL + "/accounts/" + vault.agent.address + "/operations?order=desc&limit=200"));
    }
    return Promise.all(fetches.map(function (p) { return p.catch(function () { return { _embedded: { records: [] } }; }); }))
      .then(function (datas) {
        var ops = [];
        datas.forEach(function (data) {
          ops = ops.concat((data._embedded && data._embedded.records) || []);
        });
        var entries = liveActivityEntries(vault, ops);
        if (entries.length === 0) return false;
        var seen = {};
        entries.forEach(function (e) { seen[e.hash] = true; });
        vault.activity.forEach(function (e) {
          if (!seen[e.hash]) entries.push(e);
        });
        currentEntries = entries;
        renderAll(vault);
        var todayUtc = new Date().toISOString().slice(0, 10);
        var spentUnits = 0n;
        entries.forEach(function (e) {
          if (e.units && e.day === todayUtc) spentUnits += e.units;
        });
        var spentUsdc = Number(spentUnits) / 1e7;
        setText("dash-spent-label", spentUsdc.toFixed(2) + " / " + vault.dailyCapUsdc + " USDC");
        var fill = $("dash-spent-fill");
        if (fill) fill.style.width = Math.min(100, Math.round(spentUsdc / vault.dailyCapUsdc * 100)) + "%";
        return true;
      })
      .catch(function () { return false; });
  }

  // --- Rendering -------------------------------------------------------
  function parseAmount(entry) {
    if (!entry.amount || entry.amount === "—") return 0;
    var n = parseFloat(entry.amount.replace(/[^0-9.]/g, ""));
    return isNaN(n) ? 0 : n;
  }

  function activityRow(entry) {
    var li = document.createElement("li");
    li.className = "dash-tx";
    var a = document.createElement("a");
    a.href = EXPLORER_TX + entry.hash;
    a.target = "_blank";
    a.rel = "noopener";
    var icon = document.createElement("span");
    icon.className = "tx-icon " + entry.kind;
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = entry.kind === "in" ? "↓" : "↑";
    var body = document.createElement("span");
    body.className = "tx-body";
    var label = document.createElement("span");
    label.className = "tx-label";
    label.textContent = entry.label;
    var sub = document.createElement("span");
    sub.className = "tx-sub";
    sub.textContent = entry.sub;
    body.appendChild(label);
    body.appendChild(sub);
    var amount = document.createElement("span");
    amount.className = "tx-amount " + entry.kind;
    amount.textContent = entry.amount;
    a.appendChild(icon);
    a.appendChild(body);
    a.appendChild(amount);
    li.appendChild(a);

    // Memo: a form-like column under the row. Saved in this browser only.
    var memoWrap = document.createElement("div");
    memoWrap.className = "memo-wrap";
    var memo = getMemo(entry.hash);
    if (memo) {
      var memoText = document.createElement("span");
      memoText.className = "memo-text";
      memoText.textContent = "Memo: " + memo;
      var editBtn = document.createElement("button");
      editBtn.className = "btn-copy";
      editBtn.type = "button";
      editBtn.textContent = "Edit memo";
      editBtn.addEventListener("click", function () { showMemoForm(memoWrap, entry, memo); });
      memoWrap.appendChild(memoText);
      memoWrap.appendChild(editBtn);
    } else {
      var addBtn = document.createElement("button");
      addBtn.className = "btn-copy";
      addBtn.type = "button";
      addBtn.textContent = "Add memo";
      addBtn.addEventListener("click", function () { showMemoForm(memoWrap, entry, ""); });
      memoWrap.appendChild(addBtn);
    }
    li.appendChild(memoWrap);
    return li;
  }

  function showMemoForm(wrap, entry, existing) {
    wrap.innerHTML = "";
    var input = document.createElement("input");
    input.className = "field-input memo-input";
    input.type = "text";
    input.maxLength = 120;
    input.placeholder = "What was this for? e.g. API credits, agent groceries";
    input.value = existing || "";
    var saveBtn = document.createElement("button");
    saveBtn.className = "btn-pay primary memo-save";
    saveBtn.type = "button";
    saveBtn.textContent = "Save memo";
    var cancelBtn = document.createElement("button");
    cancelBtn.className = "btn-copy";
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancel";
    saveBtn.addEventListener("click", function () {
      setMemo(entry.hash, input.value.trim());
      renderAll(selectedVault());
    });
    cancelBtn.addEventListener("click", function () { renderAll(selectedVault()); });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); saveBtn.click(); }
    });
    wrap.appendChild(input);
    wrap.appendChild(saveBtn);
    wrap.appendChild(cancelBtn);
    input.focus();
  }

  function renderActivityList(listEl, entries, withMemo) {
    if (!listEl) return;
    listEl.innerHTML = "";
    if (entries.length === 0) return;
    entries.forEach(function (entry) {
      if (withMemo) {
        listEl.appendChild(activityRow(entry));
      } else {
        var li = document.createElement("li");
        var a = document.createElement("a");
        a.href = EXPLORER_TX + entry.hash;
        a.target = "_blank";
        a.rel = "noopener";
        var icon = document.createElement("span");
        icon.className = "tx-icon " + entry.kind;
        icon.setAttribute("aria-hidden", "true");
        icon.textContent = entry.kind === "in" ? "↓" : "↑";
        var body = document.createElement("span");
        body.className = "tx-body";
        var label = document.createElement("span");
        label.className = "tx-label";
        label.textContent = entry.label;
        var sub = document.createElement("span");
        sub.className = "tx-sub";
        sub.textContent = entry.sub;
        body.appendChild(label);
        body.appendChild(sub);
        var amount = document.createElement("span");
        amount.className = "tx-amount " + entry.kind;
        amount.textContent = entry.amount;
        a.appendChild(icon);
        a.appendChild(body);
        a.appendChild(amount);
        li.appendChild(a);
        listEl.appendChild(li);
      }
    });
  }

  function totals(entries) {
    var out = 0, inn = 0, agentPays = 0, withMemo = 0;
    entries.forEach(function (e) {
      var n = parseAmount(e);
      if (e.kind === "out") out += n;
      if (e.kind === "in") inn += n;
      if (/^Agent pay/.test(e.label)) agentPays += 1;
      if (getMemo(e.hash)) withMemo += 1;
    });
    return { out: out, inn: inn, agentPays: agentPays, withMemo: withMemo };
  }

  function renderAll(vault) {
    var entries = currentEntries.length ? currentEntries : vault.activity;
    var t = totals(entries);
    // Overview
    setText("dash-vault-label", vault.label + " · USDC");
    setText("dash-guard-config", vault.guardNote);
    setText("dash-vault-version", vault.version);
    setText("dash-guard-config-2", vault.guardNote);
    var copyBtn = $("dash-vault-copy-btn");
    if (copyBtn) {
      copyBtn.setAttribute("data-copy", vault.address);
      copyBtn.textContent = vault.addressShort + " 📋";
    }
    setText("dash-total-out", t.out.toFixed(2) + " USDC");
    setText("dash-total-in", t.inn.toFixed(2) + " USDC");
    setText("dash-memo-count", t.withMemo + " / " + entries.length + " payments");
    var blockedHere = BLOCKED.filter(function (b) { return b.vault === vault.id; }).length;
    setText("dash-blocked-count", blockedHere + " on record");
    renderActivityList($("dash-recent-list"), entries.slice(0, 5), false);
    // Activity
    setText("act-total-out", t.out.toFixed(2) + " USDC");
    setText("act-total-in", t.inn.toFixed(2) + " USDC");
    setText("act-agent-count", t.agentPays + " pays");
    setText("act-memo-count", t.withMemo + " / " + entries.length);
    renderActivityList($("dash-tx-list"), entries, true);
    // Agents
    renderAgents(vault, entries);
    // Blocked
    renderBlocked(vault);
    // Allowlist
    renderAllowlist(vault);
  }

  function renderAgents(vault, entries) {
    var list = $("dash-agent-list");
    if (!list) return;
    list.innerHTML = "";
    if (!vault.agent) {
      var p = document.createElement("p");
      p.className = "muted";
      p.textContent = "No agent key on this vault — pays need the owner's Varial Wallet signature. Vault #9 is the demo vault with a session key.";
      list.appendChild(p);
    } else {
      var a = vault.agent;
      var agentSpent = 0;
      entries.forEach(function (e) {
        if (/^Agent pay/.test(e.label) && e.units) agentSpent += Number(e.units) / 1e7;
      });
      var card = document.createElement("div");
      card.className = "addr-row";
      card.innerHTML =
        '<span class="addr-icon" aria-hidden="true">🤖</span>' +
        '<div class="addr-body"><span class="addr-name">Demo agent ' + a.addressShort + '</span>' +
        '<span class="addr-short">' + a.perTxCapUsdc + ' USDC/tx · ' + a.dailyCapUsdc + ' USDC/day · expires ' + a.expiry + '</span>' +
        '<span class="addr-short">Status: ' + (a.revoked ? 'revoked' : 'allowed') + ' · spent by agent (this list): ' + agentSpent.toFixed(2) + ' USDC</span></div>';
      var copyBtn = document.createElement("button");
      copyBtn.className = "btn-copy";
      copyBtn.type = "button";
      copyBtn.textContent = "Copy";
      copyBtn.setAttribute("data-copy", a.address);
      copyBtn.addEventListener("click", function () { copyText(a.address, copyBtn); });
      card.appendChild(copyBtn);
      list.appendChild(card);
      var note = document.createElement("p");
      note.className = "muted";
      note.textContent = "The agent signs with its own key; the owner key never leaves the owner. Revoking a key is an owner-signed transaction — the demo key was revoked once (ledger 6364018) and re-granted (ledger 6364028).";
      list.appendChild(note);
    }
    var agentEntries = entries.filter(function (e) { return /^Agent pay/.test(e.label); });
    renderActivityList($("dash-agent-pays"), agentEntries, false);
    var noteEl = $("dash-agent-pays-note");
    if (noteEl) noteEl.textContent = agentEntries.length ? agentEntries.length + " agent pay(s) on this vault." : "No agent pays on this vault yet.";
  }

  function renderBlocked(vault) {
    var list = $("dash-blocked-list");
    if (!list) return;
    list.innerHTML = "";
    var here = BLOCKED.filter(function (b) { return b.vault === vault.id; });
    if (!here.length) {
      var p = document.createElement("p");
      p.className = "muted";
      p.textContent = "No blocked payments on record for this vault.";
      list.appendChild(p);
      return;
    }
    here.forEach(function (b) {
      var div = document.createElement("div");
      div.className = "blocked-card";
      var title = document.createElement("p");
      title.className = "blocked-title";
      title.textContent = "✕ " + b.attempted + " — " + b.error;
      var reason = document.createElement("p");
      reason.className = "muted";
      reason.textContent = b.reason + " · " + b.date;
      var proof = document.createElement("p");
      proof.className = "muted";
      proof.textContent = "Proof: " + b.proof;
      div.appendChild(title);
      div.appendChild(reason);
      div.appendChild(proof);
      list.appendChild(div);
    });
  }

  function renderAllowlist(vault) {
    var list = $("dash-allowlist-list");
    if (!list) return;
    list.innerHTML = "";
    var row = document.createElement("div");
    row.className = "addr-row";
    row.innerHTML =
      '<span class="addr-icon" aria-hidden="true">🏪</span>' +
      '<div class="addr-body"><span class="addr-name">Merchant</span>' +
      '<span class="addr-short">' + MERCHANT_SHORT + '</span></div>';
    var copyBtn = document.createElement("button");
    copyBtn.className = "btn-copy";
    copyBtn.type = "button";
    copyBtn.textContent = "Copy";
    copyBtn.setAttribute("data-copy", MERCHANT);
    copyBtn.addEventListener("click", function () { copyText(MERCHANT, copyBtn); });
    row.appendChild(copyBtn);
    list.appendChild(row);
    var note = document.createElement("p");
    note.className = "muted";
    note.textContent = "Only approved recipients can be paid. This allowlist is the same on every vault shown here — the merchant was added by the owner at setup.";
    list.appendChild(note);
  }

  function refresh() {
    var vault = selectedVault();
    var state = $("dash-live-state");
    state.className = "balance-sub";
    state.textContent = "Loading live data…";
    ["dash-balance", "dash-owner-usdc", "dash-merchant-usdc"].forEach(function (id) {
      setText(id, "—");
    });
    setText("dash-spent-label", vault.spentLabel);
    var fill = $("dash-spent-fill");
    if (fill) fill.style.width = vault.spentPct + "%";

    var jobs = [
      getVaultBalance(vault).then(
        function (v) { setText("dash-balance", v); return true; },
        function () { setText("dash-balance", "unavailable"); return false; }
      ),
      getUsdcBalance(vault.owner).then(
        function (v) { setText("dash-owner-usdc", v); return true; },
        function () { setText("dash-owner-usdc", "unavailable"); return false; }
      ),
      getUsdcBalance(MERCHANT).then(
        function (v) { setText("dash-merchant-usdc", v); return true; },
        function () { setText("dash-merchant-usdc", "unavailable"); return false; }
      )
    ];
    Promise.all(jobs).then(function (results) {
      var ok = results.filter(Boolean).length;
      var now = new Date().toLocaleString("en-GB", { timeZone: "Asia/Jakarta" });
      if (ok === results.length) {
        state.className = "balance-sub live";
        state.textContent = "Live · updated " + now + " WIB · Soroban RPC + Horizon testnet";
      } else if (ok > 0) {
        state.className = "balance-sub error";
        state.textContent = "Partially live (" + ok + "/" + results.length + " sources) · " + now + " WIB — failed fields show “unavailable”.";
      } else {
        state.className = "balance-sub error";
        state.textContent = "Could not load live data — check your connection and try Refresh. " + vault.lastVerified;
      }
    });
  }

  function showPage(page) {
    currentPage = page;
    document.querySelectorAll("[data-dash-page]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-dash-page") === page);
    });
    document.querySelectorAll(".dash-page").forEach(function (sec) {
      sec.hidden = sec.id !== "page-" + page;
    });
  }

  function selectVault(id) {
    var found = null;
    VAULTS.forEach(function (v) { if (v.id === id) found = v; });
    if (!found) return;
    selectedVaultId = id;
    currentEntries = [];
    document.querySelectorAll("[data-dash-vault]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-dash-vault") === id);
    });
    renderAll(found);
    refresh();
    refreshLiveActivity(found);
  }

  function copyText(text, btn) {
    function done() {
      var orig = btn.textContent;
      btn.textContent = "Copied ✓";
      setTimeout(function () { btn.textContent = orig; }, 1500);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
    } else {
      fallbackCopy(text, done);
    }
  }
  function fallbackCopy(text, done) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
    done();
  }

  document.addEventListener("DOMContentLoaded", function () {
    $("logout-btn").addEventListener("click", function () {
      sessionStorage.removeItem("guardorbit:owner");
      window.location.replace("login.html");
    });
    $("dash-refresh-btn").addEventListener("click", refresh);
    var vaultCopy = $("dash-vault-copy-btn");
    if (vaultCopy) {
      vaultCopy.addEventListener("click", function () {
        copyText(vaultCopy.getAttribute("data-copy"), vaultCopy);
      });
    }
    document.querySelectorAll("[data-dash-page]").forEach(function (btn) {
      btn.addEventListener("click", function () { showPage(btn.getAttribute("data-dash-page")); });
    });
    document.querySelectorAll("[data-dash-vault]").forEach(function (btn) {
      btn.addEventListener("click", function () { selectVault(btn.getAttribute("data-dash-vault")); });
    });
    renderAll(selectedVault());
    refresh();
    refreshLiveActivity(selectedVault());
  });
})();
