/**
 * GIWA Sepolia token launches + bonding-curve trades through the Ammora SDK.
 *
 * Testnet only (chain 91342). The agent creates a token from an enabled Ammora // chain-copy-allow: GIWA Sepolia is a testnet by definition
 * launch Config, then buys or sells it on that launch's V4 curve with WETH.
 * Every write is signed locally by the dedicated GIWA key and sent as an
 * ordinary GIWA transaction; gas is GIWA Sepolia faucet ETH (no real value).
 *
 * Writes run every no-funds check first (Config, curve state, quote, plan,
 * balances incl. a gas reserve). Once the first transaction is broadcast, every
 * hash is tracked and a later failure is raised as GiwaTxError carrying them, so
 * a caller never reports "failed" for something that went on-chain.
 *
 * The SDK and viem are loaded lazily so the other Q402 tools never pay for them.
 *
 * Signer: Q402_GIWA_PRIVATE_KEY only (no fallback to the Agent Wallet or EOA key).
 * Launch Config: Q402_GIWA_LAUNCH_CONFIG_ID (default 21, an enabled WETH Config).
 */

import type { Address, Hex, LocalAccount, PublicClient, TransactionReceipt, WalletClient } from "viem";
import { ENV } from "../config.js";

export const GIWA = {
  chainId: 91342,
  name: "GIWA Sepolia",
  rpcUrl: "https://sepolia-rpc.giwa.io",
  explorer: "https://sepolia-explorer.giwa.io",
} as const;

const DEFAULT_LAUNCH_CONFIG_ID = 21n;
export const FIRST_BUY_SLIPPAGE_BPS = 300;
const WETH: Address = "0x4200000000000000000000000000000000000006";
const PRIVATE_KEY_RE = /^(0x)?[0-9a-fA-F]{64}$/;
/** Per-transaction gas allowance used for the pre-flight ETH check (launch ~1.4M, swap less). */
const GAS_PER_TX = 2_500_000n;
/** Flat buffer for the OP-stack L1 data fee on top of L2 gas. */
const L1_FEE_BUFFER_WEI = 20_000_000_000_000n; // 0.00002 ETH
/** Backoff 1s, 2s, 4s, 8s, 16s on the public RPC's rate limit. */
const RATE_LIMIT_RETRIES = 5;
/** Replica lag on the public RPC: retry a read that depends on a just-confirmed block. */
const LAG_RETRIES = 4;
const LAG_RETRY_MS = 1_500;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Retries a read that failed because the answering replica has not seen a recent block yet. */
async function lagRetry<T>(f: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await f();
    } catch (e) {
      if (attempt >= LAG_RETRIES || !/returned no data|header not found|unknown block|block not found|not found/i.test(errorText(e))) throw e;
      await sleep(LAG_RETRY_MS);
    }
  }
}

/**
 * The newest block this process has seen. Replicas behind the public RPC can
 * report an older head, so reads pin to at least this block (a replica that
 * has not reached it fails the read and lagRetry tries again).
 */
let knownHead = 0n;
async function freshHead(pc: PublicClient): Promise<bigint> {
  const b = await pc.getBlockNumber();
  if (b > knownHead) knownHead = b;
  return knownHead;
}

/** Waits (up to ~15 s) until the RPC reports a head at or past `block`, so follow-up reads see that block. */
async function waitForHead(pc: PublicClient, block: bigint): Promise<void> {
  for (let i = 0; i < 30; i++) {
    if ((await pc.getBlockNumber()) >= block) return;
    await sleep(500);
  }
}

const erc20Abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "o", type: "address" }, { name: "s", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "s", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
] as const;

function env(key: string): string | undefined {
  return process.env[key] ?? (ENV as Record<string, string | undefined>)[key];
}

/** The GIWA signer key, null when unset; throws when set but malformed (never falls back to another key). */
export function giwaSignerKey(): Hex | null {
  const raw = env("Q402_GIWA_PRIVATE_KEY")?.trim();
  if (!raw) return null;
  if (!PRIVATE_KEY_RE.test(raw)) throw new Error("Q402_GIWA_PRIVATE_KEY is set but is not a 32-byte hex private key");
  return (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
}

/** The local signing account, or null when no GIWA key is configured. Key material never reaches an error. */
async function signerAccount(): Promise<LocalAccount | null> {
  const key = giwaSignerKey();
  if (!key) return null;
  try {
    return (await import("viem/accounts")).privateKeyToAccount(key);
  } catch {
    throw new Error("Q402_GIWA_PRIVATE_KEY is not a usable private key");
  }
}

/** The signer's address, or null when no GIWA key is configured (no RPC). */
export async function giwaSignerAddress(): Promise<string | null> {
  return (await signerAccount())?.address ?? null;
}

export function launchConfigId(override?: string): bigint {
  const raw = override ?? env("Q402_GIWA_LAUNCH_CONFIG_ID");
  return raw && /^\d+$/.test(raw) ? BigInt(raw) : DEFAULT_LAUNCH_CONFIG_ID;
}

export const txUrl = (hash: string) => `${GIWA.explorer}/tx/${hash}`;
export const tokenUrl = (addr: string) => `${GIWA.explorer}/token/${addr}`;

/** On-chain token strings are third-party input: keep them short and plain before they reach a prompt. */
function plain(s: string): string {
  return s.replace(/[^A-Za-z0-9 _.$-]/g, "").slice(0, 24) || "TOKEN";
}

/** Error text safe to show: a custom RPC URL (which may carry an API key) is masked. */
export function errorText(e: unknown): string {
  let msg = e instanceof Error ? e.message : String(e);
  const custom = env("Q402_GIWA_RPC_URL");
  if (custom) msg = msg.split(custom).join("<GIWA RPC>");
  return msg.split("\n").filter(l => !/^\s*(URL|Request body|Version):/.test(l)).join("\n").trim();
}

export interface SentTx {
  step: string;
  hash: string;
  /** replaced: never mined, another tx took its nonce (listed next); reverted: mined and failed. */
  status: "confirmed" | "unknown" | "replaced" | "reverted";
}

/** A write that failed after at least one transaction was broadcast. `sent` lists what went out. */
export class GiwaTxError extends Error {
  constructor(message: string, readonly sent: SentTx[]) {
    super(message);
    this.name = "GiwaTxError";
  }
}

const sdk = () => import("@ammora-protocol/sdk");

/**
 * One read client per process. The public GIWA RPC is rate-limited, so reads
 * issued together are batched into one HTTP request and 429s are retried with
 * backoff; the chain id is checked once.
 */
let readClient: Promise<{ viem: typeof import("viem"); pc: PublicClient; chain: import("viem").Chain; transport: import("viem").HttpTransport }> | null = null;

function readSide() {
  readClient ??= (async () => {
    const viem = await import("viem");
    const chain = viem.defineChain({
      id: GIWA.chainId,
      name: GIWA.name,
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [GIWA.rpcUrl] } },
      blockExplorers: { default: { name: "GIWA Explorer", url: GIWA.explorer } },
    });
    const base = viem.http(env("Q402_GIWA_RPC_URL") ?? GIWA.rpcUrl, { timeout: 30_000, batch: { wait: 25 } });
    // The public RPC answers bursts with "over rate limit", which viem does not treat as retryable.
    // Reads only: a send is never repeated here, and viem's own per-call options (sendRawTransaction
    // passes retryCount: 0) are forwarded untouched, so one signed transaction goes out exactly once.
    const transport = ((opts: Parameters<typeof base>[0]) => {
      const t = base(opts);
      const request = async (args: Parameters<typeof t.request>[0], options?: Parameters<typeof t.request>[1]): Promise<unknown> => {
        const isWrite = /^eth_send/.test((args as { method?: string }).method ?? "");
        for (let attempt = 0; ; attempt++) {
          try {
            return await t.request(args, options);
          } catch (e) {
            if (isWrite || attempt >= RATE_LIMIT_RETRIES || !/rate limit|429|too many requests/i.test(errorText(e))) throw e;
            await new Promise(r => setTimeout(r, 1000 * 2 ** attempt));
          }
        }
      };
      return { ...t, request };
    }) as unknown as typeof base;
    // No block-number cache: a write is followed by reads that must see its block (GIWA blocks are 1 s).
    const pc = viem.createPublicClient({ chain, transport, cacheTime: 0, pollingInterval: 1_000 }) as PublicClient;
    const id = await pc.getChainId();
    if (id !== GIWA.chainId) throw new Error(`GIWA RPC returned chain ${id}, expected ${GIWA.chainId}`);
    return { viem, pc, chain, transport };
  })().catch(e => {
    readClient = null; // let the next call retry the connection
    throw e;
  });
  return readClient;
}

/** One wallet client per signer, so viem's per-client capability probes run once. */
let walletFor: { address: Address; wc: WalletClient } | null = null;

async function clients(withSigner: boolean) {
  const { viem, pc, chain, transport } = await readSide();
  if (!withSigner) return { viem, pc, wc: null, acct: null, account: null };
  const acct = await signerAccount();
  if (!acct) throw new Error("No GIWA signer key. Set Q402_GIWA_PRIVATE_KEY to a testnet-only key funded from a GIWA Sepolia faucet.");
  if (walletFor?.address !== acct.address) walletFor = { address: acct.address, wc: viem.createWalletClient({ account: acct, chain, transport }) as WalletClient };
  return { viem, pc, wc: walletFor.wc, acct, account: acct.address };
}

/**
 * Writes for one signer run one at a time, so parallel tool calls never race on
 * the nonce or on the same WETH balance.
 */
let writeQueue: Promise<unknown> = Promise.resolve();
function exclusive<T>(f: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(f, f);
  writeQueue = run.catch(() => undefined);
  return run;
}

async function core() {
  const m = await sdk();
  const d = m.giwaSepoliaAutoRouteDeployment.contracts;
  return {
    configRegistry: d.launch.configRegistry as Address,
    launchFactory: d.launch.factory as Address,
    graduationAdapter: d.launch.graduationAdapter as Address,
    feePolicy: d.launch.feePolicy as Address,
    routePolicyRegistry: d.policy.tokenPolicyRegistry as Address,
  };
}

/** The immutable V4 core bindings, verified once per process before the first launch. */
let coreVerified: Promise<unknown> | null = null;

/** ETH to keep for `txCount` transactions (L2 gas at 2x the current price + an L1 data-fee buffer). */
async function gasReserve(pc: PublicClient, txCount: number): Promise<bigint> {
  const price = await pc.getGasPrice();
  return BigInt(txCount) * GAS_PER_TX * price * 2n + L1_FEE_BUFFER_WEI;
}

/**
 * Once anything has been broadcast, every later failure is raised as
 * GiwaTxError with the hashes sent so far, never as a plain "not sent" error.
 */
async function afterBroadcast<T>(sent: SentTx[], label: string, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof GiwaTxError || sent.length === 0) throw e;
    throw new GiwaTxError(`${label} failed: ${errorText(e)}`, sent);
  }
}

/** True when the node itself answered with a JSON-RPC error (not a transport failure or timeout). */
function isNodeRejection(e: unknown): boolean {
  const walk = (e as { walk?: (fn: (x: unknown) => boolean) => unknown })?.walk;
  if (typeof walk !== "function") return false;
  const has = (pred: (x: unknown) => boolean) => Boolean(walk.call(e, pred));
  if (has(x => /HttpRequestError|TimeoutError|WebSocketRequestError/.test((x as Error)?.name ?? ""))) return false;
  return has(x => typeof (x as { code?: unknown })?.code === "number");
}

/**
 * Simulates, signs, records, broadcasts and waits for one transaction. The hash
 * is recorded before broadcast (signed locally), so a lost RPC response can
 * never hide a transaction that went out. A revert, a replacement or a receipt
 * timeout is raised as GiwaTxError with everything sent so far.
 */
async function send(pc: PublicClient, wc: WalletClient, acct: LocalAccount, step: string, sent: SentTx[], tx: { to: Address; data: Hex; value?: bigint }): Promise<TransactionReceipt> {
  return afterBroadcast(sent, step, async () => {
    const viem = await import("viem");
    // The public RPC is load-balanced; a replica a block behind can fail a simulation that depends
    // on the previous step (e.g. an approval), so a failed simulation is retried before giving up.
    for (let attempt = 0; ; attempt++) {
      try {
        await pc.call({ account: acct.address, to: tx.to, data: tx.data, value: tx.value ?? 0n });
        break;
      } catch (e) {
        if (attempt >= LAG_RETRIES) throw e;
        await sleep(LAG_RETRY_MS);
      }
    }
    const request = await wc.prepareTransactionRequest({ account: acct, chain: wc.chain, to: tx.to, data: tx.data, value: tx.value ?? 0n });
    const signed = await acct.signTransaction(request as Parameters<LocalAccount["signTransaction"]>[0]);
    const hash = viem.keccak256(signed);
    const entry: SentTx = { step, hash, status: "unknown" };
    sent.push(entry);
    try {
      await pc.sendRawTransaction({ serializedTransaction: signed });
    } catch (e) {
      // Drop the entry only when the node answered with a rejection AND does not know the hash.
      // A transport failure or timeout may hide an accepted transaction, so it stays "unknown".
      let lookup: "found" | "not-found" | "failed" = "failed";
      try {
        await pc.getTransaction({ hash });
        lookup = "found";
      } catch (le) {
        if ((le as Error)?.name === "TransactionNotFoundError") lookup = "not-found";
      }
      // "already known" means the node holds this exact transaction: it went out.
      if (/already known|known transaction/i.test(errorText(e))) lookup = "found";
      if (lookup === "not-found" && isNodeRejection(e)) {
        sent.pop();
        throw e;
      }
      if (lookup !== "found") {
        throw new GiwaTxError(`${step} may have been broadcast (${errorText(e)}). Status unknown: check ${txUrl(hash)} before retrying.`, sent);
      }
    }
    let replacement: { reason: string; hash: Hex } | null = null;
    let receipt: TransactionReceipt;
    try {
      receipt = await pc.waitForTransactionReceipt({
        hash,
        timeout: 120_000,
        onReplaced: r => { replacement = { reason: r.reason, hash: r.transaction.hash }; },
      });
    } catch (e) {
      throw new GiwaTxError(`${step} was broadcast but its receipt did not arrive (${errorText(e)}). Status unknown: check ${txUrl(hash)} before retrying.`, sent);
    }
    const rep = replacement as { reason: string; hash: Hex } | null;
    if (rep || receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) {
      // Another transaction from this wallet took the nonce. Always surface its hash; only a
      // repriced copy of the same call that succeeded counts as this step completing.
      const repHash = rep?.hash ?? receipt.transactionHash;
      entry.status = "replaced";
      sent.push({ step: `${step} (replacement, ${rep?.reason ?? "replaced"})`, hash: repHash, status: receipt.status === "success" ? "confirmed" : "reverted" });
      if (rep?.reason !== "repriced" || receipt.status !== "success") {
        throw new GiwaTxError(`${step} (${txUrl(hash)}) was replaced by ${txUrl(repHash)} (${rep?.reason ?? "replaced"}); check the wallet before retrying.`, sent);
      }
      if (receipt.blockNumber > knownHead) knownHead = receipt.blockNumber;
      await waitForHead(pc, receipt.blockNumber);
      return receipt;
    }
    if (receipt.status !== "success") {
      sent.pop();
      throw new GiwaTxError(`${step} reverted on-chain (${txUrl(hash)}); nothing from this step was applied.`, sent);
    }
    entry.status = "confirmed";
    if (receipt.blockNumber > knownHead) knownHead = receipt.blockNumber;
    await waitForHead(pc, receipt.blockNumber);
    return receipt;
  });
}

/** Approves exactly `amount` when the current allowance is short. */
async function ensureAllowance(pc: PublicClient, wc: WalletClient, acct: LocalAccount, sent: SentTx[], req: { token: Address; spender: Address; amount: bigint; resetToZero?: boolean }): Promise<void> {
  const viem = await import("viem");
  const current = (await pc.readContract({ address: req.token, abi: erc20Abi, functionName: "allowance", args: [acct.address, req.spender] })) as bigint;
  if (current >= req.amount) return;
  if (req.resetToZero && current > 0n) {
    await send(pc, wc, acct, "approve-reset", sent, { to: req.token, data: viem.encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [req.spender, 0n] }) });
  }
  await send(pc, wc, acct, "approve", sent, { to: req.token, data: viem.encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [req.spender, req.amount] }) });
}

/** Parses a decimal amount exactly; more fractional digits than `decimals` is an error, never a rounding. */
export async function parseAmount(amount: string, decimals: number): Promise<bigint> {
  const frac = amount.split(".")[1] ?? "";
  if (frac.length > decimals) throw new Error(`amount ${amount} has more than ${decimals} decimal places`);
  const raw = (await import("viem")).parseUnits(amount, decimals);
  if (raw <= 0n) throw new Error(`amount ${amount} must be greater than zero`);
  return raw;
}

export interface LaunchConfigInfo {
  configId: string;
  enabled: boolean;
  quoteToken: string;
  tokenDecimals: number;
  totalSupplyRaw: string;
  poolCreationFeeWei: string;
  creatorFeeShareBps: number;
  graduationThresholdWeth: string;
}

/** Reads an Ammora launch Config at the current head (read-only). */
export async function readLaunchConfig(configId: bigint): Promise<LaunchConfigInfo & { raw: { tokenDecimals: number; poolCreationFee: bigint } }> {
  const m = await sdk();
  const { viem, pc } = await clients(false);
  const c = await core();
  const head = await freshHead(pc);
  const snap = await m.getAmmoraV4ConfigAtBlock(pc, c.configRegistry, configId, head);
  const enabled = (await pc.readContract({ address: c.configRegistry, abi: m.ammoraLaunchConfigRegistryV4Abi, functionName: "enabled", args: [configId] })) as boolean;
  const cfg = snap.config;
  return {
    configId: configId.toString(),
    enabled,
    quoteToken: cfg.quoteToken,
    tokenDecimals: cfg.tokenDecimals,
    totalSupplyRaw: cfg.totalSupply.toString(),
    poolCreationFeeWei: cfg.poolCreationFee.toString(),
    creatorFeeShareBps: cfg.creatorShareOfNonProtocolBps,
    graduationThresholdWeth: viem.formatEther(cfg.migrationQuoteThreshold),
    raw: { tokenDecimals: cfg.tokenDecimals, poolCreationFee: cfg.poolCreationFee },
  };
}

export interface LaunchResult {
  token: string;
  curve: string;
  creator: string;
  configId: string;
  launchTx: string;
  firstBuy: TradeResult | null;
  /** Set when the token launched but the first buy did not complete; firstBuySent lists what it broadcast. */
  firstBuyError: string | null;
  firstBuySent: SentTx[];
}

/**
 * Creates a token on the Config's curve, then optionally buys `firstBuyWei` of it.
 * The first buy is a separate transaction after the launch, so another wallet can
 * trade in between; its slippage bound is FIRST_BUY_SLIPPAGE_BPS from a fresh quote.
 */
export function launchToken(p: { name: string; symbol: string; metadataURI: string; configId: bigint; firstBuyWei: bigint | null }): Promise<LaunchResult> {
  return exclusive(() => launchUnlocked(p));
}

async function launchUnlocked(p: { name: string; symbol: string; metadataURI: string; configId: bigint; firstBuyWei: bigint | null }): Promise<LaunchResult> {
  const m = await sdk();
  const { viem, pc, wc, acct, account } = await clients(true);
  const c = await core();
  coreVerified ??= m.verifyAmmoraV4CoreAtBlock(pc, c, await freshHead(pc)).catch(e => {
    coreVerified = null;
    throw e;
  });
  await coreVerified;
  const cfg = await readLaunchConfig(p.configId);
  if (!cfg.enabled) throw new Error(`launch Config ${cfg.configId} is disabled`);
  if (cfg.quoteToken.toLowerCase() !== WETH.toLowerCase()) throw new Error(`launch Config ${cfg.configId} is not a WETH Config`);
  const firstBuyWei = p.firstBuyWei && p.firstBuyWei > 0n ? p.firstBuyWei : 0n;
  const need = cfg.raw.poolCreationFee + firstBuyWei + (await gasReserve(pc, firstBuyWei > 0n ? 4 : 1));
  const have = await pc.getBalance({ address: account! });
  if (have < need) {
    throw new Error(`not enough ETH on ${GIWA.name}: this launch needs about ${viem.formatEther(need)} ETH (fee + first buy + gas), have ${viem.formatEther(have)}. Top up from a GIWA Sepolia faucet.`);
  }
  const built = m.buildCreateAmmoraV4Launch(
    { name: p.name, symbol: p.symbol, metadataURI: p.metadataURI, creatorMetadataURI: p.metadataURI, tokenDecimals: cfg.raw.tokenDecimals },
    p.configId,
    cfg.raw.poolCreationFee,
  );
  const sent: SentTx[] = [];
  const receipt = await send(pc, wc!, acct!, "launch", sent, { to: c.launchFactory, data: built.data, value: built.value });
  let launch: Awaited<ReturnType<typeof m.parseAmmoraV4LaunchCreatedReceipt>>;
  try {
    launch = m.parseAmmoraV4LaunchCreatedReceipt(receipt, c.launchFactory);
  } catch (e) {
    throw new GiwaTxError(`the launch transaction confirmed but its LaunchCreated event could not be read (${errorText(e)}); find the token in ${txUrl(receipt.transactionHash)}`, sent);
  }
  // The token exists from here on, so a failed first buy is reported next to it, never instead of it.
  let firstBuy: TradeResult | null = null;
  let firstBuyError: string | null = null;
  let firstBuySent: SentTx[] = [];
  if (firstBuyWei > 0n) {
    try {
      firstBuy = await tradeUnlocked({ token: launch.token, curve: launch.curve, side: "buy", amountRaw: firstBuyWei, slippageBps: FIRST_BUY_SLIPPAGE_BPS });
    } catch (e) {
      firstBuyError = errorText(e);
      if (e instanceof GiwaTxError) firstBuySent = e.sent;
    }
  }
  return { token: launch.token, curve: launch.curve, creator: launch.creator, configId: launch.configId.toString(), launchTx: receipt.transactionHash, firstBuy, firstBuyError, firstBuySent };
}

/** Resolves the launch curve for a token through the reviewed factory. */
export async function curveForToken(token: Address): Promise<Address> {
  const known = tokenCurves.get(token.toLowerCase());
  if (known) return known;
  const m = await sdk();
  const { pc } = await clients(false);
  const c = await core();
  let curve = "0x0000000000000000000000000000000000000000" as Address;
  // A token launched a moment ago can read as unknown on a lagging replica, so a zero answer is re-checked.
  for (let attempt = 0; attempt <= LAG_RETRIES && /^0x0{40}$/i.test(curve); attempt++) {
    if (attempt > 0) await sleep(LAG_RETRY_MS);
    curve = (await pc.readContract({ address: c.launchFactory, abi: m.ammoraLaunchFactoryV4Abi, functionName: "curveForToken", args: [token] })) as Address;
  }
  if (/^0x0{40}$/i.test(curve)) throw new Error(`${token} was not launched through the Ammora GIWA factory`);
  tokenCurves.set(token.toLowerCase(), curve);
  return curve;
}
const tokenCurves = new Map<string, Address>();

// Per-process caches. Token metadata and Config fee modes never change; a curve
// client keeps its provenance proof, which saves RPC calls on the rate-limited RPC.
const tokenMeta = new Map<string, { decimals: number; symbol: string }>();
const configFeeInQuote = new Map<string, boolean>();
const curveClients = new Map<string, InstanceType<Awaited<ReturnType<typeof sdk>>["AmmoraV4LaunchCurveClient"]>>();

/** Graduation progress from a curve state, same rule as the SDK's getMigrationProgressAtBlock (status 2 ready, 3 migrated). */
function progressOf(s: { status: number; quoteReserve: bigint; migrationQuoteThreshold: bigint; sqrtPrice: bigint; migrationSqrtPrice: bigint }) {
  const byQuote = s.migrationQuoteThreshold !== 0n;
  const current = byQuote ? s.quoteReserve : s.sqrtPrice;
  const target = byQuote ? s.migrationQuoteThreshold : s.migrationSqrtPrice;
  const progressBps = s.status >= 2 || current >= target ? 10_000 : target === 0n ? 0 : Number((current * 10_000n) / target);
  return { ready: s.status === 2, migrated: s.status === 3, current, target, progressBps };
}

/** Everything a quote or trade needs to know about a curve, read at one block. Fails closed on non-WETH curves. */
async function curveContext(pc: PublicClient, token: Address, curve: Address, head: bigint) {
  const m = await sdk();
  const c = await core();
  let cc = curveClients.get(curve.toLowerCase());
  if (!cc) {
    cc = new m.AmmoraV4LaunchCurveClient(pc, curve, { launchFactory: c.launchFactory, feePolicy: c.feePolicy });
    curveClients.set(curve.toLowerCase(), cc);
  }
  let meta = tokenMeta.get(token.toLowerCase());
  const [state] = await Promise.all([
    lagRetry(() => cc!.getStateAtBlock(head)),
    meta ? null : Promise.all([
      pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).then(Number),
      pc.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }) as Promise<string>,
    ]).then(([decimals, raw]) => { meta = { decimals, symbol: plain(raw) }; tokenMeta.set(token.toLowerCase(), meta); }),
  ]);
  const { decimals, symbol } = meta!;
  const prog = progressOf(state);
  if (state.quoteToken.toLowerCase() !== WETH.toLowerCase()) throw new Error(`${symbol} trades against ${state.quoteToken}, not WETH; only WETH curves are supported`);
  if (prog.migrated) throw new Error(`${symbol} has graduated to a pool; curve trading is closed`);
  let feeInQuote = configFeeInQuote.get(state.configId.toString());
  if (feeInQuote === undefined) {
    const snap = await m.getAmmoraV4ConfigAtBlock(pc, c.configRegistry, state.configId, head);
    feeInQuote = snap.config.collectFeeMode === m.AmmoraV4LaunchCollectFeeMode.QuoteToken;
    configFeeInQuote.set(state.configId.toString(), feeInQuote);
  }
  return { m, cc, decimals, symbol, state, prog, feeInQuote };
}

/** QuoteToken-mode Configs charge the fee in WETH on both sides; OutputToken mode charges the trade's output. */
function feeDecimals(feeInQuote: boolean, side: "buy" | "sell", baseDecimals: number): number {
  return feeInQuote || side === "sell" ? 18 : baseDecimals;
}

/** Quotes at one block; an SDK "no output" rejection becomes a plain message. */
async function quoteAt(cc: { quoteExactInputAtBlock(a: bigint, b: boolean, h: bigint): Promise<{ amountIn: bigint; amountOut: bigint; amountLeft: bigint; nextSqrtPrice: bigint; fee: bigint; asOfBlock: bigint }> }, amountRaw: bigint, baseForQuote: boolean, head: bigint) {
  try {
    return await lagRetry(() => cc.quoteExactInputAtBlock(amountRaw, baseForQuote, head));
  } catch (e) {
    if (/invalid exact-input quote/i.test(errorText(e))) throw new Error("this amount gets no output from the curve (too small, or the curve cannot fill it)");
    throw e;
  }
}

export interface TokenQuote {
  token: string;
  symbol: string;
  decimals: number;
  curve: string;
  side: "buy" | "sell";
  amountIn: string;
  amountOut: string;
  /** amountOut less the slippage allowance: the floor a trade with this slippage would accept. */
  minAmountOut: string;
  slippageBps: number;
  fee: string;
  feeAsset: string;
  /** Input the curve would not consume (only near the graduation boundary). */
  amountLeft: string;
  feeBps: number;
  graduated: boolean;
  /** The curve is full; trading pauses until its permissionless migration. */
  readyToGraduate: boolean;
  graduationProgressBps: number;
  wethRaised: string;
  graduationThresholdWeth: string;
  wallet: string | null;
  walletBalances: { eth: string; weth: string; token: string } | null;
}

/** Quotes an exact-input buy (amount in ETH/WETH) or sell (amount in tokens). Read-only. */
export async function quoteToken(p: { token: Address; side: "buy" | "sell"; amount: string; slippageBps?: number; wallet?: Address }): Promise<TokenQuote> {
  const { viem, pc } = await clients(false);
  const curve = await curveForToken(p.token);
  const head = await freshHead(pc);
  const { cc, decimals, symbol, state, prog, feeInQuote } = await curveContext(pc, p.token, curve, head);
  const inDecimals = p.side === "buy" ? 18 : decimals;
  const outDecimals = p.side === "buy" ? decimals : 18;
  const amountRaw = await parseAmount(p.amount, inDecimals);
  const q = await quoteAt(cc, amountRaw, p.side === "sell", head);
  const slippageBps = p.slippageBps ?? 100;
  const feeDec = feeDecimals(feeInQuote, p.side, decimals);
  const wallet = p.wallet ?? (await giwaSignerAddress());
  let walletBalances: TokenQuote["walletBalances"] = null;
  if (wallet) {
    // Same block as the curve state, so balances and progress always describe one moment.
    const [eth, weth, tok] = await lagRetry(() => Promise.all([
      pc.getBalance({ address: wallet as Address, blockNumber: head }),
      pc.readContract({ address: WETH, abi: erc20Abi, functionName: "balanceOf", args: [wallet as Address], blockNumber: head }) as Promise<bigint>,
      pc.readContract({ address: p.token, abi: erc20Abi, functionName: "balanceOf", args: [wallet as Address], blockNumber: head }) as Promise<bigint>,
    ]));
    walletBalances = { eth: viem.formatEther(eth), weth: viem.formatEther(weth), token: viem.formatUnits(tok, decimals) };
  }
  return {
    token: p.token, symbol, decimals, curve, side: p.side,
    amountIn: viem.formatUnits(q.amountIn, inDecimals),
    amountOut: viem.formatUnits(q.amountOut, outDecimals),
    minAmountOut: viem.formatUnits((q.amountOut * BigInt(10_000 - slippageBps)) / 10_000n, outDecimals),
    slippageBps,
    fee: viem.formatUnits(q.fee, feeDec),
    feeAsset: feeInQuote || p.side === "sell" ? "WETH" : symbol,
    amountLeft: viem.formatUnits(q.amountLeft, inDecimals),
    feeBps: state.currentFeeBps,
    graduated: prog.migrated,
    readyToGraduate: prog.ready,
    graduationProgressBps: prog.progressBps,
    wethRaised: viem.formatEther(prog.current),
    graduationThresholdWeth: viem.formatEther(prog.target),
    wallet, walletBalances,
  };
}

export interface TradeResult {
  side: "buy" | "sell";
  amountIn: string;
  amountOut: string;
  fee: string;
  feeAsset: string;
  swapTx: string;
  sent: SentTx[];
}

/**
 * Exact-input curve trade. Everything that can fail without moving funds runs
 * first (curve state, quote, plan, balances + gas reserve, the approved floor);
 * then a buy wraps only the missing WETH, approvals are exact, and the swap is
 * sent. `minAmountOutRaw` is the floor the user approved: the swap's on-chain
 * minimum is never below it, and if the fresh quote itself is below it the
 * trade stops before anything is sent.
 */
export function tradeOnCurve(p: TradeParams): Promise<TradeResult> {
  return exclusive(() => tradeUnlocked(p));
}

type TradeParams = { token: Address; curve?: Address; side: "buy" | "sell"; amountRaw: bigint; slippageBps: number; minAmountOutRaw?: bigint };

async function tradeUnlocked(p: TradeParams): Promise<TradeResult> {
  if (p.amountRaw <= 0n) throw new Error("amount must be greater than zero");
  const { viem, pc, wc, acct, account } = await clients(true);
  const curve = p.curve ?? (await curveForToken(p.token));
  const baseForQuote = p.side === "sell";
  const head = await freshHead(pc);
  const { m, cc, decimals, symbol, prog, feeInQuote } = await curveContext(pc, p.token, curve, head);
  if (prog.ready) throw new Error(`${symbol}'s curve is full and waiting to graduate; trading resumes on its pool after migration`);

  const fresh = await quoteAt(cc, p.amountRaw, baseForQuote, head);
  const fill = m.classifyAmmoraV4ExactInputFill(fresh, baseForQuote);
  if (fill.kind === "terminal-dust") throw new Error("the curve is at its graduation boundary; this trade would return nothing");
  if (fill.kind === "partial") {
    const max = viem.formatUnits(fill.consumedAmountIn, baseForQuote ? decimals : 18);
    throw new Error(`the curve can only take ${max} ${baseForQuote ? symbol : "WETH"} of this ${p.side} right now; retry with that amount or less`);
  }

  const inDec = baseForQuote ? decimals : 18;
  const outDec = baseForQuote ? 18 : decimals;
  const feeDec = feeDecimals(feeInQuote, p.side, decimals);
  const inToken = baseForQuote ? p.token : WETH;
  const [ethBal, inBal] = await lagRetry(() => Promise.all([
    pc.getBalance({ address: account!, blockNumber: head }),
    pc.readContract({ address: inToken, abi: erc20Abi, functionName: "balanceOf", args: [account!], blockNumber: head }) as Promise<bigint>,
  ]));
  if (baseForQuote && inBal < p.amountRaw) {
    throw new Error(`not enough ${symbol}: have ${viem.formatUnits(inBal, decimals)}, need ${viem.formatUnits(p.amountRaw, decimals)}`);
  }
  const wrapNeeded = baseForQuote ? 0n : (inBal < p.amountRaw ? p.amountRaw - inBal : 0n);
  const reserve = await gasReserve(pc, 3);
  if (wrapNeeded + reserve > ethBal) {
    throw new Error(`not enough ETH on ${GIWA.name}: need about ${viem.formatEther(wrapNeeded + reserve)} ETH (${viem.formatEther(wrapNeeded)} to wrap + gas), have ${viem.formatEther(ethBal)}. Top up from a GIWA Sepolia faucet.`);
  }

  const planWith = (slippageBps: number) => cc.planSwapExactInput({
    includedAmountIn: p.amountRaw,
    baseForQuote,
    allowPartialFill: fill.allowPartialFill,
    slippageBps,
    recipient: account!,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
  });
  let plan = await lagRetry(() => planWith(p.slippageBps));
  const floor = p.minAmountOutRaw;
  if (floor !== undefined && plan.quote.minimumAmountOut < floor) {
    // The approved floor wins over the slippage setting: tighten slippage so the
    // swap's on-chain minimum is at least the floor, or stop if the market is below it.
    const out = plan.quote.amountOut;
    const tighter = out >= floor ? Number(((out - floor) * 10_000n) / out) : -1;
    if (tighter >= 0) plan = await planWith(tighter);
    if (tighter < 0 || plan.quote.minimumAmountOut < floor) {
      throw new Error(
        `the price moved since the preview: this ${p.side} now returns about ${viem.formatUnits(plan.quote.amountOut, outDec)}, ` +
          `at or below the approved minimum of ${viem.formatUnits(floor, outDec)}. Nothing was sent; quote again.`,
      );
    }
  }

  const sent: SentTx[] = [];
  const receipt = await afterBroadcast(sent, `${p.side} after earlier steps`, async () => {
    if (wrapNeeded > 0n) {
      await send(pc, wc!, acct!, "wrap", sent, { to: WETH, data: viem.encodeFunctionData({ abi: erc20Abi, functionName: "deposit" }), value: wrapNeeded });
    }
    for (const req of plan.approvalRequirements) await ensureAllowance(pc, wc!, acct!, sent, req);
    return send(pc, wc!, acct!, "swap", sent, { to: plan.transaction.to, data: plan.transaction.data, value: plan.transaction.value });
  });
  let swap: Awaited<ReturnType<typeof m.parseAmmoraV4SwapReceipt>>;
  try {
    swap = m.parseAmmoraV4SwapReceipt(receipt, curve, { trader: account!, recipient: account!, baseForQuote, requestedAmountIn: p.amountRaw, minimumAmountOut: plan.quote.minimumAmountOut });
  } catch (e) {
    throw new GiwaTxError(`the swap confirmed but its Swap event could not be read (${errorText(e)}); check balances with q402_token_quote`, sent);
  }
  return {
    side: p.side,
    amountIn: viem.formatUnits(swap.consumedAmountIn, inDec),
    amountOut: viem.formatUnits(swap.amountOut, outDec),
    fee: viem.formatUnits(swap.fee, feeDec),
    feeAsset: feeInQuote || p.side === "sell" ? "WETH" : symbol,
    swapTx: receipt.transactionHash,
    sent,
  };
}

/** Raw units for one side of a trade: ETH/WETH (18) for a buy, the token's decimals for a sell. */
export async function tradeDecimals(token: Address, side: "buy" | "sell"): Promise<{ inDecimals: number; outDecimals: number }> {
  const { pc } = await clients(false);
  const decimals = Number(await pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }));
  return side === "buy" ? { inDecimals: 18, outDecimals: decimals } : { inDecimals: decimals, outDecimals: 18 };
}
