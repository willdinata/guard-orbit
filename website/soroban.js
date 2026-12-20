/* Pay from Vault #7 with Freighter (Stellar testnet) — Guarded Wallet.
 *
 * HONEST DESIGN — read this before changing anything:
 * - The vault's `pay` requires the OWNER's signature (the contract calls
 *   `owner.require_auth()`). A random visitor's Freighter address CANNOT
 *   pay from this vault: the transaction would fail auth. So this flow is
 *   for the vault owner only. Anyone else sees exactly why, in plain words.
 * - The pay is a real Soroban contract invocation, built with
 *   @stellar/stellar-sdk, simulated first, signed in Freighter (the key
 *   never leaves the extension), and submitted to Soroban testnet RPC.
 *   The result is the real tx hash (or the real revert/auth error) — a
 *   blocked pay is shown as blocked, never as a success.
 * - Fixed demo amount: 0.01 USDC to the allowlisted merchant.
 * - What was verified, and what was NOT: the transaction construction +
 *   simulation path was proven in Node with the same SDK calls
 *   (tx builds, simulate returns no error, ledger 6355093). The Freighter
 *   extension handshake itself (isConnected / requestAccess /
 *   signTransaction) could NOT be tested in this VM — no extension exists
 *   there — so try it in a real browser with Freighter installed. When
 *   Freighter is absent, the page says so plainly and never shows a fake
 *   pay button.
 *
 * @stellar/freighter-api@6.0.2 is deprecated upstream in favour of
 * @stellar/varial-sdk (bug fixes continue). Pinned here because its API
 * is the documented one; revisit if it stops working.
 */
import * as StellarSdk from "https://esm.sh/@stellar/stellar-sdk@17.5.0";
import {
  isConnected,
  requestAccess,
  getAddress,
  getNetwork,
  signTransaction,
} from "https://esm.sh/@stellar/freighter-api@6.0.2";

const RPC_URL = "https://soroban-testnet.stellar.org";
const VAULT = "CDGSYZ72HPEUFCJH2W7FWUN4K3S4YZXTUG6YZ2NF4YQVRH5FHOQYVVOP";
const OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3";
const MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX";
const PAY_UNITS = 100000; // 0.01 USDC
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

const $ = (id) => document.getElementById(id);
const server = new StellarSdk.rpc.Server(RPC_URL);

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

function short(addr) {
  return addr ? addr.slice(0, 4) + "…" + addr.slice(-4) : addr;
}

async function buildPayTx(sourceAddress) {
  const account = await server.getAccount(sourceAddress);
  return new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: StellarSdk.Networks.TESTNET,
  })
    .addOperation(
      StellarSdk.Operation.invokeContractFunction({
        contract: VAULT,
        function: "pay",
        args: [
          new StellarSdk.Address(MERCHANT).toScVal(),
          StellarSdk.nativeToScVal(PAY_UNITS, { type: "i128" }),
        ],
      })
    )
    .setTimeout(300)
    .build();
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

async function connect() {
  const connectBtn = $("connect-btn");
  const payBtn = $("pay-btn");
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
    const address = access.address;
    let net = await getNetwork().catch(() => ({}));
    const netName = net.network || "";
    const netPass = net.networkPassphrase || "";
    if (
      netName &&
      !/testnet/i.test(netName) &&
      netPass !== StellarSdk.Networks.TESTNET
    ) {
      setStatus(
        `Freighter is on "${netName}" — switch it to Stellar Testnet to pay from this vault.`,
        "error"
      );
      return;
    }
    if (address !== OWNER) {
      setStatus(
        `Connected as ${short(address)}. This vault only pays when its owner signs ` +
          `(the contract requires the owner's signature), so a pay from ${short(address)} would fail auth. ` +
          `Connect Freighter with the owner's key to try a live 0.01 USDC testnet pay.`,
        "error"
      );
      connectBtn.textContent = "Connected: " + short(address);
      connectBtn.disabled = true;
      return;
    }
    connectBtn.textContent = "Connected: " + short(address) + " (owner)";
    connectBtn.disabled = true;
    payBtn.disabled = false;
    setStatus("Connected as the vault owner. Ready to pay 0.01 USDC to the merchant.", "ok");
  } catch (err) {
    setStatus("Could not talk to Freighter: " + (err && err.message ? err.message : err), "error");
  }
}

async function pay() {
  const payBtn = $("pay-btn");
  payBtn.disabled = true;
  setResult("");
  try {
    const addr = await getAddress();
    if (addr.error || !addr.address || addr.address !== OWNER) {
      setStatus("Pay requires the owner's Freighter account — reconnect as the owner.", "error");
      payBtn.disabled = false;
      return;
    }
    setStatus("Building the vault pay transaction…");
    const tx = await buildPayTx(addr.address);
    setStatus("Simulating (the guard + policy are checked before anything is signed)…");
    const sim = await server.simulateTransaction(tx);
    if (sim.error) {
      setStatus("Simulation failed — nothing was signed or submitted: " + sim.error, "error");
      payBtn.disabled = false;
      return;
    }
    setStatus("Approve the transaction in Freighter…");
    const signed = await signTransaction(tx.toXDR(), {
      networkPassphrase: StellarSdk.Networks.TESTNET,
      address: addr.address,
    });
    if (signed.error || !signed.signedTxXdr) {
      setStatus("Freighter did not sign: " + (signed.error || "no signed transaction returned"), "error");
      payBtn.disabled = false;
      return;
    }
    setStatus("Submitting to Stellar testnet…");
    const built = StellarSdk.TransactionBuilder.fromXDR(signed.signedTxXdr, StellarSdk.Networks.TESTNET);
    const sent = await server.sendTransaction(built);
    if (sent.error) {
      setStatus("Submission failed: " + JSON.stringify(sent.error), "error");
      payBtn.disabled = false;
      return;
    }
    const hash = sent.hash;
    setStatus("Submitted — waiting for confirmation…");
    const confirmed = await waitForTx(hash);
    setStatus("Paid 0.01 USDC to the merchant. Vault balance updated below.", "ok");
    setResult(
      `Tx: <a href="${EXPLORER}${hash}" target="_blank" rel="noopener">${hash.slice(0, 12)}…${hash.slice(-6)} ↗</a> · ledger ${confirmed.ledger}`
    );
    document.getElementById("refresh-btn")?.click();
  } catch (err) {
    setStatus("Pay failed: " + (err && err.message ? err.message : err), "error");
    payBtn.disabled = false;
  }
}

function init() {
  const connectBtn = $("connect-btn");
  const payBtn = $("pay-btn");
  if (!connectBtn || !payBtn) return;
  connectBtn.addEventListener("click", connect);
  payBtn.addEventListener("click", pay);
  // Freighter presence is only known once the extension answers; the
  // Connect button handles the absent case with a plain message.
  window.__guardedPayReady = true;
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
