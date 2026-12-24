#!/usr/bin/env node
/* Smoke test for the "Create your own vault" flow (website/create-vault.js).
 *
 * Loads the BUILT bundle (website/create-vault.bundle.js) in Node with DOM
 * stubs and checks the flow's wiring and its fail-closed guards — WITHOUT
 * any network access to the Soroban RPC: this VM's egress proxy denies
 * POST to soroban-testnet.stellar.org, so the live simulation step is
 * verified only in a real browser, on first use (see create-vault.js
 * header). What this test DOES prove, offline:
 *  - the bundle loads and sets __guardedCreateVaultReady
 *  - Connect + Create buttons are wired; Create starts disabled
 *  - the 4-step list starts in "todo" state (no auto-allowlist step:
 *    a new vault starts with an EMPTY allowlist, Will 21 Dec 2026)
 *  - the wasm SHA-256 embedded in the source matches the tracked
 *    website/guarded_wallet.wasm byte for byte
 *  - the source never references mainnet and never handles a secret,
 *    seed, mnemonic or private key
 *  - index.html carries the section, every cv-* id the module needs,
 *    the bundle script tag, and the friendbot + Circle faucet links
 *  - app.js reads a missing SAC balance entry as 0.00 USDC (a fresh
 *    vault has no balance entry until it is funded)
 *  - the Allowlist section is live, not hard-coded: no static
 *    merchant row, the add-recipient form exists, and Pay has a
 *    "Pay to" picker fed by the live allowlist
 *
 * Run from the repo root:  node scripts/test-create-vault.mjs
 * Requires: the bundle rebuilt (sh website/build-bundle.sh).
 */
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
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
  const children = [];
  return {
    id,
    textContent: "",
    innerHTML: "",
    className: "",
    hidden: false,
    disabled: false,
    style: {},
    children,
    _handlers: handlers,
    appendChild: (c) => { children.push(c); return c; },
    removeChild: (c) => { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); },
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => {
      (handlers[ev] = handlers[ev] || []).push(fn);
    },
    setAttribute: () => {},
    getAttribute: (name) => (name === "data-label" ? "" : null),
    classList: { add: () => {}, remove: () => {}, toggle: () => {} },
  };
}
const elements = {};
function el(id) {
  return (elements[id] = elements[id] || makeEl(id));
}
const windowHandlers = {};
globalThis.window = globalThis;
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
  querySelectorAll: () => [],
  addEventListener: () => {},
  createElement: () => makeEl("dynamic"),
};
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.GUARDED_VAULTS = [];
globalThis.guardedSelectedVaultId = "vault2";
// freighter-api posts window messages to talk to the extension; in Node
// there is none, so the call is a no-op and its promise never resolves —
// trySilentReconnect is fire-and-forget, so the test does not wait on it.
// (Without this stub the call throws a TypeError to stderr.)
globalThis.postMessage = () => {};
globalThis.removeEventListener = () => {};
// Mirror the HTML attributes the module relies on at load: the Create
// button starts disabled (it is only enabled after the live XLM check).
el("cv-create-btn").disabled = true;
el("cv-friendbot").hidden = true;
el("cv-friendbot-label").hidden = true;

await import(new URL("../website/create-vault.bundle.js", import.meta.url));
check("bundle loads, __guardedCreateVaultReady set", globalThis.__guardedCreateVaultReady === true);
// The signing bundle (soroban.bundle.js) loads in the same stubbed DOM:
// its init() wires Connect / Pay / Add-recipient / Deposit and sets
// __guardedPayReady. Freighter calls inside it post window messages
// (stubbed to a no-op) and never resolve — trySilentReconnect is
// fire-and-forget, so the import does not hang.
await import(new URL("../website/soroban.bundle.js", import.meta.url));
check("signing bundle loads, __guardedPayReady set", globalThis.__guardedPayReady === true);

const connectBtn = el("cv-connect-btn");
const createBtn = el("cv-create-btn");
check("Connect button has exactly 1 click handler", (connectBtn._handlers.click || []).length === 1);
check("Create button has exactly 1 click handler", (createBtn._handlers.click || []).length === 1);
check("Create button starts disabled (no Freighter yet)", createBtn.disabled === true);
for (let i = 1; i <= 4; i++) {
  check("step " + i + " starts as todo", el("cv-step-" + i).className === "cv-step todo");
}

// --- Source + asset checks (no network) ---
const source = readFileSync(join(ROOT, "website", "create-vault.js"), "utf8");
const wasm = readFileSync(join(ROOT, "website", "guarded_wallet.wasm"));
const wasmHash = createHash("sha256").update(wasm).digest("hex");
const embedded = /WASM_SHA256 =\s*"([0-9a-f]{64})"/.exec(source);
check("tracked wasm is the current 0.6.1 build (~27 KB)", wasm.length > 20000 && wasm.length < 40000, wasm.length + " bytes");
check("embedded WASM_SHA256 matches the tracked wasm", !!embedded && embedded[1] === wasmHash, embedded ? embedded[1].slice(0, 16) + "…" : "no hash in source");
check("source never references mainnet", !/MAINNET|Public Global/i.test(source));
check("source never handles a secret/seed/mnemonic/private key", !/seed_phrase|mnemonic|private[_ ]?key|secret[_ ]?key/i.test(source));
check("source reads the new address from the simulation retval", /scValToNative\(createSim\.result\.retval\)/.test(source));
check("source fails closed on a missing/invalid retval", /simulation returned no contract address/.test(source) && /simulation returned an invalid contract address/.test(source));
check("source requires >= 1 XLM before creating", /MIN_XLM = 1/.test(source));
check("source prefills the friendbot link with the address", /friendbot\.stellar\.org\/\?addr=/.test(source));

const html = readFileSync(join(ROOT, "website", "index.html"), "utf8");
for (const id of ["cv-status", "cv-result", "cv-balance", "cv-connect-btn", "cv-create-btn", "cv-friendbot", "cv-friendbot-label", "cv-mine", "cv-picker-group", "cv-step-1", "cv-step-2", "cv-step-3", "cv-step-4", "allowlist-list", "add-recipient-form", "add-recipient-address", "add-recipient-note", "add-recipient-btn", "add-recipient-status", "pay-recipient"]) {
  check("index.html has #" + id, html.includes('id="' + id + '"'));
}
check("no step 5 — the allowlist is not auto-added at creation", !html.includes('id="cv-step-5"'));
check("create button says 4 signatures, not 5", html.includes("Create my vault (4 signatures)") && !html.includes("Create my vault (5 signatures)"));
check("allowlist section has no hard-coded merchant row", !html.includes('class="addr-name">Merchant<'));
check("allowlist form asks for a keterangan (note)", html.includes("Keterangan (description)"));
check("create-vault source has no add_recipient setup step", !source.includes('fn: "add_recipient"'));
check("create-vault source keeps every created vault in a per-account list", /guard-orbit-my-vaults/.test(source) && /function loadStoredVaults/.test(source) && /function syncMyVaultEntries/.test(source));
check("create-vault source rebuilds my-vault entries from storage, newest first", /syncMyVaultEntries/.test(source) && /MY_VAULT_ID \+ "-" \+ idx/.test(source));
check("create-vault source no longer says a new vault replaces the remembered one", !/it will replace the remembered vault/.test(source));
check("index.html loads create-vault.bundle.js (versioned ?v= so phones never run a cached copy)", html.includes('src="create-vault.bundle.js?v='));
check("index.html links the Circle faucet", html.includes("https://faucet.circle.com/"));
check("index.html links the friendbot", html.includes("https://friendbot.stellar.org/"));
check("gate warns against reusing a password from another account (website fix #3)", html.includes("jangan pakai password yang sama dengan akun lain"));
check("index.html notes the USDC trustline + issuer", html.includes("GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"));

const appJs = readFileSync(join(ROOT, "website", "app.js"), "utf8");
check("app.js loads all stored vaults, newest first", /function loadStoredMyVaults/.test(appJs));
check("app.js lets a real user switch between their own vaults", /id\.indexOf\("myvault-"\) !== 0/.test(appJs));
check("app.js reads a missing SAC balance entry as 0.00 USDC", /if \(!entries \|\| entries\.length === 0\) return formatUsdc\(0n\)/.test(appJs));
check("app.js renders the allowlist live (no static merchant)", /renderAllowlist/.test(appJs) && /guardedReadAllowlist/.test(appJs));
check("app.js keeps recipient notes per vault + recipient", /guard-orbit-recipient-note:/.test(appJs));
check("app.js labels a non-merchant add_recipient generically", /Recipient allowlisted/.test(appJs));
const sorobanJs = readFileSync(join(ROOT, "website", "soroban.js"), "utf8");
check("soroban.js exposes a live get_allowlist read", /window\.guardedReadAllowlist/.test(sorobanJs) && /get_allowlist/.test(sorobanJs));
check("soroban.js pays the chosen recipient, not a hard-coded merchant", /selectedRecipient\(\)/.test(sorobanJs));
check("soroban.js has an owner-only add-recipient flow", /async function addRecipient/.test(sorobanJs));
check("soroban.js has an owner-only remove-recipient flow", /async function removeRecipient/.test(sorobanJs) && /window\.guardedRemoveRecipient/.test(sorobanJs));
check("app.js renders a Remove button per recipient", /textContent = "Remove"/.test(appJs));
check("app.js labels a remove_recipient op", /Recipient removed/.test(appJs));
check("app.js hides demo vault chips for every account (demo included)", /function applyVaultPickerVisibility/.test(appJs) && /btn\.hidden = true/.test(appJs));
check("app.js refuses switching anyone onto a demo vault", /if \(id !== "myvault" && id\.indexOf\("myvault-"\) !== 0\) return;/.test(appJs));
check("app.js updates the owner note with the selected vault", /function updateOwnerNote/.test(appJs));
check("soroban.js translates contract errors into plain words", /function friendlyContractError/.test(sorobanJs) && /friendlyContractError\(sim\.error\)/.test(sorobanJs));
check("index.html has the deposit form in the balance card", ["deposit-form", "deposit-amount", "deposit-btn", "deposit-status", "deposit-result"].every((id) => html.includes('id="' + id + '"')));
check("deposit amount defaults to 20 USDC", /id="deposit-amount"[^>]*value="20"/.test(html));
check("checklist no longer claims nothing here moves USDC", !html.includes("Nothing here moves your USDC for you"));
const styleCss = readFileSync(join(ROOT, "website", "style.css"), "utf8");
const authJs = readFileSync(join(ROOT, "website", "auth.js"), "utf8");
check("style.css lays the deposit controls side by side", /\.deposit-controls/.test(styleCss));
check("deposit form submit is wired in the bundle", (el("deposit-form")._handlers.submit || []).length === 1);
check("soroban.js deposits via SAC transfer, not a classic payment", /async function deposit/.test(sorobanJs) && /"transfer"/.test(sorobanJs) && !/Operation\.payment\(\{/.test(sorobanJs));
check("soroban.js converts the deposit amount to exact stroops (no float error)", /10000000n/.test(sorobanJs));
check("soroban.js maps the SAC's insufficient-balance error (#10), not the vault's", /friendlyDepositError/.test(sorobanJs) && /code\[1\]\) === 10/.test(sorobanJs) && /SAC's error codes are NOT the vault's/.test(sorobanJs));
check("app.js renders a SAC transfer into the vault as Vault funded", /USDC_SAC_SCVAL_B64/.test(appJs) && /fn === "transfer"/.test(appJs));
check("soroban.js checks the source wallet's USDC balance before depositing", /getUsdcBalanceHorizon/.test(sorobanJs));
check("soroban.js translates deposit failures into plain words", /friendlyDepositError/.test(sorobanJs));
check("desktop grid starts at 900px (desktop layout wanted on a phone in desktop-site mode)", /@media \(min-width: 900px\)/.test(styleCss) && !/@media \(min-width: 1024px\)/.test(styleCss));
check("desktop cards in a row stretch to equal height", /main:not\(\.dash-main\):not\(\.login-main\) \{[^}]*align-items: stretch/.test(styleCss));
check("appbar wraps instead of squeezing on narrow widths", /\.appbar \{[^}]*flex-wrap: wrap/.test(styleCss));
check("my-vault Limits note no longer claims 0 USDC after funding", !appJs.includes("It holds 0 USDC until you fund it") && /Funded — /.test(appJs) && /indexOf\("myvault"\) === 0/.test(appJs));
check("single column caps at 680px, not a 430px strip", /\.phone \{[^}]*max-width: 680px/.test(styleCss) && !/\.phone \{[^}]*max-width: 430px/.test(styleCss));
check("login distinguishes unknown account from wrong password", /tidak ada di browser ini/.test(authJs) && /Password salah untuk/.test(authJs) && !/if \(!acc \|\| acc\.hash !== hash\)/.test(authJs));
check("demo account test / guardorbit is a plain code check, not a stored account", /username === DEMO_USER && password === DEMO_PASS/.test(authJs));
check("one-tap demo button exists and logs in without typing", /id="auth-demo-btn"/.test(html) && /auth-demo-btn/.test(authJs) && /function onDemo\(\)/.test(authJs));
check("demo account starts empty like any new user (no Vault #2 default)", !appJs.includes('guardedSelectedVaultId = "vault2"') && !appJs.includes('user === "test"'));
check("demo vault chips hidden for every account", !/currentUser\(\) === "test"/.test(appJs));
check("demo vault data kept for Try-the-guard", /id: "vault2"/.test(appJs) && /id: "vault9"/.test(appJs));
check("demo logout + fresh demo login wipe the demo account's stored vaults", /function clearDemoAccountData/.test(authJs) && /localStorage\.removeItem\(DEMO_VAULT_KEY\)/.test(authJs) && /localStorage\.removeItem\(DEMO_VAULTS_KEY\)/.test(authJs));
check("demo reset touches only the demo username's keys", /DEMO_VAULT_KEY = "guard-orbit-my-vault:" \+ DEMO_USER/.test(authJs) && /if \(user === DEMO_USER\) clearDemoAccountData/.test(authJs));
check("demo transitions reload so no stale vault survives", /window\.location\.reload\(\)/.test(authJs) && /reloadPage\(\)/.test(authJs));

if (failures > 0) {
  console.log(failures + " check(s) FAILED");
  process.exit(1);
}
console.log("all create-vault checks passed");
