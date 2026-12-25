// Offline harness for website/app.js: per-account vault selection +
// live allowlist rendering (Will 21 Dec 2026: a new vault starts with
// an EMPTY allowlist; the section reads the chain, never a hard-coded
// merchant). No network: guardedReadAllowlist is stubbed per case.
// Run from the repo root: node scripts/test-app-allowlist.cjs
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const ROOT = path.join(__dirname, "..");

const MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX";
const OTHER = "G" + "B".repeat(55);
const MY_ADDR = "C" + "A".repeat(55);
const MY_OWNER = "G" + "B".repeat(55);

function makeEl(id, tag) {
  const el = {
    id, tagName: (tag || id || "div").toUpperCase(), textContent: "", _html: "",
    className: "", hidden: false, disabled: false, value: "", style: {},
    children: [], options: [], selectedIndex: -1, _handlers: {},
    appendChild(c) { this.children.push(c); if (this.tagName === "SELECT") this.options.push(c); return c; },
    addEventListener(ev, fn) { (this._handlers[ev] = this._handlers[ev] || []).push(fn); },
    setAttribute() {}, getAttribute: () => null,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  };
  Object.defineProperty(el, "innerHTML", {
    get() { return el._html; },
    set(v) { el._html = v; el.children = []; el.options = []; el.value = ""; el._selIdx = -1; },
  });
  Object.defineProperty(el, "selectedIndex", {
    get() { return el._selIdx; },
    set(i) { el._selIdx = i; if (el.options[i]) el.value = el.options[i].value; },
  });
  el._selIdx = -1;
  return el;
}
const elements = {};
const phoneEl = makeEl("phone");
function el(id) {
  if (!elements[id]) elements[id] = makeEl(id, id === "pay-recipient" ? "select" : undefined);
  return elements[id];
}
function store() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }
const localStorage = store();
const sessionStorage = store();
let allowlistStub = async () => [];
const sandbox = {
  console,
  // atob is a browser global the page relies on (scValBytes); the vm
  // context does not provide it, so stub it with a Buffer decode.
  atob: (s) => Buffer.from(s, "base64").toString("binary"),
  CustomEvent: globalThis.CustomEvent,
  Event: globalThis.Event,
  localStorage, sessionStorage,
  document: {
    readyState: "complete",
    getElementById: (id) => el(id),
    querySelector: (s) => (s === ".phone" ? phoneEl : null),
    querySelectorAll: () => [],
    addEventListener: () => {},
    createElement: (tag) => makeEl(tag),
    body: makeEl("body"),
  },
  fetch: async () => ({ ok: true, json: async () => ({ _embedded: { records: [] } }) }),
  setTimeout, clearTimeout,
  AbortController: globalThis.AbortController,
  AbortSignal: globalThis.AbortSignal,
};
sandbox.window = sandbox;
sandbox.window.guardedReadAllowlist = (addr) => allowlistStub(addr);
sandbox.window.dispatchEvent = () => {};
sandbox.window.addEventListener = () => {};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, "website", "app.js"), "utf8"), sandbox);

const tick = () => new Promise((r) => setTimeout(r, 0));
function texts(node) {
  let out = [];
  if (node.textContent) out.push(node.textContent);
  if (node._html) out.push(node._html);
  for (const c of node.children || []) out = out.concat(texts(c));
  return out.join(" ");
}
let failures = 0;
function check(name, ok, extra) {
  console.log((ok ? "PASS" : "FAIL") + "  " + name + (extra ? " — " + extra : ""));
  if (!ok) failures++;
}

(async () => {
  // CASE A: test3, no vault -> empty state.
  sessionStorage.setItem("guard-orbit-session", "test3");
  sandbox.window.guardedApplyAccount();
  await tick();
  check("test3 no vault: label 'No vault yet'", el("vault-label").textContent === "No vault yet · USDC", el("vault-label").textContent);
  check("test3 no vault: balance 0.00", el("vault-balance").textContent === "0.00 USDC", el("vault-balance").textContent);
  check("test3 no vault: selected null", sandbox.window.guardedSelectedVaultId === null);

  // CASE F: test3 + two vaults in the list (newest first) -> both kept.
  // Will 21 Dec 2026: creating a second vault hid the first (and its
  // allowlist) because only the newest was remembered. Newest is MY_ADDR
  // here so the later cases (which seed the single key for MY_ADDR) keep
  // working after this case removes the list key.
  const MY_ADDR2 = "C" + "D".repeat(55);
  localStorage.setItem("guard-orbit-my-vaults:test3", JSON.stringify([
    { address: MY_ADDR, owner: MY_OWNER, createdLedger: 6367138, createdHash: "00", wasmHashHex: "00", balanceKeyB64: "", contractScValB64: "" },
    { address: MY_ADDR2, owner: MY_OWNER, createdLedger: 6367200, createdHash: "00", wasmHashHex: "00", balanceKeyB64: "", contractScValB64: "" },
  ]));
  allowlistStub = async (addr) => (addr === MY_ADDR2 ? [OTHER] : []);
  sessionStorage.setItem("guard-orbit-session", "test3");
  sandbox.window.guardedApplyAccount();
  await tick(); await tick();
  const vaultsF = sandbox.window.GUARDED_VAULTS;
  check("test3+2 vaults: newest is myvault", vaultsF.some((v) => v.id === "myvault" && v.address === MY_ADDR));
  check("test3+2 vaults: older kept as myvault-1", vaultsF.some((v) => v.id === "myvault-1" && v.address === MY_ADDR2));
  check("test3+2 vaults: newest selected", sandbox.window.guardedSelectedVaultId === "myvault");
  sandbox.window.guardedSelectVault("myvault-1");
  await tick(); await tick();
  check("test3+2 vaults: can switch to the older vault", sandbox.window.guardedSelectedVaultId === "myvault-1");
  check("test3+2 vaults: older vault shows its own allowlist + owner note", el("owner-note").innerHTML.includes("My vault · CDDD…DDDD") && texts(el("allowlist-list")).includes("GBBB"), el("owner-note").innerHTML.slice(0, 100));
  sandbox.window.guardedSelectVault("vault2");
  check("test3+2 vaults: still cannot switch onto a demo vault", sandbox.window.guardedSelectedVaultId === "myvault-1");
  localStorage.removeItem("guard-orbit-my-vaults:test3");

  // CASE B: demo account test starts EMPTY like any new user (Will,
  // 21 Dec 2026 22:28 WIB) — no Vault #2, no demo chips, no switching
  // onto a demo vault.
  allowlistStub = async () => [MERCHANT];
  sessionStorage.setItem("guard-orbit-session", "test");
  sandbox.window.guardedApplyAccount();
  await tick(); await tick();
  check("test: no vault selected (empty state)", sandbox.window.guardedSelectedVaultId === null);
  check("test: demo chips hidden", el("pick-vault2").hidden === true && el("pick-vault7").hidden === true && el("pick-vault8").hidden === true && el("pick-vault9").hidden === true);
  check("test: owner note says no vault selected", texts(el("owner-note")).includes("No vault selected yet"), texts(el("owner-note")).slice(0, 120));
  sandbox.window.guardedSelectVault("vault2");
  check("test: cannot switch onto a demo vault", sandbox.window.guardedSelectedVaultId === null);

  // CASE C: test3 + own vault, allowlist [merchant, other w/ note].
  localStorage.setItem("guard-orbit-my-vault:test3", JSON.stringify({
    address: MY_ADDR, owner: MY_OWNER, createdLedger: 6367138, createdHash: "00",
    wasmHashHex: "00", balanceKeyB64: "", contractScValB64: "",
  }));
  localStorage.setItem("guard-orbit-recipient-note:" + MY_ADDR + ":" + OTHER, "Subscription");
  allowlistStub = async () => [MERCHANT, OTHER];
  sessionStorage.setItem("guard-orbit-session", "test3");
  sandbox.window.guardedApplyAccount();
  await tick(); await tick();
  check("test3+myvault: My vault selected", sandbox.window.guardedSelectedVaultId === "myvault");
  const t = texts(el("allowlist-list"));
  check("test3+myvault: allowlist shows Merchant + Subscription note", t.includes("Merchant") && t.includes("Subscription"), t.slice(0, 120));
  check("test3+myvault: each row has a Remove button", t.includes("Remove"), t.slice(0, 120));
  check("test3+myvault: pay select has 2 options", el("pay-recipient").options.length === 2, String(el("pay-recipient").options.length));
  check("test3+myvault: pay select prefers merchant", el("pay-recipient").value === MERCHANT);
  check("test3+myvault: label for other is the note", sandbox.window.guardedPayRecipientLabel() === "Merchant");

  // CASE E: picker + owner note for a non-demo account.
  check("test3+myvault: demo chips hidden", el("pick-vault2").hidden === true && el("pick-vault7").hidden === true && el("pick-vault8").hidden === true && el("pick-vault9").hidden === true);
  sandbox.window.guardedSelectVault("vault2");
  check("test3+myvault: cannot switch onto a demo vault", sandbox.window.guardedSelectedVaultId === "myvault");
  check("test3+myvault: owner note names My vault", el("owner-note").innerHTML.includes("My vault · yours") && el("owner-note").innerHTML.includes("GBBB…BBBB"), el("owner-note").innerHTML.slice(0, 120));
  // Demo account is a new user too: no showcase vaults, no demo chips.
  sessionStorage.setItem("guard-orbit-session", "test");
  sandbox.window.guardedApplyAccount();
  await tick(); await tick();
  check("test: demo chips hidden", el("pick-vault2").hidden === true && el("pick-vault7").hidden === true);
  check("test: owner note says no vault selected", texts(el("owner-note")).includes("No vault selected yet"), texts(el("owner-note")).slice(0, 120));

  // CASE D: empty allowlist -> empty message, no pay recipient.
  // (Runs as test3, which has a stored vault from CASE C — the demo
  // account has no vault, so there is no allowlist to read there.)
  sessionStorage.setItem("guard-orbit-session", "test3");
  allowlistStub = async () => [];
  sandbox.window.guardedApplyAccount();
  await tick(); await tick();
  check("empty allowlist: empty message shown", texts(el("allowlist-list")).includes("No recipients yet"));
  check("empty allowlist: pay select empty", el("pay-recipient").options.length === 0);
  check("empty allowlist: guardedPayRecipient() null", sandbox.window.guardedPayRecipient() === null);

  // CASE G: live Activity feed renders a SAC transfer into the vault as
  // "Vault funded" (the Deposit button's path, 21 Dec 2026). ScVals
  // precomputed with the Stellar SDK: USDC SAC, "transfer" symbol,
  // from GBMB…OTUD, to CDBU…I6VX, 200,000,000 stroops = 20 USDC.
  const sacVault = { id: "myvault", label: "My vault · yours", address: "CDBUR463CDMK36JM3G5SQZZSL7AWLI4ZT4LUIIQK4KI26OOS4WXII6VX", owner: MY_OWNER, contractScValB64: "AAAAEgAAAAHDSPPbENit+SzZuyhnMl/BZaOZnxdEIgrika850uWuhA==", dailyCapUsdc: 20, activity: [] };
  const sacOp = {
    type: "invoke_host_function", transaction_successful: true, transaction_hash: "sacdeposithash", created_at: "2026-12-21T14:40:00Z",
    parameters: [
      { value: "AAAAEgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQ==" },
      { value: "AAAADwAAAAh0cmFuc2Zlcg==" },
      { value: "AAAAEgAAAAAAAAAAWBZd7casr7nRTtTFOpLetoOvwc5uFCljHjWFmoEnBHc=" },
      { value: "AAAAEgAAAAHDSPPbENit+SzZuyhnMl/BZaOZnxdEIgrika850uWuhA==" },
      { value: "AAAACgAAAAAAAAAAAAAAAAvrwgA=" },
    ],
  };
  const sacEntries = sandbox.window.guardedLiveActivityEntries(sacVault, [sacOp]);
  check("SAC transfer into the vault renders as Vault funded +20.00 USDC", sacEntries.length === 1 && sacEntries[0].label === "Vault funded" && sacEntries[0].amount === "+20.00 USDC", JSON.stringify(sacEntries));
  const sacOther = Object.assign({}, sacOp, { parameters: sacOp.parameters.slice(0, 3).concat([{ value: "AAAAEgAAAAAAAAAA6HBUhD1k5EarHvNR/jGMvJaN7ejjGh3F3EFsvYdi2cs=" }, sacOp.parameters[4]]) });
  check("SAC transfer to another address renders nothing", sandbox.window.guardedLiveActivityEntries(sacVault, [sacOther]).length === 0);

  // CASE H: legacy un-keyed vault keys are NEVER read (website fix #2,
  // 25 Dec 2026). A fresh account whose browser holds only the
  // pre-per-user entries starts empty — the old vault is not theirs.
  localStorage.removeItem("guard-orbit-my-vault:test3");
  localStorage.removeItem("guard-orbit-my-vaults:test3");
  localStorage.setItem("guard-orbit-my-vault", JSON.stringify({
    address: MY_ADDR, owner: MY_OWNER, createdLedger: 6367138, createdHash: "00",
    wasmHashHex: "00", balanceKeyB64: "", contractScValB64: "",
  }));
  localStorage.setItem("guard-orbit-my-vaults", JSON.stringify([
    { address: MY_ADDR, owner: MY_OWNER, createdLedger: 6367138, createdHash: "00", wasmHashHex: "00", balanceKeyB64: "", contractScValB64: "" },
  ]));
  sessionStorage.setItem("guard-orbit-session", "test9");
  sandbox.window.guardedApplyAccount();
  await tick(); await tick();
  check("legacy keys ignored: fresh account starts empty", sandbox.window.guardedSelectedVaultId === null && el("vault-label").textContent === "No vault yet · USDC", el("vault-label").textContent);
  localStorage.removeItem("guard-orbit-my-vault");
  localStorage.removeItem("guard-orbit-my-vaults");

  if (failures > 0) { console.log(failures + " check(s) FAILED"); process.exit(1); }
  console.log("all app allowlist checks passed");
})();
