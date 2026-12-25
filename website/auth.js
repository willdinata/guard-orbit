/* Guard Orbit — register / login gate at first entry.
 *
 * HONEST DESIGN — read this before changing anything:
 * - There is NO backend and NO server. Accounts live in THIS browser's
 *   localStorage only (username -> SHA-256 of the password), and the
 *   session in sessionStorage (cleared when the tab closes). An account
 *   registered here exists only in this browser: another device, another
 *   browser, or cleared site data means the account is gone and the user
 *   registers again. This is a hackathon demo gate, NOT real
 *   authentication — anyone with the device can read the stored hashes.
 * - Registration is username + password ONLY, at Will's word
 *   (21 Dec 2026): no email, no name, no other field.
 * - The judges' demo account (test / guardorbit) is accepted without
 *   registration, the same credentials as the owner-dashboard login.
 * - DEMO RESET (Will, 21 Dec 2026 22:41 WIB): the demo account is a
 *   fresh user every time — on logout, and on every fresh login, its
 *   stored vaults are wiped, so it always starts empty ("setiap logout
 *   harus kembali seperti akun awal, dan harus seperti itu terus
 *   menerus!"). Registered accounts are NEVER touched: their keys are
 *   per-username and only the demo username's keys are removed. A page
 *   reload after the wipe guarantees no stale in-memory vault or picker
 *   chip survives the transition; a plain reload mid-session does NOT
 *   wipe anything, so a vault being built survives a refresh.
 * - Passwords are hashed with SHA-256 (WebCrypto) before storage; the
 *   plain password is never written anywhere. If WebCrypto is
 *   unavailable the gate fails closed with a plain error.
 * - The gate only hides the page (CSS class on .phone); it does not
 *   protect any on-chain state — vaults are still guarded by their own
 *   caps, price guard and Varial Wallet signatures.
 * - Every login, register and logout reloads the page — registered
 *   accounts exactly like the demo account. A reload is the only clean
 *   reset: without it, the previous account's in-memory vault
 *   (app.js keeps every account's vault under the same "myvault" id)
 *   and its Varial Wallet connection survive into the next account's
 *   session, and the new account sees the old account's vault (found
 *   by Minju's own review, Dec 2026). After the reload the page-load
 *   path re-applies the per-account vault (window.guardedApplyAccount,
 *   in app.js) — a new account lands on its own empty state, never on
 *   the previous account's vault.
 */
(function () {
  var ACCOUNTS_KEY = "guard-orbit-accounts";
  var SESSION_KEY = "guard-orbit-session";
  var DEMO_USER = "test";
  var DEMO_PASS = "guardorbit";

  function $(id) { return document.getElementById(id); }

  function loadAccounts() {
    try { return JSON.parse(localStorage.getItem(ACCOUNTS_KEY)) || {}; }
    catch (e) { return {}; }
  }
  function saveAccounts(accounts) {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
  }
  function currentUser() {
    try { return sessionStorage.getItem(SESSION_KEY); }
    catch (e) { return null; }
  }
  function setSession(username) {
    try { sessionStorage.setItem(SESSION_KEY, username); } catch (e) {}
  }
  function clearSession() {
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
  }

  function reloadPage() {
    try { if (window.location && window.location.reload) window.location.reload(); } catch (e) {}
  }

  // Demo reset (Will, 21 Dec 2026 22:41 WIB): wipe the demo account's
  // stored vaults — the single key, the list key, and the recipient
  // notes that belonged to those vaults (notes are keyed by vault
  // address, not username). Only the demo username's keys are touched;
  // registered accounts keep everything.
  var DEMO_VAULT_KEY = "guard-orbit-my-vault:" + DEMO_USER;
  var DEMO_VAULTS_KEY = "guard-orbit-my-vaults:" + DEMO_USER;
  function clearDemoAccountData() {
    var addresses = [];
    function collect(key) {
      try {
        var raw = localStorage.getItem(key);
        if (!raw) return;
        var parsed = JSON.parse(raw);
        var list = Array.isArray(parsed) ? parsed : [parsed];
        list.forEach(function (v) { if (v && v.address) addresses.push(v.address); });
      } catch (e) {}
    }
    collect(DEMO_VAULT_KEY);
    collect(DEMO_VAULTS_KEY);
    try { localStorage.removeItem(DEMO_VAULT_KEY); } catch (e) {}
    try { localStorage.removeItem(DEMO_VAULTS_KEY); } catch (e) {}
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (!k) continue;
        for (var j = 0; j < addresses.length; j++) {
          if (k.indexOf("guard-orbit-recipient-note:" + addresses[j] + ":") === 0) localStorage.removeItem(k);
        }
      }
    } catch (e) {}
  }

  function sha256Hex(text) {
    if (!window.crypto || !window.crypto.subtle) {
      return Promise.reject(new Error("WebCrypto is not available in this browser."));
    }
    var data = new TextEncoder().encode(text);
    return window.crypto.subtle.digest("SHA-256", data).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) {
        return b.toString(16).padStart(2, "0");
      }).join("");
    });
  }

  function setStatus(text, kind) {
    var el = $("auth-status");
    if (!el) return;
    el.textContent = text;
    el.className = "pay-status" + (kind ? " " + kind : "");
  }

  function showApp(username) {
    var phone = document.querySelector(".phone");
    if (phone) phone.classList.remove("logged-out");
    var label = $("auth-user");
    if (label) label.textContent = username ? "Logged in as " + username : "";
  }

  function showGate() {
    var phone = document.querySelector(".phone");
    if (phone) phone.classList.add("logged-out");
    var label = $("auth-user");
    if (label) label.textContent = "";
  }

  function validUsername(name) {
    return /^[A-Za-z0-9_]{3,20}$/.test(name);
  }

  function switchTab(which) {
    var loginForm = $("auth-form-login");
    var registerForm = $("auth-form-register");
    var loginTab = $("auth-tab-login");
    var registerTab = $("auth-tab-register");
    if (!loginForm || !registerForm) return;
    loginForm.hidden = which !== "login";
    registerForm.hidden = which !== "register";
    if (loginTab) loginTab.classList.toggle("active", which === "login");
    if (registerTab) registerTab.classList.toggle("active", which === "register");
    setStatus("", "");
  }

  // One-tap demo login: the judges' path must not depend on typing
  // credentials or on a browser's password autofill (21 Dec 2026
  // 22:05–22:07 WIB: Minju's browser kept forcing the saved test5
  // login as a pair and refused manual entry of test / guardorbit).
  // Same demo check as onLogin — no storage involved. A fresh demo
  // login always starts empty: any vault a previous demo session left
  // behind is wiped first (Will, 21 Dec 2026 22:41 WIB), then the page
  // reloads so the empty state renders from clean state.
  function onDemo() {
    clearDemoAccountData();
    setSession(DEMO_USER);
    reloadPage();
  }

  function onLogin(e) {
    e.preventDefault();
    var username = ($("login-username").value || "").trim();
    var password = $("login-password").value || "";
    if (!username || !password) { setStatus("Isi username dan password.", "error"); return; }
    if (username === DEMO_USER && password === DEMO_PASS) {
      clearDemoAccountData();
      setSession(username);
      reloadPage();
      return;
    }
    sha256Hex(password).then(function (hash) {
      var accounts = loadAccounts();
      var acc = accounts[username];
      // Two different failures, two different messages — the old single
      // "Username atau password salah." hid the real cause (21 Dec 2026
      // 22:10 WIB: Will's test5 is correct, but it only exists in the
      // browser where he registered it; in any other browser the
      // account is simply not there, and the password can never match).
      if (!acc) {
        setStatus("Account '" + username + "' does not exist in this browser. Accounts are stored only in the browser where you registered — register again here, or log in with the demo account test / guardorbit.", "error");
        return;
      }
      if (acc.hash !== hash) {
        setStatus("Wrong password for '" + username + "'.", "error");
        return;
      }
      // Same clean reset as the demo path: reload, so no in-memory
      // state from a previous account survives into this session.
      setSession(username);
      reloadPage();
    }).catch(function (err) { setStatus(err.message, "error"); });
  }

  function onRegister(e) {
    e.preventDefault();
    var username = ($("register-username").value || "").trim();
    var password = $("register-password").value || "";
    if (!username || !password) { setStatus("Isi username dan password.", "error"); return; }
    if (!validUsername(username)) {
      setStatus("Username: 3–20 characters, letters, digits, or underscores only.", "error");
      return;
    }
    if (password.length < 4) {
      setStatus("Password minimal 4 karakter.", "error");
      return;
    }
    if (username === DEMO_USER) {
      setStatus("That username is taken by the demo account.", "error");
      return;
    }
    sha256Hex(password).then(function (hash) {
      var accounts = loadAccounts();
      if (accounts[username]) {
        setStatus("Username already registered — just log in.", "error");
        return;
      }
      accounts[username] = { hash: hash, createdAt: new Date().toISOString() };
      saveAccounts(accounts);
      // Same clean reset as the demo path: reload, so the new account
      // starts from its own empty state, never on a stale vault.
      setSession(username);
      reloadPage();
    }).catch(function (err) { setStatus(err.message, "error"); });
  }

  function onLogout() {
    var user = currentUser();
    // Demo logout resets the demo account to its initial empty state
    // (Will, 21 Dec 2026 22:41 WIB) — registered accounts log out
    // untouched and keep their vaults. Every logout reloads the page,
    // not just the demo one: without the reload the logged-out
    // account's in-memory vault and Varial Wallet connection survive, and
    // the next login in the same tab would show the old account's
    // vault (same-tab switch bug, Minju's review Dec 2026).
    if (user === DEMO_USER) clearDemoAccountData();
    clearSession();
    reloadPage();
  }

  document.addEventListener("DOMContentLoaded", function () {
    var loginForm = $("auth-form-login");
    var registerForm = $("auth-form-register");
    if (loginForm) loginForm.addEventListener("submit", onLogin);
    if (registerForm) registerForm.addEventListener("submit", onRegister);
    var loginTab = $("auth-tab-login");
    var registerTab = $("auth-tab-register");
    if (loginTab) loginTab.addEventListener("click", function () { switchTab("login"); });
    if (registerTab) registerTab.addEventListener("click", function () { switchTab("register"); });
    var logoutBtn = $("logout-btn");
    if (logoutBtn) logoutBtn.addEventListener("click", onLogout);
    var demoBtn = $("auth-demo-btn");
    if (demoBtn) demoBtn.addEventListener("click", onDemo);

    var user = currentUser();
    if (user) {
      showApp(user);
    } else {
      showGate();
      switchTab("login");
    }
  });
})();
