/* Pay from a Guard Orbit vault with Varial Wallet (Stellar testnet).
 *
 * HONEST DESIGN — read this before changing anything:
 * - A vault's `pay` requires the OWNER's signature (the contract calls
 *   `owner.require_auth()`). A random visitor's Varial Wallet address CANNOT
 *   pay from a vault: the transaction would fail auth. So this flow is
 *   for the selected vault's owner only. Anyone else sees exactly why,
 *   in plain words.
 * - The pay is a real Soroban contract invocation, built with
 *   @stellar/stellar-sdk, simulated first, signed in Varial Wallet (the key
 *   never leaves the extension), and submitted to Soroban testnet RPC.
 *   The result is the real tx hash (or the real revert/auth error) — a
 *   blocked pay is shown as blocked, never as a success.
 * - Pay amounts: $1 / $3 / $5 USDC, chosen on the page (21 Dec 2026,
 *   Will: 0.01 USDC was too small). $5 is the per-tx cap, so every
 *   choice fits the policy; anything above the cap is blocked by the
 *   contract, not by the UI.
 * - Vault #2 (Will's vault) is deployed but UNINITIALIZED: `init` calls
 *   `owner.require_auth()`, so only Will himself can initialize it. The
 *   "Set up this vault" button below does exactly that — init +
 *   set_guard + add_recipient, each simulated first and signed by him
 *   in Varial Wallet. Until he does, Vault #2 cannot pay at all: its guard
 *   is unconfigured, so every pay fails closed with Error #12.
 * - BUNDLED, not CDN: this file imports bare package names and is
 *   bundled with esbuild (see build-bundle.sh) into soroban.bundle.js.
 *   The page loads only that bundle — no esm.sh at runtime. (On 21 Dec
 *   2026 the esm.sh imports failed to load on Will's phone over slow
 *   LTE within the page's 10s watchdog, so Connect was dead.)
 * - ASSEMBLE BEFORE SIGNING (fixed 21 Dec 2026): after simulation the
 *   transaction must be assembled (StellarSdk.rpc.assembleTransaction)
 *   to attach the footprint + resource fee + auths. The old code signed
 *   the raw tx: the RPC returned a hash but the transaction could never
 *   be included, so the page timed out at "submitted but not confirmed
 *   within 60s" — Will's Vault #2 init, hash c672a0fc…, never landed.
 * - NETWORK CHECK IS FAIL-CLOSED (fixed 21 Dec 2026): Varial Wallet must
 *   provably report Stellar Testnet before any signing. The old check
 *   passed silently when getNetwork() errored or returned nothing (mobile
 *   Varial), so Connect succeeded as owner on Mainnet and the signing
 *   popup then refused with "insufficient funds for fee" — the account
 *   does not exist on Mainnet. Signing also times out after 120s now,
 *   instead of waiting on "approve in Varial Wallet…" forever.
 * - What was verified, and what was NOT: the tx-construction +
 *   simulation path was proven in Node with the same SDK calls
 *   (tx builds, simulate returns no error, ledger 6355093 for Vault #7;
 *   Vault #2 init simulation passes with source=Will, auth
 *   source_account; the same init simulated from the deployer returns
 *   an auth entry for Will's address — the deployer cannot init it).
 *   The Varial Wallet extension handshake itself (isConnected /
 *   requestAccess / signTransaction) could NOT be tested in this VM —
 *   no extension exists there — so try it in a real browser with
 *   Varial Wallet installed. When Varial Wallet is absent, the page says so
 *   plainly and never shows a fake pay button.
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
const PAY_AMOUNTS = { 1: 10000000, 3: 30000000, 5: 50000000 }; // USDC, 7 decimals
let selectedPayUsdc = 1; // default $1
// True once Varial Wallet is connected as the selected vault's owner (set by
// finishConnect, cleared by resetPayState). The amount buttons use it to
// decide whether switching amounts may re-enable the Pay button.
let connectedAsOwner = false;
function selectedPayUnits() {
  return PAY_AMOUNTS[selectedPayUsdc];
}
function selectedPayLabel() {
  return "$" + selectedPayUsdc + " USDC";
}
// Who the Pay button pays: the recipient chosen in the Pay "Pay to"
// picker (app.js, populated from the selected vault's live allowlist).
// Null when the allowlist is empty or has not loaded yet — pay() fails
// closed on null. When the signing module runs against an older app.js
// without the picker, fall back to the demo merchant (old behaviour).
function selectedRecipient() {
  if (typeof window.guardedPayRecipient === "function") return window.guardedPayRecipient();
  return MERCHANT;
}
function selectedRecipientLabel() {
  if (typeof window.guardedPayRecipientLabel === "function") {
    const l = window.guardedPayRecipientLabel();
    if (l) return l;
  }
  return "the recipient";
}
function refreshPayButton() {
  const payBtn = $("pay-btn");
  if (payBtn) payBtn.textContent = "Pay " + selectedPayLabel();
}
const PER_TX_CAP = 50000000; // 5 USDC
const DAILY_CAP = 200000000; // 20 USDC
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

const $ = (id) => document.getElementById(id);
const server = new StellarSdk.rpc.Server(RPC_URL);

// Vaults are defined in app.js (window.GUARDED_VAULTS) so the balance card
// and this module share one source of truth. There is NO default vault:
// app.js picks it per account (own vault, demo account → Vault #2, new
// account → none until they create one). A null selection fails closed
// everywhere below — no pay, no simulation against Vault #2.
function vaults() {
  return window.GUARDED_VAULTS || [];
}
function selectedVault() {
  const list = vaults();
  const id = window.guardedSelectedVaultId;
  if (!id) return null;
  return list.find((v) => v.id === id) || null;
}

function setStatus(text, kind) {
  const el = $("pay-status");
  if (!el) return;
  el.textContent = text;
  el.className = "pay-status" + (kind ? " " + kind : "");
}

function setResult(html) {
  const el = $("pay-result");
  if (el) el.innerHTML = html;
}

function setOwnerNote() {
  const el = $("owner-note");
  const v = selectedVault();
  if (!el || !v) return;
  el.innerHTML =
    "Only this vault's owner can pay — the contract requires the owner's " +
    "signature, so a pay from any other address fails auth. Selected vault: " +
    v.label + ", owner " + v.ownerShort + ". No Varial Wallet? " +
    '<a href="https://varialwallet.com" target="_blank" rel="noopener">Install Varial Wallet ↗</a> ' +
    "and switch it to Stellar Testnet.";
}

function short(addr) {
  return addr ? addr.slice(0, 4) + "…" + addr.slice(-4) : addr;
}

// Fail-closed network check: Varial Wallet must provably be on Stellar
// Testnet before any signing. The old check only blocked when
// getNetwork() returned a non-empty non-testnet name — if it errored or
// returned nothing (seen on mobile Varial on 21 Dec 2026), connect
// succeeded as owner even on Mainnet, and the signing popup then refused
// with "insufficient funds for fee", because the account does not exist
// on Mainnet. An unknown network now blocks instead of passing silently.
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
    `Varial Wallet is on "${netName}" — switch it to Stellar Testnet to pay from this vault.`
  );
}

async function buildTx(sourceAddress, vaultAddress, fn, args) {
  const account = await server.getAccount(sourceAddress);
  return new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: StellarSdk.Networks.TESTNET,
  })
    .addOperation(
      StellarSdk.Operation.invokeContractFunction({
        contract: vaultAddress,
        function: fn,
        args,
      })
    )
    .setTimeout(300)
    .build();
}

async function simulateOrThrow(tx, what) {
  const sim = await server.simulateTransaction(tx);
  if (sim.error) {
    throw new Error(what + " simulation failed — nothing was signed or submitted: " + friendlyContractError(sim.error));
  }
  return sim;
}

// Contract errors arrive as "HostError: Error(Contract, #9)" —
// meaningless to a user. The Try-the-guard widget already has plain
// words for every code (TRY_ERROR_WORDS, below); reuse them here so a
// real pay failure reads the same way. #9 gets the fund hint, because
// an empty vault is the commonest first-pay failure (seen on Will's
// phone 21 Dec 2026: test5's vault holds 0 USDC, pay $5 -> #9).
function friendlyContractError(errText) {
  const m = /Error\(Contract, #(\d+)\)/.exec(String(errText || ""));
  if (!m) return String(errText || "");
  const code = Number(m[1]);
  const words = TRY_ERROR_WORDS[code];
  if (!words) return String(errText || "");
  var out = "Error #" + code + " — " + words;
  if (code === 9) out += ". Fund the vault first (see \u201cGet testnet funds\u201d below), then retry.";
  return out;
}

async function signAndSubmit(tx, address, what) {
  // Varial Wallet's popup can sit unanswered forever (seen on mobile Varial:
  // the page stuck on "approve in Varial Wallet…" with no error). Time out
  // so the user gets a real message instead of a frozen status.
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

// Read-only probe: is this vault initialized? get_config panics when the
// contract was never initialized, so a simulation error means "not set up".
async function probeInitialized(vault, sourceAddress) {
  try {
    const tx = await buildTx(sourceAddress, vault.address, "get_config", []);
    const sim = await server.simulateTransaction(tx);
    return !sim.error;
  } catch (err) {
    return false;
  }
}

async function refreshInitButton() {
  const initBtn = $("init-btn");
  const v = selectedVault();
  if (!initBtn || !v) return;
  initBtn.hidden = true;
  initBtn.disabled = true;
  // Only Vault #2 can need setup (Vault #7 is initialized). Probe it
  // read-only; if the probe itself cannot run, leave the button hidden
  // rather than showing a button that may not apply.
  if (!v.needsSetup) return;
  const addr = await getAddress().catch(() => ({}));
  const source = addr && addr.address ? addr.address : v.owner;
  const initialized = await probeInitialized(v, source);
  if (!initialized) {
    initBtn.hidden = false;
    initBtn.disabled = false;
  }
}

async function connect() {
  const connectBtn = $("connect-btn");
  const payBtn = $("pay-btn");
  const v = selectedVault();
  // Fail closed: a new account has no vault yet — never fall back to
  // Vault #2 for a pay.
  if (!v) {
    setStatus("No vault yet — create your first vault below (Create your own vault), then connect Varial Wallet.", "error");
    return;
  }
  setResult("");
  try {
    const conn = await isConnected();
    if (conn.error || !conn.isConnected) {
      setStatus(
        "Varial Wallet is not installed in this browser — install it to try a testnet pay.",
        "error"
      );
      return;
    }
    setStatus("Requesting access in Varial Wallet…");
    const access = await requestAccess();
    if (access.error || !access.address) {
      setStatus("Varial Wallet access was not granted: " + (access.error || "no address returned"), "error");
      return;
    }
    await finishConnect(access.address);
  } catch (err) {
    setStatus("Could not talk to Varial Wallet: " + (err && err.message ? err.message : err), "error");
  }
}

// Silent reconnect on page load: if Varial Wallet already granted this site
// access, getAddress() returns the address WITHOUT a popup, so a refresh
// does not ask again. If it fails (never granted, Varial Wallet locked, or
// the grant was cleared), do nothing — the Connect button stays.
// 21 Dec 2026, Will: every refresh asked for the connection again.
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

// The part of connect() after access is granted — shared by the manual
// Connect button (requestAccess) and the silent reconnect (getAddress).
async function finishConnect(address) {
  const connectBtn = $("connect-btn");
  const payBtn = $("pay-btn");
  const v = selectedVault();
  // Silent reconnect with no vault yet: say nothing — the Connect
  // button explains when tapped. (Never claim "connected as owner"
  // when there is no vault.)
  if (!v) return;
  let netLabel;
  try {
    netLabel = await requireTestnet();
  } catch (err) {
    setStatus(err.message, "error");
    return;
  }
  if (!v) {
    setStatus("No vault selected.", "error");
    return;
  }
  if (address !== v.owner) {
    setStatus(
      `Connected as ${short(address)}. ${v.label} only pays when its owner (${short(v.owner)}) signs ` +
        `(the contract requires the owner's signature), so a pay from ${short(address)} would fail auth. ` +
        `Connect Varial Wallet with the owner's key to try a live testnet pay.`,
      "error"
    );
    connectBtn.textContent = "Connected: " + short(address);
    connectBtn.disabled = true;
    connectedAsOwner = false;
    return;
  }
  connectBtn.textContent = "Connected: " + short(address) + " (owner)";
  connectBtn.disabled = true;
  connectedAsOwner = true;
  const initialized = await probeInitialized(v, address);
  if (!initialized) {
    setStatus(
      `${v.label} is deployed but not set up yet — use "Set up this vault" below (3 signatures: init, guard, allowlist), then pay.`,
      "error"
    );
    await refreshInitButton();
    return;
  }
  payBtn.disabled = false;
  setStatus(`Connected as the vault owner on Stellar Testnet (Varial Wallet: ${netLabel}). Ready to pay ${selectedPayLabel()} to ${selectedRecipientLabel()}.`, "ok");
}

async function pay() {
  const payBtn = $("pay-btn");
  const v = selectedVault();
  payBtn.disabled = true;
  setResult("");
  try {
    const addr = await getAddress();
    if (addr.error || !addr.address || !v || addr.address !== v.owner) {
      setStatus("Pay requires the selected vault owner's Varial Wallet account — reconnect as the owner.", "error");
      payBtn.disabled = false;
      return;
    }
    try {
      await requireTestnet();
    } catch (err) {
      setStatus(err.message, "error");
      payBtn.disabled = false;
      return;
    }
    setStatus("Building the vault pay transaction…");
    const recipient = selectedRecipient();
    if (!recipient) {
      setStatus("This vault has no recipients yet — add one in the Allowlist below first.", "error");
      payBtn.disabled = false;
      return;
    }
    const tx = await buildTx(addr.address, v.address, "pay", [
      new StellarSdk.Address(recipient).toScVal(),
      StellarSdk.nativeToScVal(selectedPayUnits(), { type: "i128" }),
    ]);
    setStatus("Simulating (the guard + policy are checked before anything is signed)…");
    const sim = await simulateOrThrow(tx, "Pay");
    // Assemble the simulated transaction (footprint + resource fee +
    // auths) BEFORE signing. Signing the raw tx skips this: the RPC
    // returns a hash but the transaction can never be included — seen
    // 21 Dec 2026 as "submitted but not confirmed within 60s".
    const readyTx = StellarSdk.rpc.assembleTransaction(tx, sim).build();
    setStatus("Approve the transaction in Varial Wallet…");
    const hash = await signAndSubmit(readyTx, addr.address, "Pay");
    setStatus("Submitted — waiting for confirmation…");
    const confirmed = await waitForTx(hash);
    setStatus("Paid " + selectedPayLabel() + " to " + selectedRecipientLabel() + ". Vault balance updated above — tap Refresh if it still shows the old number.", "ok");
    setResult(
      `Tx: <a href="${EXPLORER}${hash}" target="_blank" rel="noopener">${hash.slice(0, 12)}…${hash.slice(-6)} ↗</a> · ledger ${confirmed.ledger}`
    );
    if (window.guardedRefresh) window.guardedRefresh();
    // Show the new pay in Activity instantly; the live feed re-fetch
    // behind it confirms the entry against Horizon.
    if (window.guardedAddActivity) window.guardedAddActivity(v.id, { kind: "out", label: "Pay " + selectedPayLabel() + " — via Varial Wallet", sub: "Ledger " + confirmed.ledger, amount: "−" + selectedPayUsdc.toFixed(2) + " USDC", hash: hash });
    // A successful pay must leave the button usable again. Before this
    // fix the button stayed disabled after any successful pay (only the
    // error path re-enabled it), so switching amounts could not revive
    // it — seen 21 Dec 2026 on Will's phone after his $1 pay.
    payBtn.disabled = false;
  } catch (err) {
    setStatus("Pay failed: " + (err && err.message ? err.message : err), "error");
    payBtn.disabled = false;
  }
}

// --- Deposit: move USDC from the connected Varial Wallet into the
// selected vault (21 Dec 2026, Will: "tambahkan fungsi dan tombol
// deposit ke vault dulu di bagian atas"). This is a SAC transfer — an
// invocation of the USDC Stellar Asset Contract's transfer(from, to,
// amount) with the vault as `to` — NOT a classic payment: the SDK's
// Operation.payment rejects contract addresses ("destination is
// invalid", seen on Will's phone 21 Dec 2026 21:34 WIB when the button
// first went live as a plain payment). The SAC transfer is also how
// every vault was funded before (fund-vault2.py, demo-replay.py,
// phase proofs) — it is the proven path. The transfer is simulated
// first (the SAC checks the source balance), assembled, signed in
// Varial Wallet, and submitted via Soroban RPC. Anyone can deposit into a
// vault (it is a payment TO it); the source is the connected Varial Wallet
// account, and the key never leaves the extension. The vault pays from
// its own balance, which is why an empty vault blocks every pay with
// Error #9 until it is funded.
async function getUsdcBalanceHorizon(address) {
  try {
    const res = await fetch(HORIZON_URL + "/accounts/" + address);
    if (!res.ok) return null;
    const data = await res.json();
    const line = (data.balances || []).find(
      (b) => b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER
    );
    return line ? Number(line.balance) : 0;
  } catch (err) {
    return null; // unreachable Horizon: the network itself is the judge
  }
}

// The SAC's error codes are NOT the vault's: a transfer that exceeds
// the source balance fails with Error(Contract, #10), verified by a
// live simulation 21 Dec 2026 (20 USDC from GBMB…OTUD passes; 99,999
// USDC fails #10). Never run a SAC error through the vault's
// friendlyContractError map — its #10 means something else.
function friendlyDepositError(err) {
  const msg = String((err && err.message) || err || "");
  const code = /Error\(Contract, #(\d+)\)/.exec(msg);
  if (code && Number(code[1]) === 10) {
    return "Error #10 — the connected Varial Wallet does not hold that much USDC (the USDC contract rejected the transfer). Lower the amount, or top up from the Circle faucet first.";
  }
  if (code) {
    return "the USDC contract rejected the transfer (" + msg + ") — nothing was signed or submitted.";
  }
  if (/insufficient|underfunded/i.test(msg)) {
    return "not enough USDC (or XLM for the fee) in the connected Varial Wallet — nothing was sent.";
  }
  return msg;
}

async function deposit(e) {
  if (e) e.preventDefault();
  const btn = $("deposit-btn");
  const statusEl = $("deposit-status");
  const resultEl = $("deposit-result");
  const setDepStatus = (text, kind) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = "pay-status" + (kind ? " " + kind : "");
  };
  const v = selectedVault();
  if (!v) {
    setDepStatus("No vault selected — create your first vault below first.", "error");
    return;
  }
  const raw = ($("deposit-amount").value || "").trim();
  if (!/^\d+(\.\d{1,7})?$/.test(raw)) {
    setDepStatus("Enter the USDC amount to deposit first — a number, more than 0, at most 7 decimals.", "error");
    return;
  }
  const amount = Number(raw);
  if (!isFinite(amount) || amount <= 0) {
    setDepStatus("Enter the USDC amount to deposit first — a number, more than 0.", "error");
    return;
  }
  if (btn) btn.disabled = true;
  if (resultEl) resultEl.innerHTML = "";
  setDepStatus("");
  try {
    const addr = await getAddress();
    if (addr.error || !addr.address) {
      setDepStatus("Connect Varial Wallet first — the Connect button is in the Pay section below.", "error");
      return;
    }
    try {
      await requireTestnet();
    } catch (err) {
      setDepStatus(err.message, "error");
      return;
    }
    // Friendly early check: the source wallet's USDC balance (Horizon).
    // If the check cannot run, the network itself rejects an
    // over-balance payment — this only gives the plain-words version.
    const srcBal = await getUsdcBalanceHorizon(addr.address);
    if (srcBal !== null && amount > srcBal) {
      setDepStatus(
        "Your Varial Wallet's USDC balance (" + srcBal.toFixed(2) + " USDC) is less than " +
          amount.toFixed(2) + " USDC — lower the amount, or top up from the Circle faucet first.",
        "error"
      );
      return;
    }
    setDepStatus("Building the deposit transaction…");
    // Exact stroops from the decimal string — no float error (20 USDC =
    // 200,000,000 units; 0.1 USDC = 1,000,000 units).
    const parts = raw.split(".");
    const units = BigInt(parts[0]) * 10000000n + BigInt((parts[1] || "").padEnd(7, "0") || "0");
    const tx = await buildTx(addr.address, USDC, "transfer", [
      new StellarSdk.Address(addr.address).toScVal(),
      new StellarSdk.Address(v.address).toScVal(),
      StellarSdk.nativeToScVal(units, { type: "i128" }),
    ]);
    setDepStatus("Simulating (the transfer is checked before anything is signed)…");
    const sim = await server.simulateTransaction(tx);
    if (sim.error) {
      throw new Error(
        "Deposit simulation failed — nothing was signed or submitted: " + friendlyDepositError(sim.error)
      );
    }
    // Assemble the simulated transaction (footprint + resource fee +
    // auths) BEFORE signing — same rule as pay().
    const readyTx = StellarSdk.rpc.assembleTransaction(tx, sim).build();
    setDepStatus("Approve the deposit in Varial Wallet…");
    const hash = await signAndSubmit(readyTx, addr.address, "Deposit");
    setDepStatus("Submitted — waiting for confirmation…");
    const confirmed = await waitForTx(hash);
    setDepStatus(
      "Deposited " + amount.toFixed(2) + " USDC into " + v.label + ". Vault balance updated above — tap Refresh if it still shows the old number.",
      "ok"
    );
    if (resultEl) {
      resultEl.innerHTML =
        `Tx: <a href="${EXPLORER}${hash}" target="_blank" rel="noopener">${hash.slice(0, 12)}…${hash.slice(-6)} ↗</a> · ledger ${confirmed.ledger}`;
    }
    if (window.guardedRefresh) window.guardedRefresh();
    // The live Activity feed renders a SAC transfer into the vault as
    // "Vault funded" (app.js liveActivityEntries), so this optimistic
    // entry is confirmed by the re-fetch behind it.
    if (window.guardedAddActivity) window.guardedAddActivity(v.id, { kind: "in", label: "Deposit " + amount.toFixed(2) + " USDC — via Varial Wallet", sub: "Ledger " + confirmed.ledger, amount: "+" + amount.toFixed(2) + " USDC", hash: hash });
  } catch (err) {
    const m = (err && err.message) || String(err);
    setDepStatus(
      m.indexOf("Deposit simulation failed") === 0 ? m : "Deposit failed: " + friendlyDepositError(err),
      "error"
    );
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// TRY THE GUARD — simulation only. No Varial Wallet, no signing, no submission.
//
// Anyone (including a judge with no Varial Wallet installed) can run a real
// Soroban simulation against the selected vault and see the guard decide:
//   Pay $1 / Pay $5 / Pay $25 — simulate pay() with the vault OWNER as the
//     transaction source, exactly as a real pay would be built.
//   Agent pay $1 — simulate agent_pay() with the AGENT as the source, on
//     vaults that have a registered agent key (Vault #9). The agent's own
//     key would sign this — never the owner's.
// What a simulation proves: server.simulateTransaction() executes the
// invocation against live chain state and returns the real contract
// error when the call would revert (e.g. HostError: Error(Contract, #6)).
// The auth the contract requires is the source account's own signature,
// and the simulation is built with that account as the source — so a
// "would pass" means the call would succeed once that account signs it.
// What it does NOT do: it never calls Varial Wallet (no isConnected /
// requestAccess / getAddress / signTransaction), never calls
// sendTransaction, never assembles a submittable transaction, and never
// changes on-chain state. A blocked simulation has no tx hash — a
// Soroban revert is never submitted.
// The absolute band has NO scenario button, deliberately: Soroban only
// simulates single-operation transactions (a 2-op tx of set_price_band
// + pay is rejected by the RPC with "Transaction contains more than one
// operation", verified live 21 Dec 2026), so a band change + pay cannot
// be simulated together. The card links the real on-chain Vault #8
// band-block proof instead — never a fabricated band-block result.
// Every run re-reads live state first (config, guard, spent_today,
// balance, agent key, both feed prices) so the verdict is current,
// never stale.
// ---------------------------------------------------------------------------

const TRY_AMOUNTS = { pay1: 10000000, pay5: 50000000, pay25: 250000000 }; // USDC, 7 decimals

// Plain words for each contract error code (contracts/guarded_wallet/src/lib.rs).
const TRY_ERROR_WORDS = {
  1: "the vault is already initialized",
  2: "the vault is not set up yet",
  3: "the caller is not the vault owner",
  4: "the vault is revoked",
  5: "the merchant is not on the allowlist",
  6: "the amount exceeds the per-transaction cap (5 USDC)",
  7: "the amount exceeds the daily cap (20 USDC)",
  8: "the amount is not positive",
  9: "the vault balance does not cover the payment",
  10: "the vault has expired",
  11: "the cap values are invalid",
  12: "the price guard blocked it",
  13: "the agent key is not granted (or was revoked)",
  14: "the agent key has expired",
  15: "the amount exceeds the agent's per-transaction cap",
  16: "the amount exceeds the agent's daily cap",
};

// Plain words for a blocked reason (the second topic of a `blocked` event,
// or the data symbol of a `blocked:price` event).
const TRY_REASON_WORDS = {
  unconfigured: "the price guard is not configured on this vault",
  missing: "a price feed returned no price",
  call_failed: "a price feed call failed",
  nonpositive: "a feed returned a non-positive price",
  stale: "a feed's price is too old (past its staleness bound)",
  deviation: "the two feeds disagree by more than the allowed deviation (200 bps)",
  out_of_band: "a price is outside the absolute band ($0.95–$1.05)",
  revoked: "the vault is revoked",
  expired: "the vault (or agent key) has expired",
  recipient: "the merchant is not on the allowlist",
  per_tx_cap: "the amount exceeds the per-transaction cap (5 USDC)",
  daily_cap: "the amount exceeds the daily cap (20 USDC)",
  agent_not_authorized: "the agent key is not granted (or was revoked)",
  agent_expired: "the agent key has expired",
  agent_per_tx_cap: "the amount exceeds the agent's per-transaction cap",
  agent_daily_cap: "the amount exceeds the agent's daily cap",
};

function trySetStatus(text, kind) {
  const el = $("try-status");
  if (!el) return;
  el.textContent = text;
  el.className = "pay-status" + (kind ? " " + kind : "");
}

function trySetResult(html) {
  const el = $("try-result");
  if (el) el.innerHTML = html;
}

function trySetState(text) {
  const el = $("try-state");
  if (el) el.textContent = text;
}

// "HostError: Error(Contract, #6)" -> 6; null when the error is not a
// contract error (e.g. an RPC failure — the simulation itself could not run).
function tryContractErrorCode(errText) {
  const m = /Error\(Contract, #(\d+)\)/.exec(errText || "");
  return m ? Number(m[1]) : null;
}

// The REAL blocked reason, read from the simulation's contract events
// (stellar-sdk 17.5.0 returns them already decoded): a `blocked` event
// has topics ["blocked", "<reason>"], except the price guard, whose
// topics are ["blocked", "price"] and whose data is the reason symbol
// (unconfigured / missing / call_failed / nonpositive / stale /
// deviation / out_of_band). Returns null when no blocked event is
// present or readable — the caller then falls back to the error code.
function tryBlockedReason(sim) {
  try {
    for (const e of sim.events || []) {
      const ev = e.event;
      if (!ev || !ev.body || !ev.body.v0) continue;
      const typeName = ev.type && ev.type.name;
      if (typeName && typeName !== "contract") continue;
      const topics = ev.body.v0.topics || [];
      const sym = (t) => (t && typeof t.symbol === "string" ? t.symbol : null);
      if (sym(topics[0]) !== "blocked") continue;
      const second = sym(topics[1]);
      if (second === "price") {
        const data = ev.body.v0.data;
        return data && typeof data.symbol === "string" ? data.symbol : "price";
      }
      return second || null;
    }
  } catch (err) {
    // Fall through — the error code alone still says what blocked it.
  }
  return null;
}

// Live Reflector + RedStone USDC prices (same calls the contract's guard
// makes, read directly in the browser). Returns { reflector, redstone },
// each null when its call fails — a missing price is shown as missing,
// never invented.
async function tryProbeFeeds(source) {
  const asset = StellarSdk.xdr.ScVal.scvVec([
    StellarSdk.xdr.ScVal.scvSymbol("Other"),
    StellarSdk.xdr.ScVal.scvSymbol("USDC"),
  ]);
  let reflector = null;
  try {
    const aTx = await buildTx(source, REFLECTOR_EXT, "lastprice", [asset]);
    const aSim = await server.simulateTransaction(aTx);
    if (!aSim.error && aSim.result) {
      const r = StellarSdk.scValToNative(aSim.result.retval);
      reflector = { price14: r.price, timestamp: r.timestamp };
    }
  } catch (err) {
    reflector = null;
  }
  let redstone = null;
  try {
    const bTx = await buildTx(source, REDSTONE_ADAPTER, "read_price_data_for_feed", [
      StellarSdk.nativeToScVal("USDC", { type: "string" }),
    ]);
    const bSim = await server.simulateTransaction(bTx);
    if (!bSim.error && bSim.result) {
      const r = StellarSdk.scValToNative(bSim.result.retval);
      redstone = { price8: r.price, packageTsMs: r.package_timestamp };
    }
  } catch (err) {
    redstone = null;
  }
  return { reflector, redstone };
}

// Live vault state, re-read on every run: config, guard, spent_today,
// balance, agent key + agent spend (Vault #9 only), and both feed
// prices. All read-only simulations — no signing, no submission.
async function tryReadState(vault) {
  const source = vault.owner;
  const view = async (fn, args) => {
    const tx = await buildTx(source, vault.address, fn, args || []);
    const sim = await server.simulateTransaction(tx);
    if (sim.error) throw new Error(fn + " read failed: " + sim.error);
    return StellarSdk.scValToNative(sim.result.retval);
  };
  const config = await view("get_config");
  const guard = await view("get_guard");
  const spent = await view("get_spent_today");
  const balance = await view("get_balance");
  let agent = null;
  let agentSpent = null;
  if (vault.agent) {
    const key = await view("get_agent", [new StellarSdk.Address(vault.agent.address).toScVal()]);
    agent = key && typeof key === "object" ? key : null;
    agentSpent = await view("get_agent_spent_today", [new StellarSdk.Address(vault.agent.address).toScVal()]);
  }
  const feeds = await tryProbeFeeds(source);
  return { config, guard, spent, balance, agent, agentSpent, feeds };
}

// Read a vault's allowlist live (the contract's get_allowlist view).
// Used by app.js to render the Allowlist section per vault — never a
// hard-coded list. Returns an array of Stellar addresses (strings).
window.guardedReadAllowlist = async function (vaultAddress) {
  const v = vaults().find((x) => x.address === vaultAddress) || selectedVault();
  const source = v ? v.owner : vaultAddress;
  const tx = await buildTx(source, vaultAddress, "get_allowlist", []);
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error("get_allowlist read failed: " + sim.error);
  const list = StellarSdk.scValToNative(sim.result.retval);
  return Array.isArray(list) ? list : [];
};

function tryGuardSummary(state) {
  const now = Math.floor(Date.now() / 1000);
  const parts = [];
  const { reflector, redstone } = state.feeds;
  if (reflector) {
    const age = now - Number(reflector.timestamp);
    const price = Number(reflector.price14) / 1e14;
    const bound = Number(state.guard.max_staleness_a);
    parts.push(`Reflector $${price.toFixed(5)} (${age}s old, ${age <= bound ? "fresh" : "STALE"})`);
  } else {
    parts.push("Reflector price missing");
  }
  if (redstone) {
    const age = now - Math.floor(Number(redstone.packageTsMs) / 1000);
    const price = Number(redstone.price8) / 1e8;
    const bound = Number(state.guard.max_staleness_b);
    parts.push(`RedStone $${price.toFixed(5)} (${age}s old, ${age <= bound ? "fresh" : "STALE"})`);
  } else {
    parts.push("RedStone price missing");
  }
  if (reflector && redstone) {
    const a = reflector.price14 / 1000000n; // Reflector 14 dec -> 8 dec
    const b = redstone.price8;
    const mean = (a + b) / 2n;
    const dev = mean > 0n ? Number(((a > b ? a - b : b - a) * 10000n) / mean) : null;
    parts.push(`deviation ${dev} bps (max ${state.guard.max_deviation_bps})`);
  }
  const min = state.guard.min_price;
  const max = state.guard.max_price;
  if (min !== undefined && max !== undefined && BigInt(min) > 0n && BigInt(max) > 0n) {
    parts.push(`band $${(Number(min) / 1e8).toFixed(2)}–$${(Number(max) / 1e8).toFixed(2)}`);
  }
  return parts.join(" · ");
}

function tryStateLine(state) {
  const spentUsdc = Number(state.spent) / 1e7;
  const dailyCap = Number(state.config.daily_cap) / 1e7;
  const balanceUsdc = Number(state.balance) / 1e7;
  let line =
    `Live: vault ${balanceUsdc.toFixed(2)} USDC · spent today ${spentUsdc.toFixed(2)} / ${dailyCap.toFixed(2)} USDC ` +
    `(${(dailyCap - spentUsdc).toFixed(2)} left) · per-tx cap ${(Number(state.config.per_tx_cap) / 1e7).toFixed(2)} USDC`;
  if (state.agent) {
    const aSpent = Number(state.agentSpent) / 1e7;
    const aCap = Number(state.agent.daily_cap) / 1e7;
    line += ` · agent spent ${aSpent.toFixed(2)} / ${aCap.toFixed(2)} USDC`;
  }
  return line;
}

function tryVerdict(sim, label, state, vault) {
  const guardLine = tryGuardSummary(state);
  const stateLine = tryStateLine(state);
  const footer =
    "Simulation only — nothing was signed or submitted. The simulation was built exactly as a real pay " +
    "would be (same vault, same source account), only the signature and submission were skipped.";
  if (!sim.error) {
    return {
      ok: true,
      headline: `Would pass — ${label} on ${vault.label} satisfies the guard and the caps (simulation only).`,
      detail:
        `<strong>Guard at this moment:</strong> ${guardLine}<br>` +
        `<strong>Vault at this moment:</strong> ${stateLine}<br>${footer}`,
    };
  }
  const code = tryContractErrorCode(sim.error);
  const reason = tryBlockedReason(sim);
  const reasonText = reason && TRY_REASON_WORDS[reason] ? TRY_REASON_WORDS[reason] : null;
  const codeText = code !== null && TRY_ERROR_WORDS[code] ? TRY_ERROR_WORDS[code] : null;
  let headline;
  if (code !== null) {
    headline = `Would be blocked — ${label}: ${reasonText || codeText || "the contract reverted"} (Error #${code}).`;
  } else {
    headline = `Simulation failed — ${label}: ${sim.error}`;
  }
  return {
    ok: false,
    headline,
    detail:
      `<strong>Guard at this moment:</strong> ${guardLine}<br>` +
      `<strong>Vault at this moment:</strong> ${stateLine}<br>${footer}`,
  };
}

function setTryButtonsDisabled(disabled) {
  document.querySelectorAll("[data-try-scenario]").forEach((btn) => {
    btn.disabled = disabled;
  });
}

async function tryScenario(scenario) {
  const v = selectedVault();
  if (!v) return;
  setTryButtonsDisabled(true);
  trySetStatus("Reading live vault state and prices…");
  trySetResult("");
  try {
    const state = await tryReadState(v);
    trySetState(tryStateLine(state));
    let fn;
    let args;
    let source;
    let label;
    if (scenario === "agent1") {
      if (!v.agent) throw new Error("This vault has no agent key.");
      source = v.agent.address;
      fn = "agent_pay";
      args = [
        new StellarSdk.Address(source).toScVal(),
        new StellarSdk.Address(MERCHANT).toScVal(),
        StellarSdk.nativeToScVal(10000000, { type: "i128" }),
      ];
      label = "Agent pay $1";
    } else {
      source = v.owner;
      fn = "pay";
      const units = TRY_AMOUNTS[scenario];
      if (units === undefined) throw new Error("Unknown scenario: " + scenario);
      args = [
        new StellarSdk.Address(MERCHANT).toScVal(),
        StellarSdk.nativeToScVal(units, { type: "i128" }),
      ];
      label = "Pay $" + (units / 1e7);
    }
    trySetStatus(`Simulating ${label} on ${v.label}… (nothing signed or submitted)`);
    // Simulation only: the invocation is built with the account that
    // would sign it (owner for pay, agent for agent_pay) as the source,
    // simulated, and never assembled, signed, or submitted.
    const tx = await buildTx(source, v.address, fn, args);
    const sim = await server.simulateTransaction(tx);
    const verdict = tryVerdict(sim, label, state, v);
    trySetStatus(verdict.headline, verdict.ok ? "ok" : "error");
    trySetResult(verdict.detail);
  } catch (err) {
    trySetStatus("Simulation could not run: " + (err && err.message ? err.message : err), "error");
  } finally {
    setTryButtonsDisabled(false);
  }
}

// Vault change: the agent scenario only exists on vaults with a
// registered agent key (Vault #9); clear the old verdict.
function resetTryState() {
  const v = selectedVault();
  const agentBtn = $("try-agent-btn");
  if (agentBtn) agentBtn.hidden = !v || !v.agent;
  trySetStatus("Pick a scenario — the guard is simulated live, nothing is signed.");
  trySetResult("");
  trySetState("Pick a scenario below — the vault state and prices are re-read live first.");
}

// Set up Vault #2 (owner only): init + set_guard + add_recipient, each
// simulated first, then signed in Varial Wallet and submitted. Three separate
// signatures — Varial Wallet asks once per transaction.
async function initializeVault() {
  const initBtn = $("init-btn");
  const payBtn = $("pay-btn");
  const v = selectedVault();
  initBtn.disabled = true;
  setResult("");
  try {
    const addr = await getAddress();
    if (addr.error || !addr.address || !v || addr.address !== v.owner) {
      setStatus("Vault setup requires the vault owner's Varial Wallet account — connect as the owner first.", "error");
      initBtn.disabled = false;
      return;
    }
    const address = addr.address;
    try {
      await requireTestnet();
    } catch (err) {
      setStatus(err.message, "error");
      initBtn.disabled = false;
      return;
    }
    const expiry = Math.floor(Date.now() / 1000) + 365 * 86400;
    const steps = [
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
      {
        label: "add_recipient (merchant)",
        fn: "add_recipient",
        args: [new StellarSdk.Address(MERCHANT).toScVal()],
      },
    ];
    const hashes = [];
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      setStatus(`Setup step ${i + 1}/3: ${step.label} — simulating…`);
      const tx = await buildTx(address, v.address, step.fn, step.args);
      const sim = await simulateOrThrow(tx, `Setup step ${i + 1} (${step.fn})`);
      // Assemble before signing — see the note in pay(): a raw tx gets a
      // hash from the RPC but can never be included (no footprint/fee).
      const readyTx = StellarSdk.rpc.assembleTransaction(tx, sim).build();
      setStatus(`Setup step ${i + 1}/3: ${step.label} — approve in Varial Wallet…`);
      const hash = await signAndSubmit(readyTx, address, `Setup step ${i + 1} (${step.fn})`);
      const confirmed = await waitForTx(hash);
      hashes.push({ label: step.fn, hash, ledger: confirmed.ledger });
    }
    setStatus(`${v.label} is set up — guard live, merchant allowlisted. You can now pay.`, "ok");
    if (window.guardedRefreshActivity) window.guardedRefreshActivity();
    setResult(
      hashes
        .map(
          (h) =>
            `${h.label}: <a href="${EXPLORER}${h.hash}" target="_blank" rel="noopener">${h.hash.slice(0, 12)}…${h.hash.slice(-6)} ↗</a> · ledger ${h.ledger}`
        )
        .join("<br>")
    );
    initBtn.hidden = true;
    payBtn.disabled = false;
    if (window.guardedRefresh) window.guardedRefresh();
  } catch (err) {
    setStatus("Vault setup failed: " + (err && err.message ? err.message : err), "error");
    initBtn.disabled = false;
  }
}

// Add a recipient to the selected vault's allowlist (owner only).
// The owner types the address and a note (keterangan) in the Allowlist
// section; the call is simulated first, then signed in Varial Wallet.
// The note is kept in this browser only (app.js reads it by vault +
// recipient when rendering the allowlist) — the chain stores the
// address, never the note. A new vault starts with an EMPTY allowlist:
// nothing is added for the user, and nothing is carried over from
// another vault (Will, 21 Dec 2026).
async function addRecipient(e) {
  if (e) e.preventDefault();
  const btn = $("add-recipient-btn");
  const statusEl = $("add-recipient-status");
  const setAddStatus = (text, kind) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = "pay-status" + (kind ? " " + kind : "");
  };
  const v = selectedVault();
  if (!v) {
    setAddStatus("No vault selected — create your first vault below first.", "error");
    return;
  }
  const address = ($("add-recipient-address").value || "").trim();
  const note = ($("add-recipient-note").value || "").trim();
  if (!address) {
    setAddStatus("Enter the recipient's address first.", "error");
    return;
  }
  if (!note) {
    setAddStatus("Add a note first — every recipient needs a note.", "error");
    return;
  }
  let valid = false;
  try {
    valid =
      StellarSdk.StrKey.isValidEd25519PublicKey(address) ||
      StellarSdk.StrKey.isValidContract(address);
  } catch (err) {
    valid = false;
  }
  if (!valid) {
    setAddStatus("That is not a valid Stellar address (it must start with G… or C…).", "error");
    return;
  }
  // Already on this vault's allowlist (as rendered live above): adding
  // again would sign and pay gas for a no-op that reports success.
  if (lastAllowlist !== null && lastAllowlist.indexOf(address) !== -1) {
    setAddStatus("That address is already on this vault's allowlist — nothing was added.", "error");
    return;
  }
  btn.disabled = true;
  setAddStatus("");
  try {
    const addr = await getAddress();
    if (addr.error || !addr.address || addr.address !== v.owner) {
      setAddStatus(
        "Adding a recipient needs the vault owner's Varial Wallet account — connect as the owner first (Connect Varial Wallet in the Pay section).",
        "error"
      );
      return;
    }
    try {
      await requireTestnet();
    } catch (err) {
      setAddStatus(err.message, "error");
      return;
    }
    setAddStatus("Building the add-recipient transaction…");
    const tx = await buildTx(addr.address, v.address, "add_recipient", [
      new StellarSdk.Address(address).toScVal(),
    ]);
    setAddStatus("Simulating (the call is checked before anything is signed)…");
    const sim = await simulateOrThrow(tx, "add_recipient");
    const readyTx = StellarSdk.rpc.assembleTransaction(tx, sim).build();
    setAddStatus("Approve the transaction in Varial Wallet…");
    const hash = await signAndSubmit(readyTx, addr.address, "add_recipient");
    setAddStatus("Submitted — waiting for confirmation…");
    const confirmed = await waitForTx(hash);
    try {
      localStorage.setItem("guard-orbit-recipient-note:" + v.address + ":" + address, note);
    } catch (err) {
      // The recipient is on-chain either way; only the note is lost.
    }
    setAddStatus(
      `Recipient added — ${note} (${short(address)}), ledger ${confirmed.ledger}. The allowlist above is re-read live.`,
      "ok"
    );
    const addrInput = $("add-recipient-address");
    const noteInput = $("add-recipient-note");
    if (addrInput) addrInput.value = "";
    if (noteInput) noteInput.value = "";
    if (window.guardedRefresh) window.guardedRefresh();
    if (window.guardedRefreshAllowlist) window.guardedRefreshAllowlist();
    if (window.guardedRefreshActivity) window.guardedRefreshActivity();
    // The vault now has a recipient: revive the Pay button for the owner.
    if (connectedAsOwner) {
      const payBtn = $("pay-btn");
      if (payBtn) payBtn.disabled = false;
    }
  } catch (err) {
    setAddStatus("Add recipient failed: " + (err && err.message ? err.message : err), "error");
  } finally {
    btn.disabled = false;
  }
}

// Remove a recipient from the selected vault's allowlist (owner only).
// Mirrors addRecipient: simulated first, signed in Varial Wallet. The
// stored note for that recipient is deleted with it, so a later re-add
// starts with a fresh note.
async function removeRecipient(recipient) {
  const statusEl = $("add-recipient-status");
  const setAddStatus = (text, kind) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = "pay-status" + (kind ? " " + kind : "");
  };
  const v = selectedVault();
  if (!v) {
    setAddStatus("No vault selected.", "error");
    return;
  }
  let valid = false;
  try {
    valid =
      StellarSdk.StrKey.isValidEd25519PublicKey(recipient) ||
      StellarSdk.StrKey.isValidContract(recipient);
  } catch (err) {
    valid = false;
  }
  if (!valid) {
    setAddStatus("That recipient address is not a valid Stellar address.", "error");
    return;
  }
  // Not on this vault's allowlist (as rendered live above): removing
  // would sign and pay gas for a no-op that reports success.
  if (lastAllowlist !== null && lastAllowlist.indexOf(recipient) === -1) {
    setAddStatus("That address is not on this vault's allowlist — nothing was removed.", "error");
    return;
  }
  var note = "";
  try {
    note = localStorage.getItem("guard-orbit-recipient-note:" + v.address + ":" + recipient) || "";
  } catch (err) {
    note = "";
  }
  const label = note || (recipient === MERCHANT ? "Merchant" : short(recipient));
  setAddStatus("");
  try {
    const addr = await getAddress();
    if (addr.error || !addr.address || addr.address !== v.owner) {
      setAddStatus(
        "Removing a recipient needs the vault owner's Varial Wallet account — connect as the owner first (Connect Varial Wallet in the Pay section).",
        "error"
      );
      return;
    }
    try {
      await requireTestnet();
    } catch (err) {
      setAddStatus(err.message, "error");
      return;
    }
    setAddStatus("Building the remove-recipient transaction…");
    const tx = await buildTx(addr.address, v.address, "remove_recipient", [
      new StellarSdk.Address(recipient).toScVal(),
    ]);
    setAddStatus("Simulating (the call is checked before anything is signed)…");
    const sim = await simulateOrThrow(tx, "remove_recipient");
    const readyTx = StellarSdk.rpc.assembleTransaction(tx, sim).build();
    setAddStatus("Approve the transaction in Varial Wallet…");
    const hash = await signAndSubmit(readyTx, addr.address, "remove_recipient");
    setAddStatus("Submitted — waiting for confirmation…");
    const confirmed = await waitForTx(hash);
    try {
      localStorage.removeItem("guard-orbit-recipient-note:" + v.address + ":" + recipient);
    } catch (err) {
      // The recipient is off-chain either way; only the note may linger.
    }
    setAddStatus(
      `Recipient removed — ${label} (${short(recipient)}), ledger ${confirmed.ledger}. The allowlist above is re-read live.`,
      "ok"
    );
    if (window.guardedRefresh) window.guardedRefresh();
    if (window.guardedRefreshAllowlist) window.guardedRefreshAllowlist();
    if (window.guardedRefreshActivity) window.guardedRefreshActivity();
  } catch (err) {
    setAddStatus("Remove recipient failed: " + (err && err.message ? err.message : err), "error");
  }
}
window.guardedRemoveRecipient = removeRecipient;

// Whether the selected vault's allowlist was empty the last time it
// rendered (null = not rendered yet). The listener below only acts on
// a CHANGE, so a re-render never overwrites the Pay status line.
let lastAllowlistEmpty = null;
// The recipient addresses from the last rendered allowlist (null =
// never rendered yet). addRecipient/removeRecipient check this BEFORE
// building any transaction, so an already-listed add or a not-listed
// remove never reaches Varial Wallet or pays gas for a no-op (website
// fix #4, 25 Dec 2026). A null list means "unknown" — the old path
// runs (the contract itself reports success for the no-op).
let lastAllowlist = null;
function onAllowlistChange(ev) {
  const recipients = (ev.detail && ev.detail.recipients) || [];
  lastAllowlist = recipients.slice();
  const empty = recipients.length === 0;
  if (lastAllowlistEmpty === empty) return;
  lastAllowlistEmpty = empty;
  if (!connectedAsOwner) return;
  const payBtn = $("pay-btn");
  if (!payBtn) return;
  if (empty) {
    payBtn.disabled = true;
    setStatus("This vault has no recipients yet — add one in the Allowlist below first.", "error");
  } else {
    payBtn.disabled = false;
    setStatus("Ready to pay " + selectedPayLabel() + " to " + selectedRecipientLabel() + ".", "ok");
  }
}

function resetPayState() {
  const connectBtn = $("connect-btn");
  const payBtn = $("pay-btn");
  const initBtn = $("init-btn");
  if (connectBtn) {
    connectBtn.textContent = "Connect Varial Wallet";
    connectBtn.disabled = false;
  }
  if (payBtn) payBtn.disabled = true;
  if (initBtn) {
    initBtn.hidden = true;
    initBtn.disabled = true;
  }
  connectedAsOwner = false;
  lastAllowlistEmpty = null;
  lastAllowlist = null;
  setOwnerNote();
  setResult("");
  setStatus(selectedVault() ? "Connect Varial Wallet to try a live testnet pay." : "No vault yet — create your first vault below (Create your own vault).");
  refreshPayButton();
}

function init() {
  const connectBtn = $("connect-btn");
  const payBtn = $("pay-btn");
  const initBtn = $("init-btn");
  // Always wire the buttons — even with no vault yet. The handlers fail
  // closed on a null selection (connect/pay), and the vault-change
  // listeners below revive everything once a vault is created, with no
  // reload needed.
  if (!connectBtn || !payBtn) return;
  connectBtn.addEventListener("click", connect);
  payBtn.addEventListener("click", pay);
  if (initBtn) initBtn.addEventListener("click", initializeVault);
  const addForm = $("add-recipient-form");
  if (addForm) addForm.addEventListener("submit", addRecipient);
  const depForm = $("deposit-form");
  if (depForm) depForm.addEventListener("submit", deposit);
  window.addEventListener("guarded-allowlist-change", onAllowlistChange);
  document.querySelectorAll("[data-pay-amount]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-pay-amount]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedPayUsdc = Number(btn.getAttribute("data-pay-amount"));
      refreshPayButton();
      // Switching amounts must revive the Pay button when the owner is
      // connected (it was left disabled after a successful pay before
      // this fix) and clear the stale success message from the last pay.
      if (connectedAsOwner) {
        payBtn.disabled = false;
        setStatus("Ready to pay " + selectedPayLabel() + " to " + selectedRecipientLabel() + ".", "ok");
      }
    });
  });
  refreshPayButton();
  document.querySelectorAll("[data-vault-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (window.guardedSelectVault) window.guardedSelectVault(btn.getAttribute("data-vault-pick"));
      resetPayState();
    });
  });
  window.addEventListener("guarded-vault-change", resetPayState);
  document.querySelectorAll("[data-try-scenario]").forEach((btn) => {
    btn.addEventListener("click", () => tryScenario(btn.getAttribute("data-try-scenario")));
  });
  window.addEventListener("guarded-vault-change", resetTryState);
  resetTryState();
  setOwnerNote();
  // Varial Wallet presence is only known once the extension answers; the
  // Connect button handles the absent case with a plain message.
  window.__guardedPayReady = true;
  // Try to restore the connection silently (no popup) if Varial Wallet
  // already granted this site access — see trySilentReconnect.
  trySilentReconnect();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
