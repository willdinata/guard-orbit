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
 * - Passwords are hashed with SHA-256 (WebCrypto) before storage; the
 *   plain password is never written anywhere. If WebCrypto is
 *   unavailable the gate fails closed with a plain error.
 * - The gate only hides the page (CSS class on .phone); it does not
 *   protect any on-chain state — vaults are still guarded by their own
 *   caps, price guard and Freighter signatures.
 * - After a fresh login/register in the same page lifetime, the page
 *   re-applies the per-account vault (window.guardedApplyAccount, in
 *   app.js) — a new account lands on its own empty state, never on the
 *   previous account's vault.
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

  function sha256Hex(text) {
    if (!window.crypto || !window.crypto.subtle) {
      return Promise.reject(new Error("WebCrypto tidak tersedia di browser ini."));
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
    if (label) label.textContent = username ? "Masuk sebagai " + username : "";
  }

  // Re-apply the per-account vault after a fresh login/register in the
  // same page lifetime (app.js also runs this on page load, when the
  // session is already present).
  function applyAccount() {
    if (window.guardedApplyAccount) window.guardedApplyAccount();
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
  // Same demo check as onLogin — no storage involved.
  function onDemo() {
    setSession(DEMO_USER);
    showApp(DEMO_USER);
    applyAccount();
  }

  function onLogin(e) {
    e.preventDefault();
    var username = ($("login-username").value || "").trim();
    var password = $("login-password").value || "";
    if (!username || !password) { setStatus("Isi username dan password.", "error"); return; }
    if (username === DEMO_USER && password === DEMO_PASS) {
      setSession(username);
      showApp(username);
      applyAccount();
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
        setStatus("Akun '" + username + "' tidak ada di browser ini. Akun hanya tersimpan di browser tempat kamu mendaftar — daftar lagi di sini, atau masuk dengan akun demo test / guardorbit.", "error");
        return;
      }
      if (acc.hash !== hash) {
        setStatus("Password salah untuk '" + username + "'.", "error");
        return;
      }
      setSession(username);
      showApp(username);
      applyAccount();
    }).catch(function (err) { setStatus(err.message, "error"); });
  }

  function onRegister(e) {
    e.preventDefault();
    var username = ($("register-username").value || "").trim();
    var password = $("register-password").value || "";
    if (!username || !password) { setStatus("Isi username dan password.", "error"); return; }
    if (!validUsername(username)) {
      setStatus("Username: 3–20 karakter, huruf, angka, atau garis bawah saja.", "error");
      return;
    }
    if (password.length < 4) {
      setStatus("Password minimal 4 karakter.", "error");
      return;
    }
    if (username === DEMO_USER) {
      setStatus("Username itu sudah dipakai akun demo.", "error");
      return;
    }
    sha256Hex(password).then(function (hash) {
      var accounts = loadAccounts();
      if (accounts[username]) {
        setStatus("Username sudah terdaftar — masuk saja.", "error");
        return;
      }
      accounts[username] = { hash: hash, createdAt: new Date().toISOString() };
      saveAccounts(accounts);
      setSession(username);
      showApp(username);
      applyAccount();
    }).catch(function (err) { setStatus(err.message, "error"); });
  }

  function onLogout() {
    clearSession();
    var loginPass = $("login-password");
    var registerPass = $("register-password");
    if (loginPass) loginPass.value = "";
    if (registerPass) registerPass.value = "";
    switchTab("login");
    showGate();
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
