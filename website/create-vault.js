/* Create your own Guard Orbit vault — self-serve deploy from the browser
 * (Stellar testnet only).
 *
 * HONEST DESIGN — read this before changing anything:
 * - This is a NEW flow, separate from the Pay flow (soroban.js) and the
 *   Vault #2 setup flow. It does NOT touch them: no existing vault is
 *   redeployed, no existing default is changed, no contract code is
 *   changed. A visitor deploys a FRESH vault contract and becomes its
 *   owner — the same guarded-wallet 0.6.1 wasm the demo vaults run.
 * - Four signatures, each simulated first (nothing is signed or
 *   submitted until its simulation passes):
 *     1. uploadContractWasm — the wasm bytes are fetched from this site
 *        (website/guarded_wallet.wasm, the tracked build) and checked
 *        against the expected SHA-256 below before anything is built.
 *     2. createCustomContract — the new contract address is read from
 *        the SIMULATION's return value (the RPC itself reports it),
 *        never derived locally and never guessed.
 *     3. init — owner = the visitor, token = testnet USDC, caps 5 / 20
 *        USDC, 1-year expiry. Same arguments as the Vault #2 setup.
 *     4. set_guard — Reflector + RedStone. The contract installs its
 *        defaults (Reflector staleness 3600 s, RedStone 43200 s,
 *        deviation 200 bps, band $0.95–$1.05) — same as Vault #2.
 *   The allowlist is deliberately NOT set here: a new vault starts
 *   EMPTY, and the owner adds their own recipients (with a note each)
 *   in the Allowlist section (Will, 21 Dec 2026) — nothing is added
 *   for the user, and nothing is carried over from another vault.
 *   The visitor pays the testnet fees from their own Varial Wallet account;
 *   each step shows its real tx hash or its real error.
 * - Testnet ONLY, fail-closed: Varial Wallet must provably report Stellar
 *   Testnet (same check as soroban.js); the visitor needs >= 1 XLM for
 *   fees (read live from Horizon — an unfunded account gets the
 *   friendbot link prefilled with their address instead of a button
 *   that would fail); any fetch / sign / simulate failure shows a
 *   plain error, never a fake address or a fake success.
 * - The new vault is remembered in localStorage ("My vault") and added
 *   to the vault picker, so the same page can pay from it and read its
 *   balance: its SAC balance ledger key is derived at runtime with the
 *   SDK, the same construction as the stored Vault #2/#7 keys (verified
 *   in Node: the derivation reproduces Vault #2's stored key exactly).
 *   The remembered vault is stored PER ACCOUNT, under a key that
 *   includes the logged-in username (sessionStorage, set by the auth
 *   gate) — a new account starts truly from zero instead of inheriting
 *   the previous account's vault. The un-keyed legacy entry is only a
 *   read fallback for vaults saved before per-account storage.
 *   The derived SAC balance key and contract ScVal are stored with the
 *   vault, so app.js can render it without the SDK.
 *   A fresh vault holds 0 USDC until the visitor funds it — funding is
 *   MANUAL (see the "Get testnet funds" checklist): the page never
 *   moves anyone's USDC.
 * - BUNDLED, not CDN: this file imports bare package names and is
 *   bundled with esbuild (see build-bundle.sh) into
 *   create-vault.bundle.js. The page loads only local bundles.
 * - What was verified, and what was NOT: the tx construction was
 *   proven in Node with the same SDK calls (balance-key derivation
 *   matches Vault #2's stored key; wasm SHA-256 matches the build;
 *   upload + create transactions build and assemble). The live RPC
 *   SIMULATION could NOT be run from this VM — the egress proxy denies
 *   POST to soroban-testnet.stellar.org in this session (Horizon GET
 *   works) — so the simulate step is verified only in the browser, on
 *   first real use. The Varial Wallet handshake itself (isConnected /
 *   requestAccess / signTransaction) could NOT be tested in this VM —
 *   no extension exists there — so try it in a real browser with
 *   Varial Wallet installed. When Varial Wallet is absent, the page says so
 *   plainly and never shows a fake create button.
 *
 * Uses `@stellar/varial-sdk@7.0.0` — the renamed freighter-api (same five
 * functions, same extension channel; the SDK still talks to
 * `window.freighter`). Swapped 26 Dec 2026; the old
 * `@stellar/freighter-api@6.0.2` import is gone.
 */
import * as StellarSdk from "@stellar/stellar-sdk";
import {
  isConnected,
  requestAccess,
  getAddress,
  getNetwork,
  signTransaction,
} from "@stellar/varial-sdk";

const RPC_URL = "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX";
const REFLECTOR_EXT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const REDSTONE_ADAPTER = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3";
const PER_TX_CAP = 50000000; // 5 USDC
const DAILY_CAP = 200000000; // 20 USDC
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";
const EXPLORER_CONTRACT = "https://stellar.expert/explorer/testnet/contract/";
const WASM_URL = "guarded_wallet.wasm";
// SHA-256 of the tracked wasm build (website/guarded_wallet.wasm,
// copied from target/wasm32v1-none/release/guarded_wallet.wasm,
// guarded-wallet 0.6.1). The fetched bytes must match before any
// transaction is built — a mismatched download fails closed here.
const WASM_SHA256 =
  "0ae4ccadafd899456f81e9f327fd22a4db08ac2ba177761dadc97a578e0a2d18";
const MIN_XLM = 1; // deploy + setup needs well under 1 XLM in fees; the
// floor leaves a comfortable margin and keeps an unfunded account from
// starting a flow that would fail halfway through.
const STORAGE_KEY = "guard-orbit-my-vault";
const LIST_STORAGE_KEY = "guard-orbit-my-vaults";
const MY_VAULT_ID = "myvault";

// Per-account storage: the remembered vault lives under a key that
// includes the logged-in username (set by the auth gate in
// sessionStorage), so a new account starts truly from zero. Without a
// session (should not happen behind the gate) the legacy un-keyed entry
// is used. Guarded with typeof so the Node smoke test (no
// sessionStorage) keeps working.
function storageKey() {
  try {
    const user = typeof sessionStorage !== "undefined" ? sessionStorage.getItem("guard-orbit-session") : null;
    if (user) return STORAGE_KEY + ":" + user;
  } catch (err) { /* fall through to the legacy key */ }
  return STORAGE_KEY;
}

// The list of every vault this account created in this browser, newest
// first — creating a second vault must never hide the first (and its
// allowlist). Same per-account keying as storageKey().
function storageListKey() {
  try {
    const user = typeof sessionStorage !== "undefined" ? sessionStorage.getItem("guard-orbit-session") : null;
    if (user) return LIST_STORAGE_KEY + ":" + user;
  } catch (err) { /* fall through to the legacy key */ }
  return LIST_STORAGE_KEY;
}

const $ = (id) => document.getElementById(id);
const server = new StellarSdk.rpc.Server(RPC_URL);
let connectedAddress = null;
let myVault = null; // { address, owner, createdLedger, createdHash, wasmHashHex }

function short(addr) {
  return addr ? addr.slice(0, 4) + "…" + addr.slice(-4) : addr;
}

function bytesToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function cvSetStatus(text, kind) {
  const el = $("cv-status");
  if (!el) return;
  el.textContent = text;
  el.className = "pay-status" + (kind ? " " + kind : "");
}

function cvSetResult(html) {
  const el = $("cv-result");
  if (el) el.innerHTML = html;
}

function setStep(i, state, note) {
  const li = $("cv-step-" + i);
  if (!li) return;
  li.className = "cv-step " + state;
  const label = li.getAttribute("data-label") || "";
  li.textContent = (state === "done" ? "✓ " : state === "active" ? "… " : "· ") + label + (note ? " — " + note : "");
}

function resetSteps() {
  for (let i = 1; i <= 5; i++) setStep(i, "todo");
}

// Fail-closed network check, same as soroban.js: Varial Wallet must
// provably be on Stellar Testnet before any signing. An unknown
// network blocks instead of passing silently.
async function requireTestnet() {
  let net = {};
  try {
    net = await getNetwork();
  } catch (err) {
    throw new Error(
      "Could not read Varial Wallet's network (" +
        (err && err.message ? err.message : err) +
        ") — make sure Varial Wallet is unlocked and on Stellar Testnet, then retry."
    );
  }
  if (net.error) {
    throw new Error(
      "Could not read Varial Wallet's network (" +
        net.error +
        ") — make sure Varial Wallet is unlocked and on Stellar Testnet, then retry."
    );
  }
  const netName = net.network || "";
  const netPass = net.networkPassphrase || "";
  if (netPass === StellarSdk.Networks.TESTNET || /testnet/i.test(netName)) {
    return netName || "Testnet";
  }
  if (!netName && !netPass) {
    throw new Error(
      "Varial Wallet did not report a network — cannot confirm it is on Stellar Testnet. Unlock Varial Wallet, switch it to Testnet, reconnect, and retry."
    );
  }
  throw new Error(
    `Varial Wallet is on "${netName}" — switch it to Stellar Testnet to create a vault.`
  );
}

async function buildTx(sourceAddress, operations) {
  const account = await server.getAccount(sourceAddress);
  const builder = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: StellarSdk.Networks.TESTNET,
  });
  operations.forEach((op) => builder.addOperation(op));
  return builder.setTimeout(300).build();
}

async function simulateOrThrow(tx, what) {
  const sim = await server.simulateTransaction(tx);
  if (sim.error) {
    throw new Error(what + " simulation failed — nothing was signed or submitted: " + sim.error);
  }
  return sim;
}

async function signAndSubmit(tx, address, what) {
  // Varial Wallet's popup can sit unanswered forever; time out so the user
  // gets a real message instead of a frozen status (same as soroban.js).
  const signed = await Promise.race([
    signTransaction(tx.toXDR(), {
      networkPassphrase: StellarSdk.Networks.TESTNET,
      address,
    }),
    new Promise((_, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(
              "Varial Wallet did not answer within 120s — check the Varial Wallet popup (it may be behind this tab), make sure Varial Wallet is on Stellar Testnet, then retry."
            )
          ),
        120000
      )
    ),
  ]);
  if (signed.error || !signed.signedTxXdr) {
    throw new Error("Varial Wallet did not sign " + what + ": " + (signed.error || "no signed transaction returned"));
  }
  const built = StellarSdk.TransactionBuilder.fromXDR(signed.signedTxXdr, StellarSdk.Networks.TESTNET);
  const sent = await server.sendTransaction(built);
  if (sent.error) {
    throw new Error(what + " submission failed: " + JSON.stringify(sent.error));
  }
  return sent.hash;
}

async function waitForTx(hash, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await server.getTransaction(hash);
    if (res.status === StellarSdk.rpc.Api.GetTransactionStatus.SUCCESS) return res;
    if (res.status === StellarSdk.rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error("transaction failed on-chain: " + JSON.stringify(res.resultXdr || res));
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("transaction submitted but not confirmed within 60s (hash: " + hash + ")");
}

// SAC balance ledger key for a vault contract: the contract-data entry
// ("Balance", <vault>) under the USDC token contract. Same construction
// as the stored Vault #2/#7 keys in app.js — verified in Node, where
// this derivation reproduces Vault #2's stored key exactly.
function sacBalanceKeyB64(contractAddress) {
  const key = StellarSdk.xdr.LedgerKey.contractData(
    new StellarSdk.xdr.LedgerKeyContractData({
      contract: new StellarSdk.Address(USDC).toScAddress(),
      key: StellarSdk.xdr.ScVal.scvVec([
        StellarSdk.xdr.ScVal.scvSymbol("Balance"),
        new StellarSdk.Address(contractAddress).toScVal(),
      ]),
      durability: StellarSdk.xdr.ContractDataDurability.persistent,
    })
  );
  return key.toXDR("base64");
}

// The Address ScVal (base64) for a contract — app.js uses it to match
// Horizon invoke operations to this vault when building the live
// activity feed.
function contractScValB64(contractAddress) {
  return new StellarSdk.Address(contractAddress).toScVal().toXDR("base64");
}

function loadStoredVaults() {
  // The list first; the old single entry counts as a one-vault list
  // for vaults saved before the list existed.
  const keys = [storageListKey(), LIST_STORAGE_KEY];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) continue;
      const out = arr.filter((v) => v && typeof v.address === "string" && v.address.startsWith("C") && typeof v.owner === "string" && v.owner.startsWith("G"));
      if (out.length) return out;
    } catch (err) {
      continue;
    }
  }
  const single = loadStoredVault();
  return single ? [single] : [];
}

function loadStoredVault() {
  // Per-account key first, legacy un-keyed entry as a read fallback
  // for vaults saved before per-account storage.
  const keys = [storageKey(), STORAGE_KEY];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const v = JSON.parse(raw);
      if (!v || typeof v.address !== "string" || !v.address.startsWith("C")) continue;
      if (typeof v.owner !== "string" || !v.owner.startsWith("G")) continue;
      return v;
    } catch (err) {
      continue;
    }
  }
  return null;
}

function saveStoredVault(v) {
  try {
    // Newest first, deduped by address; the legacy single entry keeps
    // pointing at the latest vault for older code paths.
    const list = loadStoredVaults().filter((x) => x.address !== v.address);
    list.unshift(v);
    localStorage.setItem(storageListKey(), JSON.stringify(list));
    localStorage.setItem(storageKey(), JSON.stringify(v));
  } catch (err) {
    // Storage failing must not fail the vault itself — the contract is
    // already on-chain; the user can still copy the address from the
    // result below. Say so plainly.
    cvSetResult(
      ( $("cv-result") ? $("cv-result").innerHTML + "<br>" : "" ) +
        "Note: this browser could not save the vault (" +
        (err && err.message ? err.message : err) +
        ") — copy the contract address above; it still exists on-chain."
    );
  }
}

function vaultObject(v, id, label) {
  id = id || MY_VAULT_ID;
  label = label || "My vault · yours";
  return {
    id: id,
    label: label,
    shortLabel: id === MY_VAULT_ID ? "My vault" : label,
    address: v.address,
    addressShort: short(v.address),
    owner: v.owner,
    ownerShort: short(v.owner),
    balanceKeyB64: v.balanceKeyB64 || sacBalanceKeyB64(v.address),
    contractScValB64: v.contractScValB64 || contractScValB64(v.address),
    needsSetup: false,
    version: "guarded-wallet 0.6.1",
    guardNote: "Guard: Reflector ≤ 3,600 s · RedStone ≤ 43,200 s · deviation ≤ 200 bps · band $0.95–$1.05",
    spentLabel: "0.00 / 20 USDC",
    spentPct: 0,
    dailyCapUsdc: 20,
    spentNote: "Your vault — created from this page. It holds 0 USDC until you fund it (see “Get testnet funds” below), so pays block on balance until then.",
    lastVerified: "Your vault — created from this page; balance is live above.",
    activity: [
      { kind: "in", label: "Vault initialized", sub: "Ledger " + (v.createdLedger || "—"), amount: "—", hash: v.createdHash || "" },
      { kind: "in", label: "Vault created", sub: "Ledger " + (v.createdLedger || "—"), amount: "—", hash: v.createdHash || "" },
    ].filter((e) => e.hash),
  };
}

// Rebuild the picker entries for every vault this account created in
// this browser, straight from storage — the newest is "myvault", older
// ones are "myvault-1", "myvault-2", ... — so creating a second vault
// never hides the first (and its allowlist). Safe to call on load and
// after a create: stale entries and chips are dropped first, then the
// whole list is re-added from storage.
function syncMyVaultEntries() {
  const list = loadStoredVaults();
  const vaults = window.GUARDED_VAULTS || [];
  for (let i = vaults.length - 1; i >= 0; i--) {
    if (vaults[i].id === MY_VAULT_ID || vaults[i].id.indexOf(MY_VAULT_ID + "-") === 0) vaults.splice(i, 1);
  }
  window.GUARDED_VAULTS = vaults;
  const group = $("cv-picker-group");
  if (group && typeof group.querySelectorAll === "function") {
    const stale = group.querySelectorAll("[data-vault-pick]");
    for (const btn of stale) {
      const id = btn.getAttribute ? btn.getAttribute("data-vault-pick") : null;
      if ((id === MY_VAULT_ID || (id && id.indexOf(MY_VAULT_ID + "-") === 0)) && typeof group.removeChild === "function") group.removeChild(btn);
    }
  }
  list.forEach(function (v, idx) {
    const id = idx === 0 ? MY_VAULT_ID : MY_VAULT_ID + "-" + idx;
    const label = idx === 0 ? "My vault · yours" : "My vault · " + short(v.address);
    vaults.push(vaultObject(v, id, label));
    if (group && typeof group.appendChild === "function") {
      const btn = document.createElement("button");
      btn.className = "vault-pick-btn";
      btn.id = "pick-" + id;
      btn.type = "button";
      btn.setAttribute("data-vault-pick", id);
      btn.textContent = idx === 0 ? "My vault" : label;
      btn.addEventListener("click", function () {
        if (window.guardedSelectVault) window.guardedSelectVault(id);
      });
      group.appendChild(btn);
    }
  });
  myVault = list[0] || null;
  const note = $("cv-mine");
  if (note && list.length) {
    const v = list[0];
    note.innerHTML =
      "Your vault: <a href=\"" + EXPLORER_CONTRACT + v.address + "\" target=\"_blank\" rel=\"noopener\">" +
      v.address.slice(0, 8) + "…" + v.address.slice(-4) + " ↗</a> · owner " + short(v.owner) +
      ". It is saved in this browser — pick “My vault” above to pay from it." +
      (list.length > 1 ? "<br>You have " + list.length + " vaults in this browser — pick any of them above; each keeps its own allowlist." : "");
  }
}

function showFriendbot(address) {
  const link = $("cv-friendbot");
  if (!link) return;
  link.href = "https://friendbot.stellar.org/?addr=" + address;
  link.hidden = false;
  const label = $("cv-friendbot-label");
  if (label) label.hidden = false;
}

// Read the visitor's XLM balance live from Horizon. Returns the balance
// (number) or null when the account does not exist yet / cannot be read
// — a missing account is shown as unfunded, never as a number.
async function readXlmBalance(address) {
  const res = await fetch(HORIZON_URL + "/accounts/" + address);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("Horizon returned HTTP " + res.status);
  const data = await res.json();
  const native = (data.balances || []).find((b) => b.asset_type === "native");
  return native ? parseFloat(native.balance) : 0;
}

async function refreshFunds() {
  const createBtn = $("cv-create-btn");
  const balEl = $("cv-balance");
  if (!connectedAddress) return;
  if (balEl) balEl.textContent = "Checking your testnet XLM balance…";
  try {
    const bal = await readXlmBalance(connectedAddress);
    if (bal === null) {
      if (balEl) balEl.textContent = "Your Varial Wallet account has no testnet XLM yet (it may not exist on testnet).";
      showFriendbot(connectedAddress);
      cvSetStatus("Fund your account first — the friendbot link above is prefilled with your address. Creating a vault needs about 1 XLM for fees.", "error");
      if (createBtn) createBtn.disabled = true;
      return;
    }
    if (balEl) balEl.textContent = "Your testnet XLM: " + bal.toFixed(2) + " XLM.";
    if (bal < MIN_XLM) {
      showFriendbot(connectedAddress);
      cvSetStatus("You have " + bal.toFixed(2) + " XLM — creating a vault needs about 1 XLM for fees. Top up with the friendbot link above, then refresh this page.", "error");
      if (createBtn) createBtn.disabled = true;
      return;
    }
    cvSetStatus("Ready — you have enough testnet XLM for the deploy. Creating your vault takes 4 signatures (upload, create, init, guard).", "ok");
    if (createBtn) createBtn.disabled = false;
  } catch (err) {
    if (balEl) balEl.textContent = "Could not read your testnet XLM balance.";
    cvSetStatus("Could not read your testnet XLM balance: " + (err && err.message ? err.message : err) + " — check your connection and retry.", "error");
    if (createBtn) createBtn.disabled = true;
  }
}

async function connect() {
  const connectBtn = $("cv-connect-btn");
  const createBtn = $("cv-create-btn");
  cvSetResult("");
  try {
    const conn = await isConnected();
    if (conn.error || !conn.isConnected) {
      cvSetStatus("Varial Wallet is not installed in this browser — install it to create a vault.", "error");
      return;
    }
    cvSetStatus("Requesting access in Varial Wallet…");
    const access = await requestAccess();
    if (access.error || !access.address) {
      cvSetStatus("Varial Wallet access was not granted: " + (access.error || "no address returned"), "error");
      return;
    }
    await finishConnect(access.address);
  } catch (err) {
    cvSetStatus("Could not talk to Varial Wallet: " + (err && err.message ? err.message : err), "error");
  }
}

async function finishConnect(address) {
  const connectBtn = $("cv-connect-btn");
  let netLabel;
  try {
    netLabel = await requireTestnet();
  } catch (err) {
    cvSetStatus(err.message, "error");
    return;
  }
  connectedAddress = address;
  connectBtn.textContent = "Connected: " + short(address);
  connectBtn.disabled = true;
  // Warn only when NO remembered vault belongs to this address — any
  // of the account's vaults counts, not just the newest.
  const ownsRememberedVault = loadStoredVaults().some((v) => v.owner === address);
  if (myVault && !ownsRememberedVault) {
    cvSetStatus(
      `Connected as ${short(address)} on Stellar Testnet (Varial Wallet: ${netLabel}). This browser already remembers a vault owned by ${short(myVault.owner)} — switch Varial Wallet to that account to use it, or create a new one (it will be added alongside the remembered vault, not replace it).`,
      "error"
    );
  } else {
    cvSetStatus(`Connected as ${short(address)} on Stellar Testnet (Varial Wallet: ${netLabel}). Checking your testnet XLM…`, "ok");
  }
  await refreshFunds();
}

// Silent reconnect on page load: if Varial Wallet already granted this site
// access, getAddress() returns the address WITHOUT a popup.
async function trySilentReconnect() {
  try {
    const conn = await isConnected();
    if (conn.error || !conn.isConnected) return;
    const addr = await getAddress();
    if (addr.error || !addr.address) return;
    await finishConnect(addr.address);
  } catch (err) {
    // Silent by design — the user taps Connect manually.
  }
}

async function fetchWasmBytes() {
  const res = await fetch(WASM_URL);
  if (!res.ok) throw new Error("Could not download the vault code (HTTP " + res.status + ") — check your connection and retry.");
  const buf = await res.arrayBuffer();
  if (!buf || buf.byteLength < 1000) throw new Error("Downloaded vault code looks incomplete (" + (buf ? buf.byteLength : 0) + " bytes) — nothing was built or submitted.");
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hex !== WASM_SHA256) {
    throw new Error("Downloaded vault code does not match the expected build (SHA-256 mismatch) — nothing was built or submitted.");
  }
  return new Uint8Array(buf);
}

async function createVault() {
  const createBtn = $("cv-create-btn");
  if (!connectedAddress) {
    cvSetStatus("Connect Varial Wallet first.", "error");
    return;
  }
  createBtn.disabled = true;
  cvSetResult("");
  resetSteps();
  const address = connectedAddress;
  try {
    try {
      await requireTestnet();
    } catch (err) {
      cvSetStatus(err.message, "error");
      createBtn.disabled = false;
      return;
    }
    const expiry = Math.floor(Date.now() / 1000) + 365 * 86400;
    const hashes = [];
    let vaultAddress = null;

    // Step 1 — upload the wasm.
    setStep(1, "active", "fetching the vault code…");
    const wasm = await fetchWasmBytes();
    const wasmHash = StellarSdk.hash(wasm);
    setStep(1, "active", "simulating…");
    const upTx = await buildTx(address, [StellarSdk.Operation.uploadContractWasm({ wasm })]);
    const upSim = await simulateOrThrow(upTx, "Step 1 (upload wasm)");
    const upReady = StellarSdk.rpc.assembleTransaction(upTx, upSim).build();
    setStep(1, "active", "approve in Varial Wallet…");
    const upHash = await signAndSubmit(upReady, address, "Step 1 (upload wasm)");
    const upConfirmed = await waitForTx(upHash);
    hashes.push({ label: "upload wasm", hash: upHash, ledger: upConfirmed.ledger });
    setStep(1, "done", "ledger " + upConfirmed.ledger);

    // Step 2 — create the contract. The new address comes from the
    // simulation's return value — the RPC reports it; it is never
    // derived locally or guessed. A missing/invalid return fails closed.
    setStep(2, "active", "simulating…");
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const createTx = await buildTx(address, [
      StellarSdk.Operation.createCustomContract({
        address: new StellarSdk.Address(address),
        wasmHash,
        salt,
      }),
    ]);
    const createSim = await simulateOrThrow(createTx, "Step 2 (create vault)");
    if (!createSim.result || !createSim.result.retval) {
      throw new Error("Step 2 (create vault) simulation returned no contract address — nothing was signed or submitted.");
    }
    vaultAddress = StellarSdk.scValToNative(createSim.result.retval);
    if (typeof vaultAddress !== "string" || vaultAddress.length !== 56 || !vaultAddress.startsWith("C")) {
      throw new Error("Step 2 (create vault) simulation returned an invalid contract address (" + vaultAddress + ") — nothing was signed or submitted.");
    }
    const createReady = StellarSdk.rpc.assembleTransaction(createTx, createSim).build();
    setStep(2, "active", "approve in Varial Wallet…");
    const createHash = await signAndSubmit(createReady, address, "Step 2 (create vault)");
    const createConfirmed = await waitForTx(createHash);
    hashes.push({ label: "create vault", hash: createHash, ledger: createConfirmed.ledger });
    setStep(2, "done", vaultAddress.slice(0, 8) + "…" + vaultAddress.slice(-4) + " · ledger " + createConfirmed.ledger);

    // Steps 3–4 — the existing setup flow, same arguments as the
    // Vault #2 setup: init (owner, USDC, caps 5 / 20, 1-year expiry),
    // set_guard (Reflector + RedStone; the contract installs its
    // defaults: 3600 / 43200 s, 200 bps, band $0.95–$1.05).
    // NO add_recipient step: a new vault's allowlist starts empty and
    // the owner adds their own recipients (Will, 21 Dec 2026).
    const setupSteps = [
      {
        label: "init (owner, caps 5 / 20 USDC, 1-year expiry)",
        fn: "init",
        args: [
          new StellarSdk.Address(address).toScVal(),
          new StellarSdk.Address(USDC).toScVal(),
          StellarSdk.nativeToScVal(PER_TX_CAP, { type: "i128" }),
          StellarSdk.nativeToScVal(DAILY_CAP, { type: "i128" }),
          StellarSdk.nativeToScVal(expiry, { type: "u64" }),
        ],
      },
      {
        label: "set_guard (Reflector + RedStone, 3600 / 43200 s, 200 bps)",
        fn: "set_guard",
        args: [
          new StellarSdk.Address(REFLECTOR_EXT).toScVal(),
          new StellarSdk.Address(REDSTONE_ADAPTER).toScVal(),
        ],
      },
    ];
    for (let i = 0; i < setupSteps.length; i++) {
      const step = setupSteps[i];
      const n = i + 3;
      setStep(n, "active", "simulating…");
      const tx = await buildTx(address, [
        StellarSdk.Operation.invokeContractFunction({
          contract: vaultAddress,
          function: step.fn,
          args: step.args,
        }),
      ]);
      const sim = await simulateOrThrow(tx, `Step ${n} (${step.fn})`);
      const readyTx = StellarSdk.rpc.assembleTransaction(tx, sim).build();
      setStep(n, "active", "approve in Varial Wallet…");
      const hash = await signAndSubmit(readyTx, address, `Step ${n} (${step.fn})`);
      const confirmed = await waitForTx(hash);
      hashes.push({ label: step.fn, hash, ledger: confirmed.ledger });
      setStep(n, "done", "ledger " + confirmed.ledger);
    }

    const stored = {
      address: vaultAddress,
      owner: address,
      createdLedger: createConfirmed.ledger,
      createdHash: createHash,
      wasmHashHex: bytesToHex(wasmHash),
      // Stored so app.js can render this vault without the SDK.
      balanceKeyB64: sacBalanceKeyB64(vaultAddress),
      contractScValB64: contractScValB64(vaultAddress),
    };
    saveStoredVault(stored);
    syncMyVaultEntries();
    cvSetStatus(
      "Your vault is live — guard configured. The allowlist starts empty: add your own recipients in the Allowlist section above, each with a note. The vault holds 0 USDC until you fund it (see “Get testnet funds” below), so pays block on balance until then.",
      "ok"
    );
    cvSetResult(
      `Vault: <a href="${EXPLORER_CONTRACT}${vaultAddress}" target="_blank" rel="noopener">${vaultAddress} ↗</a><br>` +
        hashes
          .map(
            (h) =>
              `${h.label}: <a href="${EXPLORER}${h.hash}" target="_blank" rel="noopener">${h.hash.slice(0, 12)}…${h.hash.slice(-6)} ↗</a> · ledger ${h.ledger}`
          )
          .join("<br>")
    );
    if (window.guardedSelectVault) window.guardedSelectVault(MY_VAULT_ID);
    if (window.guardedRefresh) window.guardedRefresh();
  } catch (err) {
    cvSetStatus("Could not create your vault: " + (err && err.message ? err.message : err), "error");
    createBtn.disabled = false;
  }
}

function init() {
  const connectBtn = $("cv-connect-btn");
  const createBtn = $("cv-create-btn");
  if (!connectBtn || !createBtn) return;
  syncMyVaultEntries();
  connectBtn.addEventListener("click", connect);
  createBtn.addEventListener("click", createVault);
  resetSteps();
  window.__guardedCreateVaultReady = true;
  trySilentReconnect();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
