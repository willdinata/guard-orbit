#!/usr/bin/env node
/* Offline harness for website/auth.js — the register / login gate.
 *
 * Loads auth.js in Node with DOM + storage stubs (no network, no
 * browser) and proves the login paths that mattered on 21 Dec 2026:
 *  - the demo account test / guardorbit logs in with EMPTY storage
 *    (it is a plain code check, not a stored account — so it works in
 *    any browser; if it ever fails live, the gate code itself is broken)
 *  - register then login with the same password works
 *  - an account that was never registered IN THIS BROWSER is rejected
 *    with the "does not exist in this browser" message, not the generic
 *    "Username atau password salah." (Will 21 Dec 2026 22:10 WIB:
 *    his test5 is correct, but it only exists in the browser where he
 *    registered it — in any other browser the password can never match)
 *  - a registered account with the wrong password gets "Wrong password"
 *  - every login, register and logout reloads the page (Minju's
 *    review Dec 2026: without the reload, the previous account's
 *    in-memory vault — same "myvault" id for every account — and its
 *    Varial Wallet connection survive a same-tab account switch, and the
 *    new account sees the old account's vault)
 *
 * Run from the repo root:  node scripts/test-auth.cjs
 */
const fs = require("fs");
const crypto = require("crypto");
const vm = require("vm");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "..", "website", "auth.js"), "utf8");

let failures = 0;
function check(name, ok, extra) {
  console.log((ok ? "PASS" : "FAIL") + "  " + name + (extra ? " — " + extra : ""));
  if (!ok) failures++;
}

function makeEl() {
  return {
    value: "", hidden: false, textContent: "", className: "",
    classList: { add() {}, remove() {}, toggle() {} },
    _handlers: {},
    addEventListener(type, fn) { this._handlers[type] = fn; },
  };
}
function makeStore() {
  const m = new Map();
  const store = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    key: (i) => Array.from(m.keys())[i] || null,
  };
  Object.defineProperty(store, "length", { get: () => m.size });
  return store;
}

const ids = ["auth-form-login", "auth-form-register", "auth-tab-login", "auth-tab-register",
  "auth-status", "auth-user", "login-username", "login-password",
  "register-username", "register-password", "logout-btn", "auth-demo-btn"];
const els = {};
ids.forEach((id) => { els[id] = makeEl(); });
const phone = makeEl();
const listeners = {};
const sandbox = {
  console,
  TextEncoder,
  localStorage: makeStore(),
  sessionStorage: makeStore(),
  document: {
    getElementById: (id) => els[id] || null,
    querySelector: (sel) => (sel === ".phone" ? phone : null),
    addEventListener: (type, fn) => { listeners[type] = fn; },
  },
  window: {},
};
sandbox.window.crypto = {
  subtle: {
    digest: (_alg, data) =>
      Promise.resolve(crypto.createHash("sha256").update(Buffer.from(data)).digest()),
  },
};
let reloads = 0;
sandbox.window.location = { reload: () => { reloads++; } };

vm.createContext(sandbox);
vm.runInContext(src, sandbox);
listeners.DOMContentLoaded();

const tick = () => new Promise((r) => setImmediate(r));
const submit = async (formId) => {
  els[formId]._handlers.submit({ preventDefault() {} });
  await tick(); await tick();
};
const session = () => sandbox.sessionStorage.getItem("guard-orbit-session");
const status = () => els["auth-status"].textContent;
const logout = () => els["logout-btn"]._handlers.click();

(async () => {
  // 1. Demo login works with completely empty storage.
  els["login-username"].value = "test";
  els["login-password"].value = "guardorbit";
  await submit("auth-form-login");
  check("demo account test / guardorbit logs in with empty storage", session() === "test", "session=" + session());

  // 2. Register test5, then log in with the same password.
  logout();
  els["register-username"].value = "test5";
  els["register-password"].value = "rahasia";
  let ra = reloads;
  await submit("auth-form-register");
  check("register test5 logs in immediately", session() === "test5", "session=" + session());
  check("register reloads the page (clean reset, same as demo)", reloads === ra + 1, "reloads=" + reloads);
  ra = reloads;
  logout();
  check("registered logout reloads the page (clean reset)", session() === null && reloads === ra + 1, "session=" + session() + " reloads=" + reloads);
  els["login-username"].value = "test5";
  els["login-password"].value = "rahasia";
  let rb = reloads;
  await submit("auth-form-login");
  check("registered test5 logs in with the same password", session() === "test5", "session=" + session());
  check("registered login reloads the page (clean reset)", reloads === rb + 1, "reloads=" + reloads);

  // 3. Unknown account in this browser: the new, specific message.
  logout();
  els["login-username"].value = "test9";
  els["login-password"].value = "apa-saja";
  await submit("auth-form-login");
  check("unknown account is rejected as 'does not exist in this browser'", session() === null && status().includes("does not exist in this browser"), "status=" + status());

  // 4. Registered account, wrong password: "Wrong password".
  els["login-username"].value = "test5";
  els["login-password"].value = "salah";
  await submit("auth-form-login");
  check("registered account with wrong password gets 'Wrong password'", session() === null && status().includes("Wrong password"), "status=" + status());

  // 5. One-tap demo button logs in with empty storage, no typing.
  logout();
  els["auth-demo-btn"]._handlers.click();
  check("one-tap demo button logs in with empty storage", session() === "test", "session=" + session());

  // 6. Demo reset (Will 21 Dec 2026 22:41 WIB): every demo logout —
  // and every fresh demo login — wipes the demo account's stored
  // vaults, so it always starts empty. Registered accounts are never
  // touched.
  const DEMO_ADDR = "C" + "A".repeat(55);
  const seedDemoVaults = () => {
    sandbox.localStorage.setItem("guard-orbit-my-vault:test", JSON.stringify({ address: DEMO_ADDR, owner: "G" + "B".repeat(55) }));
    sandbox.localStorage.setItem("guard-orbit-my-vaults:test", JSON.stringify([{ address: DEMO_ADDR, owner: "G" + "B".repeat(55) }]));
    sandbox.localStorage.setItem("guard-orbit-recipient-note:" + DEMO_ADDR + ":G" + "C".repeat(55), "Merchant");
  };
  const demoKeysGone = () =>
    sandbox.localStorage.getItem("guard-orbit-my-vault:test") === null &&
    sandbox.localStorage.getItem("guard-orbit-my-vaults:test") === null &&
    sandbox.localStorage.getItem("guard-orbit-recipient-note:" + DEMO_ADDR + ":G" + "C".repeat(55)) === null;
  seedDemoVaults();
  let r0 = reloads;
  logout(); // logged in as test here, so this is a demo logout
  check("demo logout wipes the demo vaults + notes and reloads", session() === null && demoKeysGone() && reloads === r0 + 1, "session=" + session() + " reloads=" + reloads);
  seedDemoVaults();
  sandbox.localStorage.setItem("guard-orbit-my-vault:test5", JSON.stringify({ address: "C" + "D".repeat(55), owner: "G" + "B".repeat(55) }));
  r0 = reloads;
  els["auth-demo-btn"]._handlers.click(); // fresh demo login
  check("fresh demo login wipes leftover demo vaults and reloads", session() === "test" && demoKeysGone() && reloads === r0 + 1, "session=" + session() + " reloads=" + reloads);
  check("demo reset never touches a registered account's vault", sandbox.localStorage.getItem("guard-orbit-my-vault:test5") !== null);

  console.log(failures === 0 ? "all auth checks passed" : failures + " auth check(s) FAILED");
  process.exit(failures === 0 ? 0 : 1);
})();
