// Offline harness for website/soroban.js: add/remove recipient
// pre-checks the live allowlist BEFORE building any transaction
// (website fix #4, 25 Dec 2026). No network, no Varial Wallet, no signing:
// the ES imports are replaced with stubs, and buildTx is swapped
// in-context for a sentinel throw so a "proceed" case proves the flow
// reached the build stage. Run from the repo root:
// node scripts/test-allowlist-precheck.cjs
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const ROOT = path.join(__dirname, "..");

const MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX";
const OTHER = "G" + "B".repeat(55);
const MY_ADDR = "C" + "A".repeat(55);
const MY_OWNER = "G" + "B".repeat(55);

function makeEl(id) {
  return {
    id, tagName: "DIV", textContent: "", className: "", hidden: false,
    disabled: false, value: "", style: {}, children: [], options: [],
    _handlers: {},
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(ev, fn) { (this._handlers[ev] = this._handlers[ev] || []).push(fn); },
    setAttribute() {}, getAttribute: () => null,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  };
}
const elements = {};
function el(id) {
  if (!elements[id]) elements[id] = makeEl(id);
  return elements[id];
}
function store() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }

const calls = [];
const freighter = {
  __mode: "reject", // "reject" at load so the silent reconnect stays quiet; "owner" per proceed-case
  isConnected: async () => { calls.push("isConnected"); return false; },
  requestAccess: async () => { calls.push("requestAccess"); return { address: MY_OWNER }; },
  getAddress: async () => {
    calls.push("getAddress");
    if (freighter.__mode === "owner") return { address: MY_OWNER };
    throw new Error("no freighter");
  },
  getNetwork: async () => { calls.push("getNetwork"); return { network: "Testnet" }; },
  signTransaction: async () => { calls.push("signTransaction"); throw new Error("must never sign in this harness"); },
};
const StellarSdk = {
  StrKey: {
    isValidEd25519PublicKey: (s) => typeof s === "string" && s.length === 56 && s[0] === "G",
    isValidContract: (s) => typeof s === "string" && s.length === 56 && s[0] === "C",
  },
  Address: class { constructor(a) { this.a = a; } toScVal() { return { address: this.a }; } },
  Asset: class { constructor() {} },
  rpc: { assembleTransaction: () => { throw new Error("must never assemble in this harness"); }, Server: class {} },
  TransactionBuilder: class { constructor() {} },
  Operation: {},
  Networks: { TESTNET: "Testnet" },
  Memo: { text: () => ({}) },
  BASE_FEE: "100",
};

const listeners = {};
const sandbox = {
  console, setTimeout, clearTimeout,
  __calls: calls,
  __stubs: { StellarSdk, freighter },
  localStorage: store(), sessionStorage: store(),
  location: { href: "https://guardorbit.vercel.app/" },
  fetch: async () => { throw new Error("must never fetch in this harness"); },
  document: {
    readyState: "complete",
    getElementById: (id) => el(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    createElement: (tag) => makeEl(tag),
    body: makeEl("body"),
  },
};
sandbox.window = sandbox;
sandbox.window.addEventListener = (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); };
sandbox.window.dispatchEvent = () => {};
sandbox.window.GUARDED_VAULTS = [{ id: "myvault", address: MY_ADDR, owner: MY_OWNER }];
sandbox.window.guardedSelectedVaultId = "myvault";
vm.createContext(sandbox);

// Replace the two ES imports with the stubs (soroban.js is bundled
// with esbuild for the page; the harness runs the source directly).
const src = fs.readFileSync(path.join(ROOT, "website", "soroban.js"), "utf8");
const importBlock = /import \* as StellarSdk from "@stellar\/stellar-sdk";\s*import \{[^}]*\} from "@stellar\/varial-sdk";/;
if (!importBlock.test(src)) { console.log("FAIL  import block not found — harness out of date"); process.exit(1); }
const patched = src.replace(importBlock,
  "const StellarSdk = globalThis.__stubs.StellarSdk;\n" +
  "const { isConnected, requestAccess, getAddress, getNetwork, signTransaction } = globalThis.__stubs.freighter;");
vm.runInContext(patched, sandbox);

function fireAllowlist(recipients) {
  (listeners["guarded-allowlist-change"] || []).forEach((fn) => fn({ detail: { recipients } }));
}
let failures = 0;
function check(name, ok, extra) {
  console.log((ok ? "PASS" : "FAIL") + "  " + name + (extra ? " — " + extra : ""));
  if (!ok) failures++;
}

(async () => {
  const status = () => el("add-recipient-status").textContent;
  // 1. Add an already-listed recipient: blocked before Varial Wallet.
  fireAllowlist([MERCHANT]);
  el("add-recipient-address").value = MERCHANT;
  el("add-recipient-note").value = "Merchant";
  calls.length = 0;
  await vm.runInContext("addRecipient({ preventDefault: function () {} })", sandbox);
  check("add existing: blocked with 'already on this vault's allowlist'", status().includes("already on this vault's allowlist"), status());
  check("add existing: Varial Wallet never called", calls.length === 0, calls.join(","));

  // 2. Add a NEW recipient: passes the pre-check, reaches buildTx.
  freighter.__mode = "owner";
  vm.runInContext("buildTx = async function () { globalThis.__calls.push(\"buildTx\"); throw new Error(\"SENTINEL_BUILD\"); };", sandbox);
  fireAllowlist([OTHER]);
  el("add-recipient-address").value = MERCHANT;
  el("add-recipient-note").value = "Merchant";
  calls.length = 0;
  await vm.runInContext("addRecipient({ preventDefault: function () {} })", sandbox);
  check("add new: reaches buildTx (sentinel)", status().includes("SENTINEL_BUILD"), status());
  check("add new: getAddress called once", calls.filter((c) => c === "getAddress").length === 1, calls.join(","));

  // 3. Remove a non-member: blocked before Varial Wallet.
  freighter.__mode = "reject";
  fireAllowlist([OTHER]);
  calls.length = 0;
  await sandbox.window.guardedRemoveRecipient(MERCHANT);
  check("remove non-member: blocked with 'is not on this vault's allowlist'", status().includes("is not on this vault's allowlist"), status());
  check("remove non-member: Varial Wallet never called", calls.length === 0, calls.join(","));

  // 4. Remove a member: passes the pre-check, reaches buildTx.
  freighter.__mode = "owner";
  vm.runInContext("buildTx = async function () { globalThis.__calls.push(\"buildTx\"); throw new Error(\"SENTINEL_BUILD\"); };", sandbox);
  fireAllowlist([MERCHANT, OTHER]);
  calls.length = 0;
  await sandbox.window.guardedRemoveRecipient(OTHER);
  check("remove member: reaches buildTx (sentinel)", status().includes("SENTINEL_BUILD"), status());
  check("remove member: getAddress called once", calls.filter((c) => c === "getAddress").length === 1, calls.join(","));

  if (failures > 0) { console.log(failures + " check(s) FAILED"); process.exit(1); }
  console.log("all allowlist pre-checks passed");
})();
