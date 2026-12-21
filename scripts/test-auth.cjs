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
 *    with the "tidak ada di browser ini" message, not the generic
 *    "Username atau password salah." (Will 21 Dec 2026 22:10 WIB:
 *    his test5 is correct, but it only exists in the browser where he
 *    registered it — in any other browser the password can never match)
 *  - a registered account with the wrong password gets "Password salah"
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
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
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
  await submit("auth-form-register");
  check("register test5 logs in immediately", session() === "test5", "session=" + session());
  logout();
  els["login-username"].value = "test5";
  els["login-password"].value = "rahasia";
  await submit("auth-form-login");
  check("registered test5 logs in with the same password", session() === "test5", "session=" + session());

  // 3. Unknown account in this browser: the new, specific message.
  logout();
  els["login-username"].value = "test9";
  els["login-password"].value = "apa-saja";
  await submit("auth-form-login");
  check("unknown account is rejected as 'tidak ada di browser ini'", session() === null && status().includes("tidak ada di browser ini"), "status=" + status());

  // 4. Registered account, wrong password: "Password salah".
  els["login-username"].value = "test5";
  els["login-password"].value = "salah";
  await submit("auth-form-login");
  check("registered account with wrong password gets 'Password salah'", session() === null && status().includes("Password salah"), "status=" + status());

  // 5. One-tap demo button logs in with empty storage, no typing.
  logout();
  els["auth-demo-btn"]._handlers.click();
  check("one-tap demo button logs in with empty storage", session() === "test", "session=" + session());

  console.log(failures === 0 ? "all auth checks passed" : failures + " auth check(s) FAILED");
  process.exit(failures === 0 ? 0 : 1);
})();
