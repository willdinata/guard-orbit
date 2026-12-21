/* Pay from a Guarded Wallet vault with Freighter (Stellar testnet).
 *
 * HONEST DESIGN — read this before changing anything:
 * - A vault's `pay` requires the OWNER's signature (the contract calls
 *   `owner.require_auth()`). A random visitor's Freighter address CANNOT
 *   pay from a vault: the transaction would fail auth. So this flow is
 *   for the selected vault's owner only. Anyone else sees exactly why,
 *   in plain words.
 * - The pay is a real Soroban contract invocation, built with
 *   @stellar/stellar-sdk, simulated first, signed in Freighter (the key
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
 *   in Freighter. Until he does, Vault #2 cannot pay at all: its guard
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
 * - NETWORK CHECK IS FAIL-CLOSED (fixed 21 Dec 2026): Freighter must
 *   provably report Stellar Testnet before any signing. The old check
 *   passed silently when getNetwork() errored or returned nothing (mobile
 *   Varial), so Connect succeeded as owner on Mainnet and the signing
 *   popup then refused with "insufficient funds for fee" — the account
 *   does not exist on Mainnet. Signing also times out after 120s now,
 *   instead of waiting on "approve in Freighter…" forever.
 * - What was verified, and what was NOT: the tx-construction +
 *   simulation path was proven in Node with the same SDK calls
 *   (tx builds, simulate returns no error, ledger 6355093 for Vault #7;
 *   Vault #2 init simulation passes with source=Will, auth
 *   source_account; the same init simulated from the deployer returns
 *   an auth entry for Will's address — the deployer cannot init it).
 *   The Freighter extension handshake itself (isConnected /
 *   requestAccess / signTransaction) could NOT be tested in this VM —
 *   no extension exists there — so try it in a real browser with
 *   Freighter installed. When Freighter is absent, the page says so
 *   plainly and never shows a fake pay button.
 *
 * @stellar/freighter-api@6.0.2 is deprecated upstream in favour of
 * @stellar/varial-sdk (bug fixes continue). Pinned here because its API
 * is the documented one; revisit if it stops working.
 */
import * as StellarSdk from "@stellar/stellar-sdk";
import {
  isConnected,
  requestAccess,
  getAddress,
  getNetwork,
  signTransaction,
} from "@stellar/freighter-api";

const RPC_URL = "https://soroban-testnet.stellar.org";
const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX";
const REFLECTOR_EXT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const REDSTONE_ADAPTER = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3";
const PAY_AMOUNTS = { 1: 10000000, 3: 30000000, 5: 50000000 }; // USDC, 7 decimals
let selectedPayUsdc = 1; // default $1
// True once Freighter is connected as the selected vault's owner (set by
// finishConnect, cleared by resetPayState). The amount buttons use it to
// decide whether switching amounts may re-enable the Pay button.
let connectedAsOwner = false;
function selectedPayUnits() {
  return PAY_AMOUNTS[selectedPayUsdc];
}
function selectedPayLabel() {
  return "$" + selectedPayUsdc + " USDC";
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
// and this module share one source of truth. Default: Vault #2 (Will's).
function vaults() {
  return window.GUARDED_VAULTS || [];
}
function selectedVault() {
  const list = vaults();
  const id = window.guardedSelectedVaultId || "vault2";
  return list.find((v) => v.id === id) || list[0] || null;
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
    v.label + ", owner " + v.ownerShort + ". No Freighter? " +
    '<a href="https://www.freighter.app/" target="_blank" rel="noopener">Install Freighter ↗</a> ' +
    "and switch it to Stellar Testnet.";
}

function short(addr) {
  return addr ? addr.slice(0, 4) + "…" + addr.slice(-4) : addr;
}

// Fail-closed network check: Freighter must provably be on Stellar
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
      "Could not read Freighter's network (" +
        (err && err.message ? err.message : err) +
        ") — make sure Freighter is unlocked and on Stellar Testnet, then retry."
    );
  }
  if (net.error) {
    throw new Error(
      "Could not read Freighter's network (" +
        net.error +
        ") — make sure Freighter is unlocked and on Stellar Testnet, then retry."
    );
  }
  const netName = net.network || "";
  const netPass = net.networkPassphrase || "";
  if (netPass === StellarSdk.Networks.TESTNET || /testnet/i.test(netName)) {
    return netName || "Testnet";
  }
  if (!netName && !netPass) {
    throw new Error(
      "Freighter did not report a network — cannot confirm it is on Stellar Testnet. Unlock Freighter, switch it to Testnet, reconnect, and retry."
    );
  }
  throw new Error(
    `Freighter is on "${netName}" — switch it to Stellar Testnet to pay from this vault.`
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
    throw new Error(what + " simulation failed — nothing was signed or submitted: " + sim.error);
  }
  return sim;
}

async function signAndSubmit(tx, address, what) {
  // Freighter's popup can sit unanswered forever (seen on mobile Varial:
  // the page stuck on "approve in Freighter…" with no error). Time out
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
              "Freighter did not answer within 120s — check the Freighter popup (it may be behind this tab), make sure Freighter is on Stellar Testnet, then retry."
            )
          ),
        120000
      )
    ),
  ]);
  if (signed.error || !signed.signedTxXdr) {
    throw new Error("Freighter did not sign " + what + ": " + (signed.error || "no signed transaction returned"));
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
  setResult("");
  try {
    const conn = await isConnected();
    if (conn.error || !conn.isConnected) {
      setStatus(
        "Freighter is not installed in this browser — install it to try a testnet pay.",
        "error"
      );
      return;
    }
    setStatus("Requesting access in Freighter…");
    const access = await requestAccess();
    if (access.error || !access.address) {
      setStatus("Freighter access was not granted: " + (access.error || "no address returned"), "error");
      return;
    }
    await finishConnect(access.address);
  } catch (err) {
    setStatus("Could not talk to Freighter: " + (err && err.message ? err.message : err), "error");
  }
}

// Silent reconnect on page load: if Freighter already granted this site
// access, getAddress() returns the address WITHOUT a popup, so a refresh
// does not ask again. If it fails (never granted, Freighter locked, or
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
        `Connect Freighter with the owner's key to try a live testnet pay.`,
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
  setStatus(`Connected as the vault owner on Stellar Testnet (Freighter: ${netLabel}). Ready to pay ${selectedPayLabel()} to the merchant.`, "ok");
}

async function pay() {
  const payBtn = $("pay-btn");
  const v = selectedVault();
  payBtn.disabled = true;
  setResult("");
  try {
    const addr = await getAddress();
    if (addr.error || !addr.address || !v || addr.address !== v.owner) {
      setStatus("Pay requires the selected vault owner's Freighter account — reconnect as the owner.", "error");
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
    const tx = await buildTx(addr.address, v.address, "pay", [
      new StellarSdk.Address(MERCHANT).toScVal(),
      StellarSdk.nativeToScVal(selectedPayUnits(), { type: "i128" }),
    ]);
    setStatus("Simulating (the guard + policy are checked before anything is signed)…");
    const sim = await simulateOrThrow(tx, "Pay");
    // Assemble the simulated transaction (footprint + resource fee +
    // auths) BEFORE signing. Signing the raw tx skips this: the RPC
    // returns a hash but the transaction can never be included — seen
    // 21 Dec 2026 as "submitted but not confirmed within 60s".
    const readyTx = StellarSdk.rpc.assembleTransaction(tx, sim).build();
    setStatus("Approve the transaction in Freighter…");
    const hash = await signAndSubmit(readyTx, addr.address, "Pay");
    setStatus("Submitted — waiting for confirmation…");
    const confirmed = await waitForTx(hash);
    setStatus("Paid " + selectedPayLabel() + " to the merchant. Vault balance updated above — tap Refresh if it still shows the old number.", "ok");
    setResult(
      `Tx: <a href="${EXPLORER}${hash}" target="_blank" rel="noopener">${hash.slice(0, 12)}…${hash.slice(-6)} ↗</a> · ledger ${confirmed.ledger}`
    );
    if (window.guardedRefresh) window.guardedRefresh();
    // Show the new pay in Activity instantly; the live feed re-fetch
    // behind it confirms the entry against Horizon.
    if (window.guardedAddActivity) window.guardedAddActivity(v.id, { kind: "out", label: "Pay " + selectedPayLabel() + " — via Freighter", sub: "Ledger " + confirmed.ledger, amount: "−" + selectedPayUsdc.toFixed(2) + " USDC", hash: hash });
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

// Set up Vault #2 (owner only): init + set_guard + add_recipient, each
// simulated first, then signed in Freighter and submitted. Three separate
// signatures — Freighter asks once per transaction.
async function initializeVault() {
  const initBtn = $("init-btn");
  const payBtn = $("pay-btn");
  const v = selectedVault();
  initBtn.disabled = true;
  setResult("");
  try {
    const addr = await getAddress();
    if (addr.error || !addr.address || !v || addr.address !== v.owner) {
      setStatus("Vault setup requires the vault owner's Freighter account — connect as the owner first.", "error");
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
      setStatus(`Setup step ${i + 1}/3: ${step.label} — approve in Freighter…`);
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

function resetPayState() {
  const connectBtn = $("connect-btn");
  const payBtn = $("pay-btn");
  const initBtn = $("init-btn");
  if (connectBtn) {
    connectBtn.textContent = "Connect Freighter";
    connectBtn.disabled = false;
  }
  if (payBtn) payBtn.disabled = true;
  if (initBtn) {
    initBtn.hidden = true;
    initBtn.disabled = true;
  }
  connectedAsOwner = false;
  setOwnerNote();
  setResult("");
  setStatus("Connect Freighter to try a live testnet pay.");
  refreshPayButton();
}

function init() {
  const connectBtn = $("connect-btn");
  const payBtn = $("pay-btn");
  const initBtn = $("init-btn");
  if (!connectBtn || !payBtn || !selectedVault()) return;
  connectBtn.addEventListener("click", connect);
  payBtn.addEventListener("click", pay);
  if (initBtn) initBtn.addEventListener("click", initializeVault);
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
        setStatus("Ready to pay " + selectedPayLabel() + " to the merchant.", "ok");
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
  setOwnerNote();
  // Freighter presence is only known once the extension answers; the
  // Connect button handles the absent case with a plain message.
  window.__guardedPayReady = true;
  // Try to restore the connection silently (no popup) if Freighter
  // already granted this site access — see trySilentReconnect.
  trySilentReconnect();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
