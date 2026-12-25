#!/usr/bin/env node
/* Smoke test for the "Try the guard" widget (website/soroban.js).
 *
 * Loads the BUILT bundle (website/soroban.bundle.js) in Node with DOM
 * stubs and runs the scenarios against the LIVE testnet — simulation
 * only, nothing signed or submitted. A judge with no Varial Wallet gets
 * exactly this path, so this test exercises the real one.
 *
 * Run from the repo root:  node scripts/test-try-guard.mjs
 * Requires: the bundle rebuilt (sh website/build-bundle.sh) and network
 * access to soroban-testnet.stellar.org.
 *
 * What it asserts:
 *  - the bundle loads and sets __guardedPayReady
 *  - Vault #9: Pay $1 -> Would pass; Pay $25 -> blocked #6 (per-tx cap);
 *    Agent pay $1 -> Would pass (agent spent 2.00/5, guard fresh)
 *  - Vault #2: the agent button hides; Pay $1 -> blocked #7 while spent
 *    is 19.01/20 (asserted conditionally on the LIVE spent the widget
 *    itself reads — if the day has rolled over and headroom is back, a
 *    pass is the correct expectation instead)
 *  - every verdict shows the live guard data (both feed prices) and the
 *    "Simulation only" footer
 *  - the try-guard code path never calls Varial Wallet: static check on the
 *    source section (no signTransaction / sendTransaction / requestAccess
 *    / isConnected / getAddress) — and behaviourally, every run above
 *    succeeds in Node, where no Varial Wallet extension exists at all
 *  - the band note in index.html links the real Vault #8 proof txs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
function check(name, ok, extra) {
  console.log((ok ? "PASS" : "FAIL") + "  " + name + (extra ? " — " + extra : ""));
  if (!ok) failures++;
}

// --- DOM stubs (installed BEFORE importing the bundle) ---
function makeEl(id) {
  const handlers = {};
  return {
    id,
    textContent: "",
    innerHTML: "",
    className: "",
    hidden: false,
    disabled: false,
    style: {},
    _handlers: handlers,
    addEventListener: (ev, fn) => {
      (handlers[ev] = handlers[ev] || []).push(fn);
    },
    setAttribute: () => {},
    getAttribute: (name) => null,
    classList: { add: () => {}, remove: () => {}, toggle: () => {} },
  };
}
const elements = {};
function el(id) {
  return (elements[id] = elements[id] || makeEl(id));
}
const TRY_BUTTONS = ["pay1", "pay5", "pay25", "agent1"].map((scenario) => {
  const b = makeEl("try-" + scenario);
  b.getAttribute = (name) => (name === "data-try-scenario" ? scenario : null);
  return b;
});
const windowHandlers = {};
globalThis.window = globalThis;
// varial-sdk reads window.location.origin at import time (its silent
// reconnect path); a real browser always has it — stub it so the Node
// run stays clean instead of printing its caught TypeError to stderr.
globalThis.location = { origin: "http://localhost" };
globalThis.addEventListener = (ev, fn) => {
  (windowHandlers[ev] = windowHandlers[ev] || []).push(fn);
};
globalThis.dispatchEvent = (ev) => {
  for (const fn of windowHandlers[ev.type || ev] || []) fn(ev);
};
globalThis.document = {
  readyState: "complete",
  getElementById: (id) => el(id),
  querySelectorAll: (sel) =>
    sel === "[data-try-scenario]" ? TRY_BUTTONS : [],
  addEventListener: () => {},
};
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
// Vaults the widget reads from window.GUARDED_VAULTS (same data as
// website/app.js; the bundle's selectedVault() reads this directly).
globalThis.GUARDED_VAULTS = [
  {
    id: "vault2",
    label: "Vault #2 · Will's vault",
    address: "CBPNHMCBKJ7B4MZER7ZPASNWVCFJZNFFH3MNEME2VXN4XQKIY6YCNC2Z",
    owner: "GCN4SXRJCY5BXW43TVT3I7RR5X4JJ34VO6UBTW5NJAXLK4FTOY2I6SLZ",
    ownerShort: "GCN4…SLZ",
  },
  {
    id: "vault9",
    label: "Vault #9 · agent-keys demo vault",
    address: "CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K",
    owner: "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3",
    ownerShort: "GAFT…SJ3",
    agent: {
      address: "GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH",
      addressShort: "GDEK…YZXH",
      perTxCapUsdc: 1,
      dailyCapUsdc: 5,
    },
  },
];
globalThis.guardedSelectedVaultId = "vault9";

function clickTry(scenario) {
  const btn = TRY_BUTTONS.find((b) => b.getAttribute("data-try-scenario") === scenario);
  const handlers = btn._handlers.click || [];
  if (handlers.length !== 1) throw new Error("expected 1 click handler for " + scenario);
  return handlers[0]();
}
function tryStatus() {
  return el("try-status").textContent;
}
function tryResult() {
  return el("try-result").innerHTML;
}
function tryState() {
  return el("try-state").textContent;
}

await import(new URL("../website/soroban.bundle.js", import.meta.url));
check("bundle loads, __guardedPayReady set", globalThis.__guardedPayReady === true);

// Vault #9 (default in this test): agent button visible, pay scenarios.
check("agent button visible on Vault #9", el("try-agent-btn").hidden === false);

await clickTry("pay1");
check("Vault #9 Pay $1 -> Would pass", /Would pass/.test(tryStatus()), tryStatus());
check("Vault #9 Pay $1 result shows live guard data", /Reflector \$/.test(tryResult()) && /RedStone \$/.test(tryResult()));
check("Vault #9 Pay $1 result says simulation only", /Simulation only/.test(tryResult()));

await clickTry("pay25");
check("Vault #9 Pay $25 -> blocked #6", /Would be blocked/.test(tryStatus()) && /#6/.test(tryStatus()), tryStatus());
check("Vault #9 Pay $25 reason is the per-tx cap", /per-transaction cap/.test(tryStatus()));

await clickTry("agent1");
check("Vault #9 Agent pay $1 -> Would pass", /Would pass/.test(tryStatus()), tryStatus());

// Switch to Vault #2: agent button must hide; Pay $1 verdict follows the
// LIVE daily-cap headroom the widget itself reads (19.01/20 spent on
// 21 Dec 2026 -> #7; after the UTC-day rollover a pass is correct).
globalThis.guardedSelectedVaultId = "vault2";
globalThis.dispatchEvent({ type: "guarded-vault-change" });
check("agent button hidden on Vault #2", el("try-agent-btn").hidden === true);
await clickTry("pay1");
{
  const m = /spent today ([\d.]+) \/ ([\d.]+)/.exec(tryState());
  const spent = m ? parseFloat(m[1]) : null;
  const cap = m ? parseFloat(m[2]) : null;
  if (spent !== null && spent + 1 > cap) {
    check("Vault #2 Pay $1 -> blocked #7 (live spent " + spent + "/" + cap + ")", /Would be blocked/.test(tryStatus()) && /#7/.test(tryStatus()), tryStatus());
    check("Vault #2 Pay $1 reason is the daily cap", /daily cap/.test(tryStatus()));
  } else {
    check("Vault #2 Pay $1 -> Would pass (live spent " + spent + "/" + cap + ")", /Would pass/.test(tryStatus()), tryStatus());
  }
}

// Static check: the try-guard code path never touches Varial Wallet and never
// submits. Extract the try-guard section of soroban.js (banner comment to
// the Vault #2 setup comment) and assert the forbidden identifiers are
// absent while simulateTransaction is present.
{
  const src = readFileSync(join(ROOT, "website", "soroban.js"), "utf8");
  const start = src.indexOf("TRY THE GUARD");
  const end = src.indexOf("// Set up Vault #2 (owner only)");
  // Strip comments first: the section's own honest-design comment block
  // NAMES the forbidden functions ("never calls signTransaction …"), so
  // a naive substring check on the raw source would false-positive.
  const section = src
    .slice(start, end)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/.*$/gm, "$1");
  check("try-guard section found in soroban.js", start > 0 && end > start);
  for (const forbidden of ["signTransaction", "sendTransaction", "requestAccess", "isConnected", "getAddress", "assembleTransaction"]) {
    check("try-guard section never calls " + forbidden, !section.includes(forbidden));
  }
  check("try-guard section uses simulateTransaction", section.includes("simulateTransaction"));
}

// The band note links the real Vault #8 proof (no fabricated band demo).
{
  const html = readFileSync(join(ROOT, "website", "index.html"), "utf8");
  check("index.html links the Vault #8 band-tighten proof", html.includes("e5b806da9e83b2e3efc9ac55aed178f026ea1dd0b26cf6acc14e52bd96522d0c"));
  check("index.html links the Vault #8 band-restore proof", html.includes("f79bad8661c301a073591a9f9b81d12101a9eced44f99d845323c0087831619c"));
  check("index.html says the band cannot be demoed by simulation", /cannot be demoed by a simulation/.test(html));
}

console.log(failures === 0 ? "\nALL TRY-GUARD CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
