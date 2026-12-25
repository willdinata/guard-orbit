/* Live balances — Guard Orbit (Stellar testnet).
 *
 * Vault USDC balances: read live from Soroban RPC (getLedgerEntries) with
 * the precomputed ledger key for the USDC SAC balance of each vault
 * contract. Owner / merchant USDC: live from Horizon testnet (G-accounts
 * only — Horizon rejects contract IDs, so a vault cannot be read that way).
 *
 * Four vaults: Vault #2 (Will's own Varial Wallet vault, owner GCN4…SLZ),
 * Vault #7 (the demo vault, owner GAFT…SJ3), Vault #8 (the price-band
 * demo vault, guarded-wallet 0.5.0, owner GAFT…SJ3) and Vault #9 (the
 * per-agent session-keys demo vault, guarded-wallet 0.6.0, owner
 * GAFT…SJ3, demo agent GDEK…YZXH). The selector lives in
 * the Pay section; this module renders the balance card, limits, and
 * activity for the selected vault.
 *
 * Per-account start (21 Dec 2026, Will: a new account must start truly
 * from zero — create a vault first). The default vault is:
 *   1. the logged-in account's own vault ("My vault", created from this
 *      page and remembered per username in localStorage), or
 *   2. Vault #2, but ONLY for the judges' demo account (test), which
 *      showcases Will's vault, or
 *   3. NO vault — a new account lands on an empty state and must create
 *      a vault first. Nothing of Vault #2 (balance, spent, activity) is
 *      shown to them. The signing module (soroban.js) also fails closed
 *      on a null selection: no pay, no simulation against Vault #2.
 *
 * On ANY failure a field shows "unavailable" — never a stale or invented
 * number. An account with no USDC balance line shows 0.00 USDC (it holds
 * none), not "unavailable". Last verified balances are stated in the page
 * only as fallback notes, not as live data.
 *
 * Agent keys (Vault #9): the page shows the agent key read-only
 * (address, caps, expiry, revoked or not). The website's Pay stays
 * owner-only via Varial Wallet — Varial Wallet holds the OWNER key, not the
 * agent key — so there is no agent-pay button here; agent pays happen
 * through the MCP connector (see docs/AGENT_KEYS.md).
 */
(function () {
  "use strict";

  var RPC_URL = "https://soroban-testnet.stellar.org";
  var HORIZON_URL = "https://horizon-testnet.stellar.org";
  var MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX";
  // The merchant's address as a Soroban ScVal (base64 XDR), precomputed
  // from the address with the Stellar SDK — used to tell a
  // "Merchant allowlisted" activity entry from any other recipient's
  // add_recipient (which is labelled "Recipient allowlisted").
  var MERCHANT_SCVAL_B64 = "AAAAEgAAAAAAAAAA6HBUhD1k5EarHvNR/jGMvJaN7ejjGh3F3EFsvYdi2cs=";
  // The USDC Stellar Asset Contract as a Soroban ScVal (base64 XDR),
  // precomputed the same way — used to recognise a SAC transfer into
  // the selected vault in the live Activity feed (the Deposit button's
  // path, 21 Dec 2026): transfer(from, to, amount) on this contract.
  var USDC_SAC_SCVAL_B64 = "AAAAEgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQ==";
  var USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  var USDC_DECIMALS = 7;
  var EXPLORER_TX = "https://stellar.expert/explorer/testnet/tx/";

  // SAC balance ledger keys (contract-data entries for ("Balance", vault)
  // under the USDC token contract). Vault #7's key was verified against
  // the value already live on the page; Vault #2's was derived the same
  // way and verified live (100 USDC, ledger 6362594).
  var VAULTS = [
    {
      id: "vault2",
      label: "Vault #2 · Will's vault",
      shortLabel: "Vault #2 · Will's",
      address: "CBPNHMCBKJ7B4MZER7ZPASNWVCFJZNFFH3MNEME2VXN4XQKIY6YCNC2Z",
      addressShort: "CBPN…NC2Z",
      owner: "GCN4SXRJCY5BXW43TVT3I7RR5X4JJ34VO6UBTW5NJAXLK4FTOY2I6SLZ",
      ownerShort: "GCN4…SLZ",
      balanceKeyB64:
        "AAAABgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAABAAAAABAAAAAgAAAA8AAAAHQmFsYW5jZQAAAAASAAAAAV7TsEFSfh4zJI/y8Em2qIqctKU+2NIwmq3by8FIx7AmAAAAAQ==",
      // Address ScVal (base64) for this vault — used to match Horizon
      // invoke operations to this vault when building the live activity
      // feed. Verified against the real operations on 21 Dec 2026.
      contractScValB64:
        "AAAAEgAAAAFe07BBUn4eMySP8vBJtqiKnLSlPtjSMJqt28vBSMewJg==",
      needsSetup: false,
      version: "guarded-wallet 0.4.0",
      guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · no price band (0.4.0)",
      spentLabel: "19.01 / 20 USDC",
      spentPct: 95,
      dailyCapUsdc: 20,
      spentNote: "Set up by Will himself in Varial Wallet on 21 Dec 2026 (init, guard, allowlist). Pays are listed live in Activity below. A third $5 pay was blocked by the daily cap (Error #7) — see the Activity note.",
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
      // Address ScVal (base64) for this vault — see the Vault #2 note.
      contractScValB64:
        "AAAAEgAAAAHNLGf6O8lCiSfVvltRvFblzGbzob2M6aXmIVifpTuhig==",
      needsSetup: false,
      version: "guarded-wallet 0.4.0",
      guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · no price band (0.4.0)",
      spentLabel: "0.00 / 20 USDC",
      spentPct: 0,
      dailyCapUsdc: 20,
      spentNote: "Demo vault — spent today is live from the owner's Horizon operations; the balance above is live too.",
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
      // Address ScVal (base64) for this vault — see the Vault #2 note.
      // Balance key verified live 21 Dec 2026: 90.00 USDC, ledger 6363535.
      contractScValB64:
        "AAAAEgAAAAFvMsnQPYTAYMpVULWiLMOWlB9Z7P3mYBVzTbuaISDGdg==",
      needsSetup: false,
      version: "guarded-wallet 0.5.0",
      guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · band $0.95–$1.05",
      spentLabel: "10.00 / 20 USDC",
      spentPct: 50,
      dailyCapUsdc: 20,
      spentNote: "Price-band demo vault (0.5.0) — good pay, forced out-of-band block (Error #12), recovery pay, all 21 Dec 2026. Spent today is live from the owner's Horizon operations.",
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
      // Address ScVal (base64) for this vault — see the Vault #2 note.
      // Balance key derived the same way as Vault #8's and verified live
      // 21 Dec 2026: 97.00 USDC, ledger 6364068.
      contractScValB64:
        "AAAAEgAAAAHNTxYxFYIJPopbjpyAPBOKmyHuhPAgT/DODlhJYFVYkw==",
      needsSetup: false,
      version: "guarded-wallet 0.6.0",
      guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · band $0.95–$1.05",
      // Agent key (read-only): the demo agent, granted 1 USDC/tx and
      // 5 USDC/day, expiring 28 Dec 2026 16:03 WIB. The agent key signs
      // agent_pay with its OWN key — the owner key never leaves the
      // owner. Revoked once during the proof (ledger 6364018), then
      // re-granted (ledger 6364028). See docs/AGENT_KEYS.md.
      agent: {
        address: "GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH",
        addressShort: "GDEK…YZXH",
        perTxCapUsdc: 1,
        dailyCapUsdc: 5,
        expiry: "28 Dec 2026 16:03 WIB",
        revoked: false,
        note: "Agent key GDEK…YZXH · 1 USDC/tx · 5 USDC/day · expires 28 Dec 2026 16:03 WIB · allowed. The agent signs with its own key; this page's Pay stays owner-only via Varial Wallet (Varial Wallet holds the owner key, not the agent key).",
      },
      spentLabel: "3.00 / 20 USDC",
      spentPct: 15,
      dailyCapUsdc: 20,
      spentNote: "Session-keys demo vault (0.6.0) — grant, agent pay $1 (signed by the agent key), forced #15 block, revoke, post-revoke #13 block, owner pay $1, re-grant, MCP agent pay $1, all 21 Dec 2026. Spent today is live from the owner + agent Horizon operations.",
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
  // --- Per-account vault (see the header note) ---
  // New account, no vault yet: the page IS the create-vault onboarding
  // (Will, 21 Dec 2026: "Buat kayak gini untuk akun baru!"). Every
  // vault-dependent section is hidden and the Create section moves to
  // the top; once a vault exists it moves back under Pay and the vault
  // sections come back.
  function createSection() {
    return document.querySelector('main > section[aria-label="Create your own vault"]');
  }
  function moveCreateSectionToTop() {
    var main = document.querySelector(".phone > main");
    var create = createSection();
    if (main && create) main.prepend(create);
  }
  function moveCreateSectionBack() {
    var pay = document.querySelector('main > section[aria-label="Pay"]');
    var create = createSection();
    if (pay && create) pay.after(create);
  }
  function storageGet(key) {
    try {
      if (typeof localStorage === "undefined") return null;
      return localStorage.getItem(key);
    } catch (e) { return null; }
  }
  function currentUser() {
    try {
      if (typeof sessionStorage === "undefined") return null;
      return sessionStorage.getItem("guard-orbit-session");
    } catch (e) { return null; }
  }
  function loadStoredMyVault() {
    var keys = [];
    var user = currentUser();
    if (user) keys.push("guard-orbit-my-vault:" + user);
    // No legacy fallback: the un-keyed key is browser-wide, not
    // per-account — a new account must never load another account's
    // vault from it (website fix #2, 25 Dec 2026).
    for (var i = 0; i < keys.length; i++) {
      try {
        var raw = storageGet(keys[i]);
        if (!raw) continue;
        var v = JSON.parse(raw);
        if (!v || typeof v.address !== "string" || !v.address.startsWith("C")) continue;
        if (typeof v.owner !== "string" || !v.owner.startsWith("G")) continue;
        if (typeof v.balanceKeyB64 !== "string" || typeof v.contractScValB64 !== "string") continue;
        return v;
      } catch (e) { /* try the next key */ }
    }
    return null;
  }
  // Every vault this account created in this browser, newest first.
  // The list key wins; the old single entry counts as a one-vault list
  // for vaults saved before the list existed.
  function loadStoredMyVaults() {
    var user = currentUser();
    var listKeys = [];
    if (user) listKeys.push("guard-orbit-my-vaults:" + user);
    // No legacy fallback (see loadStoredMyVault above).
    for (var i = 0; i < listKeys.length; i++) {
      try {
        var raw = storageGet(listKeys[i]);
        if (!raw) continue;
        var arr = JSON.parse(raw);
        if (!Array.isArray(arr)) continue;
        var out = [];
        arr.forEach(function (v) {
          if (!v || typeof v.address !== "string" || !v.address.startsWith("C")) return;
          if (typeof v.owner !== "string" || !v.owner.startsWith("G")) return;
          if (typeof v.balanceKeyB64 !== "string" || typeof v.contractScValB64 !== "string") return;
          out.push(v);
        });
        if (out.length) return out;
      } catch (e) { /* try the next key */ }
    }
    var single = loadStoredMyVault();
    return single ? [single] : [];
  }
  // Same entry shape as create-vault.js vaultObject(), built from the
  // stored fields (including the stored ledger keys) so no SDK is
  // needed here. The id "myvault" is what create-vault.js uses for its
  // dedupe check, so the vault is never registered twice.
  function myVaultEntry(v, id, label) {
    id = id || "myvault";
    label = label || "My vault · yours";
    return {
      id: id,
      label: label,
      shortLabel: id === "myvault" ? "My vault" : label,
      address: v.address,
      addressShort: v.address.slice(0, 4) + "…" + v.address.slice(-4),
      owner: v.owner,
      ownerShort: v.owner.slice(0, 4) + "…" + v.owner.slice(-4),
      balanceKeyB64: v.balanceKeyB64,
      contractScValB64: v.contractScValB64,
      needsSetup: false,
      version: "guarded-wallet 0.6.0",
      guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · band $0.95–$1.05",
      spentLabel: "0.00 / 20 USDC",
      spentPct: 0,
      dailyCapUsdc: 20,
      spentNote: "Your vault — created from this page. Fund it with testnet USDC (Deposit above), then pay — pays are listed live in Activity below.",
      lastVerified: "Your vault — created from this page; balance is live above.",
      activity: [
        { kind: "in", label: "Vault initialized", sub: "Ledger " + (v.createdLedger || "—"), amount: "—", hash: v.createdHash || "" },
        { kind: "in", label: "Vault created", sub: "Ledger " + (v.createdLedger || "—"), amount: "—", hash: v.createdHash || "" },
      ].filter(function (e) { return e.hash; }),
    };
  }

  window.GUARDED_VAULTS = VAULTS;
  // No hard-coded default: applyAccount() (below) picks the vault for
  // the logged-in account, and the auth gate calls it again after a
  // fresh login/register in the same page lifetime.
  window.guardedSelectedVaultId = null;
  // Demo vaults are proof vaults (Try-the-guard reads their data), but
  // they are NEVER offered in the picker — every account, demo included,
  // starts as a new user with its own vault (Will, 21 Dec 2026 22:28 WIB:
  // "Pas masuk akun demo dashboardnya bukan pengguna baru, jadikan
  // pengguna baru, kosong dari awal!").
  function applyVaultPickerVisibility() {
    ["vault2", "vault7", "vault8", "vault9"].forEach(function (id) {
      var btn = $("pick-" + id);
      if (btn) btn.hidden = true;
    });
  }
  // The Pay section's owner note is static HTML ("Selected vault:
  // Vault #2…") until JS updates it — without this, a non-demo
  // account with "My vault" selected still reads "Selected vault:
  // Vault #2" (seen on Will's phone 21 Dec 2026 20:54 WIB).
  function updateOwnerNote(vault) {
    var el = $("owner-note");
    if (!el) return;
    if (!vault) {
      el.textContent = "Only this vault's owner can pay — the contract requires the owner's signature, so a pay from any other address fails auth. No vault selected yet — create one below.";
      return;
    }
    el.innerHTML =
      "Only this vault's owner can pay — the contract requires the owner's " +
      "signature, so a pay from any other address fails auth. Selected vault: " +
      vault.label + ", owner " + vault.ownerShort + ". No Varial Wallet? " +
      '<a href="https://varialwallet.com" target="_blank" rel="noopener">Install Varial Wallet ↗</a> ' +
      "and switch it to Stellar Testnet.";
  }
  window.guardedApplyAccount = function () {
    var storedList = loadStoredMyVaults();
    storedList.forEach(function (v, idx) {
      var id = idx === 0 ? "myvault" : "myvault-" + idx;
      var label = idx === 0 ? "My vault · yours" : "My vault · " + v.address.slice(0, 4) + "…" + v.address.slice(-4);
      if (!VAULTS.some(function (x) { return x.id === id; })) VAULTS.push(myVaultEntry(v, id, label));
    });
    if (storedList.length) {
      window.guardedSelectedVaultId = "myvault";
    } else {
      // Empty state: create a vault first — the demo account too (Will,
      // 21 Dec 2026 22:28 WIB). No account starts on someone else's vault.
      window.guardedSelectedVaultId = null;
    }
    applyVaultPickerVisibility();
    renderVault(selectedVault());
    refresh();
    refreshLiveActivity(selectedVault());
  };
  window.guardedSelectVault = function (id) {
    // Nobody can switch onto a demo vault — the demo vaults are proof
    // data for Try-the-guard, not vaults to use. Every account uses
    // only its own vaults (myvault, myvault-1, ...). (Will, 21 Dec 2026
    // 22:28 WIB: demo account starts as a new user, empty.)
    if (id !== "myvault" && id.indexOf("myvault-") !== 0) return;
    var found = null;
    VAULTS.forEach(function (v) { if (v.id === id) found = v; });
    if (!found) return;
    window.guardedSelectedVaultId = id;
    renderVault(found);
    refresh();
    refreshLiveActivity(found);
    window.dispatchEvent(new Event("guarded-vault-change"));
  };

  function selectedVault() {
    var found = null;
    VAULTS.forEach(function (v) { if (v.id === window.guardedSelectedVaultId) found = v; });
    return found; // null when no vault is selected — never fall back to Vault #2
  }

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
      // No entry means the vault holds no USDC yet (a fresh vault has
      // no SAC balance entry at all) — that is 0.00 USDC, not a failed
      // read. A failed fetch still throws and shows "unavailable".
      if (!entries || entries.length === 0) return formatUsdc(0n);
      var xdr = entries[0].xdr || entries[0].val;
      if (!xdr) throw new Error("ledger entry has no value");
      return formatUsdc(decodeSacBalance(xdr));
    });
  }

  // An account with no USDC balance line holds 0 USDC — show that, not
  // "unavailable" (which means the fetch itself failed).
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

  // --- Live allowlist (per vault, from the chain) ---
  // The Allowlist section used to be a static block showing the demo
  // merchant for EVERY vault — a new vault looked like it had "the
  // previous account's" allowlist (Will, 21 Dec 2026). Now it is read
  // live with the contract's get_allowlist view (via the signing
  // module, window.guardedReadAllowlist) and rendered per vault.
  // Recipient notes (keterangan) live in this browser only, keyed by
  // vault + recipient — the chain stores addresses, never notes.
  function shortAddr(addr) { return addr ? addr.slice(0, 4) + "…" + addr.slice(-4) : addr; }
  function recipientNote(vaultAddress, recipient) {
    try { return localStorage.getItem("guard-orbit-recipient-note:" + vaultAddress + ":" + recipient) || ""; }
    catch (e) { return ""; }
  }
  function recipientLabel(vaultAddress, recipient) {
    var note = recipientNote(vaultAddress, recipient);
    if (note) return note;
    if (recipient === MERCHANT) return "Merchant";
    return shortAddr(recipient);
  }
  // Name shown in the Pay "Pay to" picker, kept per address so the
  // signing module can name the recipient in its status lines.
  var payRecipientNames = {};
  window.guardedPayRecipient = function () {
    var sel = $("pay-recipient");
    return sel && sel.value ? sel.value : null;
  };
  window.guardedPayRecipientLabel = function () {
    var addr = window.guardedPayRecipient();
    if (!addr) return null;
    return payRecipientNames[addr] || shortAddr(addr);
  };
  function renderAllowlist(vault, recipients) {
    var list = $("allowlist-list");
    var sel = $("pay-recipient");
    payRecipientNames = {};
    if (!list) return;
    list.innerHTML = "";
    if (!recipients || recipients.length === 0) {
      var empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No recipients yet — add your own below. A new vault starts with an empty allowlist; nothing is carried over from another account.";
      list.appendChild(empty);
    } else {
      recipients.forEach(function (recipient) {
        var name = recipientLabel(vault.address, recipient);
        payRecipientNames[recipient] = name;
        var row = document.createElement("div");
        row.className = "addr-row";
        var icon = document.createElement("span");
        icon.className = "addr-icon";
        icon.setAttribute("aria-hidden", "true");
        icon.textContent = "🏪";
        var body = document.createElement("div");
        body.className = "addr-body";
        var nm = document.createElement("span");
        nm.className = "addr-name";
        nm.textContent = name;
        var sh = document.createElement("span");
        sh.className = "addr-short";
        sh.textContent = shortAddr(recipient);
        body.appendChild(nm);
        body.appendChild(sh);
        var copyBtn = document.createElement("button");
        copyBtn.className = "btn-copy";
        copyBtn.type = "button";
        copyBtn.textContent = "Copy";
        copyBtn.setAttribute("data-copy", recipient);
        copyBtn.addEventListener("click", function () { copyText(recipient, copyBtn); });
        // Remove: the owner manages their own allowlist — add AND
        // remove (Will, 21 Dec 2026: his test5 vault still showed the
        // merchant the old create flow had auto-added). Owner-only,
        // signed in Varial Wallet; the browser confirm is the first gate.
        var removeBtn = document.createElement("button");
        removeBtn.className = "btn-copy";
        removeBtn.type = "button";
        removeBtn.textContent = "Remove";
        removeBtn.addEventListener("click", function () {
          var ok = window.confirm("Remove " + name + " (" + shortAddr(recipient) + ") from this vault's allowlist? This is an owner-only contract call — Varial Wallet will ask you to sign it.");
          if (!ok) return;
          if (typeof window.guardedRemoveRecipient === "function") {
            window.guardedRemoveRecipient(recipient);
          } else {
            var st = $("add-recipient-status");
            if (st) st.textContent = "Could not remove — the signing module did not load. Check your connection and tap Refresh.";
          }
        });
        row.appendChild(icon);
        row.appendChild(body);
        row.appendChild(copyBtn);
        row.appendChild(removeBtn);
        list.appendChild(row);
      });
    }
    // Pay "Pay to" picker: same recipients, same names. Keep the
    // current choice when it is still listed; otherwise prefer the
    // merchant when present, else the first recipient.
    if (sel) {
      var previous = sel.value;
      sel.innerHTML = "";
      (recipients || []).forEach(function (recipient) {
        var opt = document.createElement("option");
        opt.value = recipient;
        opt.textContent = payRecipientNames[recipient] + " — " + shortAddr(recipient);
        sel.appendChild(opt);
      });
      if (previous && (recipients || []).indexOf(previous) !== -1) sel.value = previous;
      else if ((recipients || []).indexOf(MERCHANT) !== -1) sel.value = MERCHANT;
      else if (sel.options.length > 0) sel.selectedIndex = 0;
    }
    window.dispatchEvent(new CustomEvent("guarded-allowlist-change", { detail: { vaultAddress: vault.address, recipients: recipients || [] } }));
  }
  function refreshAllowlist(vault) {
    vault = vault || selectedVault();
    var list = $("allowlist-list");
    var sel = $("pay-recipient");
    if (!vault) {
      if (list) list.innerHTML = "";
      if (sel) sel.innerHTML = "";
      payRecipientNames = {};
      return;
    }
    if (list) list.innerHTML = '<p class="muted">Loading live allowlist…</p>';
    if (typeof window.guardedReadAllowlist !== "function") {
      if (list) list.innerHTML = '<p class="muted">Could not load the live allowlist — the signing module did not load. Check your connection and tap Refresh.</p>';
      if (sel) sel.innerHTML = "";
      return;
    }
    window.guardedReadAllowlist(vault.address).then(function (recipients) {
      // The user may have switched vaults while the read was in
      // flight — only render if this is still the selected vault.
      var current = selectedVault();
      if (!current || current.address !== vault.address) return;
      renderAllowlist(vault, recipients || []);
    }).catch(function () {
      var current = selectedVault();
      if (!current || current.address !== vault.address) return;
      if (list) list.innerHTML = '<p class="muted">Could not load the live allowlist — check your connection and tap Refresh.</p>';
      if (sel) sel.innerHTML = "";
      window.dispatchEvent(new CustomEvent("guarded-allowlist-change", { detail: { vaultAddress: vault.address, recipients: [] } }));
    });
  }
  window.guardedRefreshAllowlist = function () { refreshAllowlist(); };

  function renderVault(vault) {
    var phone = document.querySelector(".phone");
    // Empty state: a new account with no vault yet. The page becomes
    // the create-vault onboarding only — nothing of Vault #2 is shown,
    // no balance, no spent, no activity.
    if (!vault) {
      if (phone) phone.classList.add("no-vault");
      moveCreateSectionToTop();
      setText("vault-label", "No vault yet · USDC");
      var copyBtn0 = $("vault-copy-btn");
      if (copyBtn0) {
        copyBtn0.setAttribute("data-copy", "");
        copyBtn0.textContent = "—";
      }
      setText("guard-config", "—");
      setText("vault-version", "—");
      setText("agent-note", "Create your first vault below (Create your own vault) — then fund it and pay from it.");
      setText("spent-label", "0.00 / — USDC");
      var fill0 = $("spent-fill");
      if (fill0) fill0.style.width = "0%";
      setText("spent-note", "You don't have a vault yet. Create one below — it takes 4 signatures in Varial Wallet — then fund it with testnet USDC from the checklist.");
      document.querySelectorAll("[data-vault-pick]").forEach(function (btn) {
        btn.classList.remove("active");
      });
      var list0 = $("tx-list");
      if (list0) list0.innerHTML = '<li><span class="muted">No activity yet — create your first vault below.</span></li>';
      refreshAllowlist(null);
      applyVaultPickerVisibility();
      updateOwnerNote(null);
      return;
    }
    if (phone) phone.classList.remove("no-vault");
    moveCreateSectionBack();
    setText("vault-label", vault.label + " · USDC");
    var copyBtn = $("vault-copy-btn");
    if (copyBtn) {
      copyBtn.setAttribute("data-copy", vault.address);
      copyBtn.textContent = vault.addressShort + " 📋";
    }
    setText("guard-config", vault.guardNote);
    setText("vault-version", vault.version);
    // Agent key, read-only: shown only for vaults that have one
    // (Vault #9). Other vaults say plainly that no agent key exists.
    setText("agent-note", vault.agent ? vault.agent.note : "No agent key on this vault — pays need the owner's Varial Wallet signature.");
    setText("spent-label", vault.spentLabel);
    var fill = $("spent-fill");
    if (fill) fill.style.width = vault.spentPct + "%";
    setText("spent-note", vault.spentNote);
    document.querySelectorAll("[data-vault-pick]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-vault-pick") === vault.id);
    });
    var list = $("tx-list");
    if (list) renderActivity(vault.activity);
    refreshAllowlist(vault);
    applyVaultPickerVisibility();
    updateOwnerNote(vault);
  }

  function activityItem(tx) {
    var li = document.createElement("li");
    var a = document.createElement("a");
    a.href = EXPLORER_TX + tx.hash;
    a.target = "_blank";
    a.rel = "noopener";
    var icon = document.createElement("span");
    icon.className = "tx-icon " + tx.kind;
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = tx.kind === "in" ? "↓" : "↑";
    var body = document.createElement("span");
    body.className = "tx-body";
    var label = document.createElement("span");
    label.className = "tx-label";
    label.textContent = tx.label;
    var sub = document.createElement("span");
    sub.className = "tx-sub";
    sub.textContent = tx.sub;
    body.appendChild(label);
    body.appendChild(sub);
    var amount = document.createElement("span");
    amount.className = "tx-amount " + tx.kind;
    amount.textContent = tx.amount;
    a.appendChild(icon);
    a.appendChild(body);
    a.appendChild(amount);
    li.appendChild(a);
    return li;
  }

  function renderActivity(entries) {
    var list = $("tx-list");
    if (!list) return;
    list.innerHTML = "";
    entries.forEach(function (tx) {
      list.appendChild(activityItem(tx));
    });
  }

  // --- Live activity (21 Dec 2026, Will: the static list did not update
  // after a pay). The page first renders the curated static list, then
  // replaces it with the vault owner's real recent Horizon operations —
  // so a pay shows up by itself, no code push needed. On any fetch
  // failure the static list simply stays: it is accurate as of the last
  // push, and a failed fetch never invents entries.
  function scValBytes(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  // Symbol ScVal: u32 type (15) + u32 length + ASCII.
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
  // I128 ScVal: u32 type (10) + i64 hi + u64 lo, big-endian.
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

  // agent_pay params: [contract, fn, agent, recipient, amount] — the
  // amount is params[4], not params[3] as for pay. grant/revoke are
  // key-lifecycle events, shown as "in" rows with no amount.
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
      var fn = params[1] ? scValSymbol(params[1].value) : null;
      // SAC transfer into this vault (the Deposit button's path, added
      // 21 Dec 2026): transfer(from, to, amount) on the USDC contract —
      // params[2]=from, params[3]=to, params[4]=amount. A classic
      // payment to the vault is handled above; this is the invoke
      // equivalent, and it is the one the Deposit button produces.
      if (params[0] && params[0].value === USDC_SAC_SCVAL_B64 && fn === "transfer") {
        if (params[3] && params[3].value === vault.contractScValB64) {
          var tUnits = params[4] ? scValI128(params[4].value) : null;
          var tUsdc = tUnits === null ? null : Number(tUnits) / 1e7;
          entries.push({ kind: "in", label: "Vault funded", sub: fmtTime(op.created_at), amount: tUsdc === null ? "+ USDC" : "+" + tUsdc.toFixed(2) + " USDC", hash: op.transaction_hash });
        }
        return;
      }
      if (!params[0] || params[0].value !== vault.contractScValB64) return; // not this vault
      if (!fn || !LIVE_FN_LABELS[fn]) return;
      if (fn === "pay") {
        var units = params[3] ? scValI128(params[3].value) : null;
        var usdc = units === null ? null : Number(units) / 1e7;
        // Only Vault #2's pays really came through Varial Wallet (Will's
        // own wallet); other vaults' pays were made by script/demo, so
        // the label must not claim Varial Wallet for them.
        var via = vault.id === "vault2" ? " — via Varial Wallet" : "";
        // units + UTC day are kept so the live "spent today" sum can use
        // them; the contract's day boundary is UTC (ledger time / 86400).
        entries.push({ kind: "out", label: usdc === null ? "Pay" + via : "Pay $" + usdc.toFixed(2) + via, sub: fmtTime(op.created_at), amount: usdc === null ? "− USDC" : "−" + usdc.toFixed(2) + " USDC", hash: op.transaction_hash, units: units, day: (op.created_at || "").slice(0, 10) });
      } else if (fn === "agent_pay") {
        var aUnits = params[4] ? scValI128(params[4].value) : null;
        var aUsdc = aUnits === null ? null : Number(aUnits) / 1e7;
        entries.push({ kind: "out", label: aUsdc === null ? "Agent pay — session key" : "Agent pay $" + aUsdc.toFixed(2) + " — session key", sub: fmtTime(op.created_at), amount: aUsdc === null ? "− USDC" : "−" + aUsdc.toFixed(2) + " USDC", hash: op.transaction_hash, units: aUnits, day: (op.created_at || "").slice(0, 10) });
      } else {
        // add_recipient: "Merchant allowlisted" only when the added
        // address really is the demo merchant (its ScVal is
        // precomputed above); any other recipient is labelled
        // generically — the note lives in the Allowlist section.
        var addLabel = LIVE_FN_LABELS[fn];
        if (fn === "add_recipient") {
          addLabel = (params[2] && params[2].value === MERCHANT_SCVAL_B64) ? "Merchant allowlisted" : "Recipient allowlisted";
        }
        entries.push({ kind: "in", label: addLabel, sub: fmtTime(op.created_at), amount: "—", hash: op.transaction_hash });
      }
    });
    return entries;
  }

  function refreshLiveActivity(vault) {
    vault = vault || selectedVault();
    if (!vault) return Promise.resolve(false);
    // 200 ops: a full day of activity for these vaults fits in one
    // request, so the spent-today sum below is complete, not a window.
    // Agent-signed txs (source = agent) do NOT appear in the owner's
    // operations list, so vaults with an agent key fetch the agent's
    // operations too and merge them (dedupe by hash).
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
        if (entries.length === 0) return false; // keep the static list
        // Merge: live entries first, then static entries the live feed
        // cannot see (dedupe by hash) — e.g. "Vault funded", whose
        // payment came from the deployer, not the owner, and "Vault
        // created", which is not an invoke on this vault.
        var seen = {};
        entries.forEach(function (e) { seen[e.hash] = true; });
        vault.activity.forEach(function (e) {
          if (!seen[e.hash]) entries.push(e);
        });
        renderActivity(entries);
        // Spent today, live: sum today's pay amounts from the live feed.
        // Verified 21 Dec 2026 against the contract's get_spent_today:
        // Vault #2 8.01 USDC, Vault #7 0.00 USDC — exact match.
        var todayUtc = new Date().toISOString().slice(0, 10);
        var spentUnits = 0n;
        entries.forEach(function (e) {
          if (e.units && e.day === todayUtc) spentUnits += e.units;
        });
        var spentUsdc = Number(spentUnits) / 1e7;
        setText("spent-label", spentUsdc.toFixed(2) + " / " + vault.dailyCapUsdc + " USDC");
        var fill = $("spent-fill");
        if (fill) fill.style.width = Math.min(100, Math.round(spentUsdc / vault.dailyCapUsdc * 100)) + "%";
        var note = $("activity-note");
        if (note) note.textContent = "Live from Horizon testnet — updates automatically after each pay. Tap a transaction to verify it on the explorer. A blocked pay has no transaction hash: a Soroban revert is never submitted; the proof is Error(Contract, #12) + the blocked:price event.";
        return true;
      })
      .catch(function () { return false; }); // silent fallback to the static list
  }
  window.guardedRefreshActivity = function () { refreshLiveActivity(); };
  // Exposed for the offline harness: feed a fabricated Horizon op list
  // and read back the rendered entries.
  window.guardedLiveActivityEntries = liveActivityEntries;

  // Called by the signing module right after a successful pay: show the
  // new transaction at the top instantly, then re-fetch the live feed
  // in the background to confirm it.
  window.guardedAddActivity = function (vaultId, entry) {
    var vault = selectedVault();
    if (!vault || vault.id !== vaultId) return;
    var list = $("tx-list");
    if (list) list.insertBefore(activityItem(entry), list.firstChild);
    refreshLiveActivity(vault);
  };

  function refresh() {
    var vault = selectedVault();
    var state = $("live-state");
    // Empty state: nothing to fetch — a fresh vault has no balance entry
    // until it is funded, and there is no vault at all here yet.
    if (!vault) {
      setText("vault-balance", "0.00 USDC");
      setText("owner-usdc", "—");
      setText("merchant-usdc", "—");
      state.className = "balance-sub";
      state.textContent = "No vault yet — create your first vault below (Create your own vault).";
      refreshAllowlist(null);
      return;
    }
    state.className = "balance-sub";
    state.textContent = "Loading live data…";
    ["vault-balance", "owner-usdc", "merchant-usdc"].forEach(function (id) {
      setText(id, "—");
    });

    var vaultBalText = null;
    var jobs = [
      getVaultBalance(vault).then(
        function (v) { vaultBalText = v; setText("vault-balance", v); return true; },
        function (e) { setText("vault-balance", "unavailable"); return false; }
      ),
      getUsdcBalance(vault.owner).then(
        function (v) { setText("owner-usdc", v); return true; },
        function (e) { setText("owner-usdc", "unavailable"); return false; }
      ),
      getUsdcBalance(MERCHANT).then(
        function (v) { setText("merchant-usdc", v); return true; },
        function (e) { setText("merchant-usdc", "unavailable"); return false; }
      )
    ];
    refreshAllowlist(vault);

    Promise.all(jobs).then(function (results) {
      var ok = results.filter(Boolean).length;
      var now = new Date().toLocaleString("en-GB", { timeZone: "Asia/Jakarta" });
      // The Limits note for a my-vault must follow the live balance:
      // the old static text claimed "holds 0 USDC" even after the
      // vault was funded (seen on Will's phone 21 Dec 2026 22:02 WIB,
      // vault holding 1.00 USDC). Demo vaults keep their own note.
      var balNum = vaultBalText === null ? NaN : parseFloat(vaultBalText);
      if (vault.id.indexOf("myvault") === 0 && !isNaN(balNum) && balNum > 0) {
        setText("spent-note", "Funded — " + vaultBalText + " in the vault. Pays are listed live in Activity below.");
      }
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
  window.guardedRefresh = refresh;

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
    $("refresh-btn").addEventListener("click", refresh);
    Array.prototype.forEach.call(document.querySelectorAll("[data-copy]"), function (btn) {
      btn.addEventListener("click", function () { copyText(btn.getAttribute("data-copy"), btn); });
    });
    document.querySelectorAll("[data-vault-pick]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        window.guardedSelectVault(btn.getAttribute("data-vault-pick"));
      });
    });
    // Pick the vault for the logged-in account (own vault, demo
    // account → Vault #2, new account → empty state) and render it.
    // The auth gate calls guardedApplyAccount again after a fresh
    // login/register in the same page lifetime.
    window.guardedApplyAccount();
  });
})();
