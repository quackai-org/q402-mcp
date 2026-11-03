/**
 * GIWA Sepolia token launches + bonding-curve trades through the Ammora SDK.
 *
 * Testnet only (chain 91342). The agent creates a token from an enabled Ammora
 * launch Config, then buys or sells it on that launch's V4 curve with WETH.
 * Every write is signed locally by the GIWA signer key and sent as an ordinary
 * GIWA transaction; gas is paid in GIWA Sepolia ETH (faucet ETH, no real value).
 *
 * The SDK and viem are loaded lazily so the other Q402 tools never pay for them.
 *
 * Signer: Q402_GIWA_PRIVATE_KEY, else Q402_AGENTIC_PRIVATE_KEY, else Q402_PRIVATE_KEY.
 * Launch Config: Q402_GIWA_LAUNCH_CONFIG_ID (default 21, an enabled WETH Config).
 */

import type { Address, Hex, PublicClient, TransactionReceipt, WalletClient } from "viem";
import { CONFIG, ENV } from "../config.js";

export const GIWA = {
  chainId: 91342,
  name: "GIWA Sepolia",
  rpcUrl: "https://sepolia-rpc.giwa.io",
  explorer: "https://sepolia-explorer.giwa.io",
} as const;

const DEFAULT_LAUNCH_CONFIG_ID = 21n;
export const FIRST_BUY_SLIPPAGE_BPS = 300;
const WETH: Address = "0x4200000000000000000000000000000000000006";
const PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;

const erc20Abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "o", type: "address" }, { name: "s", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "s", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
] as const;

function env(key: string): string | undefined {
  return process.env[key] ?? (ENV as Record<string, string | undefined>)[key];
}

/** The key that signs GIWA transactions, or null when none is configured. */
export function giwaSignerKey(): Hex | null {
  for (const k of [env("Q402_GIWA_PRIVATE_KEY"), CONFIG.agenticPrivateKey, CONFIG.privateKey]) {
    if (typeof k === "string" && PRIVATE_KEY_RE.test(k)) return k as Hex;
  }
  return null;
}

export function launchConfigId(override?: string): bigint {
  const raw = override ?? env("Q402_GIWA_LAUNCH_CONFIG_ID");
  return raw && /^\d+$/.test(raw) ? BigInt(raw) : DEFAULT_LAUNCH_CONFIG_ID;
}

export const txUrl = (hash: string) => `${GIWA.explorer}/tx/${hash}`;
export const tokenUrl = (addr: string) => `${GIWA.explorer}/token/${addr}`;

const sdk = () => import("@ammora-protocol/sdk");

async function clients(withSigner: boolean) {
  const viem = await import("viem");
  const { privateKeyToAccount } = await import("viem/accounts");
  const chain = viem.defineChain({
    id: GIWA.chainId,
    name: GIWA.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [GIWA.rpcUrl] } },
    blockExplorers: { default: { name: "GIWA Explorer", url: GIWA.explorer } },
  });
  const transport = viem.http(env("Q402_GIWA_RPC_URL") ?? GIWA.rpcUrl, { timeout: 30_000 });
  const pc = viem.createPublicClient({ chain, transport }) as PublicClient;
  const id = await pc.getChainId();
  if (id !== GIWA.chainId) throw new Error(`GIWA RPC returned chain ${id}, expected ${GIWA.chainId}`);
  if (!withSigner) return { viem, pc, wc: null, account: null };
  const key = giwaSignerKey();
  if (!key) throw new Error("No GIWA signer key. Set Q402_GIWA_PRIVATE_KEY (or Q402_AGENTIC_PRIVATE_KEY / Q402_PRIVATE_KEY).");
  const account = privateKeyToAccount(key);
  const wc = viem.createWalletClient({ account, chain, transport }) as WalletClient;
  return { viem, pc, wc, account: account.address };
}

async function core() {
  const m = await sdk();
  const l = m.giwaSepoliaAutoRouteDeployment.contracts.launch;
  return { configRegistry: l.configRegistry as Address, launchFactory: l.factory as Address, graduationAdapter: l.graduationAdapter as Address, feePolicy: l.feePolicy as Address };
}

/** Simulates, sends and waits. Throws on a revert or a failed receipt. */
async function send(pc: PublicClient, wc: WalletClient, from: Address, tx: { to: Address; data: Hex; value?: bigint }): Promise<TransactionReceipt> {
  await pc.call({ account: from, to: tx.to, data: tx.data, value: tx.value ?? 0n });
  const hash = await wc.sendTransaction({ account: wc.account!, chain: wc.chain, to: tx.to, data: tx.data, value: tx.value ?? 0n });
  const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`transaction reverted: ${txUrl(hash)}`);
  return receipt;
}

/** Approves exactly `amount` when the current allowance is short. Returns the approval hash, if any. */
async function ensureAllowance(pc: PublicClient, wc: WalletClient, owner: Address, token: Address, spender: Address, amount: bigint, resetToZero = false): Promise<string | null> {
  const viem = await import("viem");
  const current = (await pc.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] })) as bigint;
  if (current >= amount) return null;
  if (resetToZero && current > 0n) {
    await send(pc, wc, owner, { to: token, data: viem.encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, 0n] }) });
  }
  const r = await send(pc, wc, owner, { to: token, data: viem.encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }) });
  return r.transactionHash;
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
  const head = await pc.getBlockNumber();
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
  /** Set when the token launched but the first buy did not go through. */
  firstBuyError: string | null;
}

/** Creates a token on the Config's curve, then optionally buys `firstBuyWei` of it. */
export async function launchToken(p: { name: string; symbol: string; metadataURI: string; configId: bigint; firstBuyWei: bigint | null }): Promise<LaunchResult> {
  const m = await sdk();
  const { pc, wc, account } = await clients(true);
  const c = await core();
  const head = await pc.getBlockNumber();
  await m.verifyAmmoraV4CoreAtBlock(pc, c, head);
  const cfg = await readLaunchConfig(p.configId);
  if (!cfg.enabled) throw new Error(`launch Config ${cfg.configId} is disabled`);
  if (cfg.quoteToken.toLowerCase() !== WETH.toLowerCase()) throw new Error(`launch Config ${cfg.configId} is not a WETH Config`);
  const built = m.buildCreateAmmoraV4Launch(
    { name: p.name, symbol: p.symbol, metadataURI: p.metadataURI, creatorMetadataURI: p.metadataURI, tokenDecimals: cfg.raw.tokenDecimals },
    p.configId,
    cfg.raw.poolCreationFee,
  );
  const receipt = await send(pc, wc!, account!, { to: c.launchFactory, data: built.data, value: built.value });
  const launch = m.parseAmmoraV4LaunchCreatedReceipt(receipt, c.launchFactory);
  // The token exists from here on, so a failed first buy is reported next to it, never instead of it.
  let firstBuy: TradeResult | null = null;
  let firstBuyError: string | null = null;
  if (p.firstBuyWei && p.firstBuyWei > 0n) {
    try {
      firstBuy = await tradeOnCurve({ token: launch.token, curve: launch.curve, side: "buy", amountRaw: p.firstBuyWei, slippageBps: FIRST_BUY_SLIPPAGE_BPS });
    } catch (e) {
      firstBuyError = e instanceof Error ? e.message : String(e);
    }
  }
  return { token: launch.token, curve: launch.curve, creator: launch.creator, configId: launch.configId.toString(), launchTx: receipt.transactionHash, firstBuy, firstBuyError };
}

/** QuoteToken-mode Configs charge the fee in WETH on both sides; OutputToken mode charges the trade's output. */
async function feeDecimals(pc: PublicClient, configId: bigint, side: "buy" | "sell", baseDecimals: number): Promise<number> {
  const m = await sdk();
  const c = await core();
  const snap = await m.getAmmoraV4ConfigAtBlock(pc, c.configRegistry, configId, await pc.getBlockNumber());
  return snap.config.collectFeeMode === m.AmmoraV4LaunchCollectFeeMode.QuoteToken || side === "sell" ? 18 : baseDecimals;
}

/** Resolves the launch curve for a token through the reviewed factory. */
export async function curveForToken(token: Address): Promise<Address> {
  const m = await sdk();
  const { pc } = await clients(false);
  const c = await core();
  const curve = (await pc.readContract({ address: c.launchFactory, abi: m.ammoraLaunchFactoryV4Abi, functionName: "curveForToken", args: [token] })) as Address;
  if (/^0x0{40}$/i.test(curve)) throw new Error(`${token} was not launched through the Ammora GIWA factory`);
  return curve;
}

export interface TokenQuote {
  token: string;
  symbol: string;
  decimals: number;
  curve: string;
  side: "buy" | "sell";
  amountIn: string;
  amountOut: string;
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

/** Quotes an exact-input buy (amount in WETH) or sell (amount in tokens). Read-only. */
export async function quoteToken(p: { token: Address; side: "buy" | "sell"; amount: string; wallet?: Address }): Promise<TokenQuote> {
  const m = await sdk();
  const { viem, pc } = await clients(false);
  const c = await core();
  const curve = await curveForToken(p.token);
  const [symbol, decimals] = await Promise.all([
    pc.readContract({ address: p.token, abi: erc20Abi, functionName: "symbol" }) as Promise<string>,
    pc.readContract({ address: p.token, abi: erc20Abi, functionName: "decimals" }) as Promise<number>,
  ]);
  const inDecimals = p.side === "buy" ? 18 : Number(decimals);
  const outDecimals = p.side === "buy" ? Number(decimals) : 18;
  const amountRaw = viem.parseUnits(p.amount, inDecimals);
  if (amountRaw <= 0n) throw new Error(`amount ${p.amount} rounds to zero at ${inDecimals} decimals`);
  const cc = new m.AmmoraV4LaunchCurveClient(pc, curve, { launchFactory: c.launchFactory, feePolicy: c.feePolicy });
  const head = await pc.getBlockNumber();
  const prog = await cc.getMigrationProgressAtBlock(head);
  if (prog.migrated) throw new Error(`${symbol} has graduated to a pool; curve quotes are closed`);
  const [state, q] = await Promise.all([cc.getStateAtBlock(head), cc.quoteExactInputAtBlock(amountRaw, p.side === "sell", head)]);
  const feeDec = await feeDecimals(pc, state.configId, p.side, Number(decimals));
  const wallet = p.wallet ?? (giwaSignerKey() ? (await import("viem/accounts")).privateKeyToAccount(giwaSignerKey()!).address : null);
  let walletBalances: TokenQuote["walletBalances"] = null;
  if (wallet) {
    const [eth, weth, tok] = await Promise.all([
      pc.getBalance({ address: wallet }),
      pc.readContract({ address: WETH, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }) as Promise<bigint>,
      pc.readContract({ address: p.token, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }) as Promise<bigint>,
    ]);
    walletBalances = { eth: viem.formatEther(eth), weth: viem.formatEther(weth), token: viem.formatUnits(tok, Number(decimals)) };
  }
  return {
    token: p.token, symbol, decimals: Number(decimals), curve, side: p.side,
    amountIn: viem.formatUnits(q.amountIn, inDecimals),
    amountOut: viem.formatUnits(q.amountOut, outDecimals),
    fee: viem.formatUnits(q.fee, feeDec),
    feeAsset: feeDec === 18 ? "WETH" : symbol,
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
  wrapTx: string | null;
  approveTx: string | null;
  swapTx: string;
}

/**
 * Exact-input curve trade. Everything that can fail without moving funds runs
 * first (curve state, quote, plan, balances); then a buy wraps only the missing
 * WETH, approvals are exact, and the swap is sent.
 */
export async function tradeOnCurve(p: { token: Address; curve?: Address; side: "buy" | "sell"; amountRaw: bigint; slippageBps: number }): Promise<TradeResult> {
  if (p.amountRaw <= 0n) throw new Error("amount rounds to zero for this token's decimals");
  const m = await sdk();
  const { viem, pc, wc, account } = await clients(true);
  const c = await core();
  const curve = p.curve ?? (await curveForToken(p.token));
  const baseForQuote = p.side === "sell";
  const [decimals, symbol] = await Promise.all([
    pc.readContract({ address: p.token, abi: erc20Abi, functionName: "decimals" }).then(Number),
    pc.readContract({ address: p.token, abi: erc20Abi, functionName: "symbol" }) as Promise<string>,
  ]);
  const cc = new m.AmmoraV4LaunchCurveClient(pc, curve, { launchFactory: c.launchFactory, feePolicy: c.feePolicy });

  const head = await pc.getBlockNumber();
  const prog = await cc.getMigrationProgressAtBlock(head);
  if (prog.migrated) throw new Error(`${symbol} has graduated to a pool; curve trading is closed`);
  if (prog.ready) throw new Error(`${symbol}'s curve is full and waiting to graduate; trading resumes on its pool after migration`);

  const fresh = await cc.quoteExactInputAtBlock(p.amountRaw, baseForQuote, head);
  const fill = m.classifyAmmoraV4ExactInputFill(fresh, baseForQuote);
  if (fill.kind === "terminal-dust") throw new Error("the curve is at its graduation boundary; this trade would return nothing");
  if (fill.kind === "partial") {
    const max = viem.formatUnits(fill.consumedAmountIn, baseForQuote ? decimals : 18);
    throw new Error(`the curve can only take ${max} ${baseForQuote ? symbol : "WETH"} of this ${p.side} right now; retry with that amount or less`);
  }

  const inToken = baseForQuote ? p.token : WETH;
  const [ethBal, inBal] = await Promise.all([
    pc.getBalance({ address: account! }),
    pc.readContract({ address: inToken, abi: erc20Abi, functionName: "balanceOf", args: [account!] }) as Promise<bigint>,
  ]);
  if (baseForQuote && inBal < p.amountRaw) {
    throw new Error(`not enough ${symbol}: have ${viem.formatUnits(inBal, decimals)}, need ${viem.formatUnits(p.amountRaw, decimals)}`);
  }
  const wrapNeeded = baseForQuote ? 0n : (inBal < p.amountRaw ? p.amountRaw - inBal : 0n);
  if (wrapNeeded > ethBal) {
    throw new Error(`not enough ETH on ${GIWA.name}: need ${viem.formatEther(wrapNeeded)} ETH to wrap plus gas, have ${viem.formatEther(ethBal)}. Top up from a GIWA Sepolia faucet.`);
  }

  const plan = await cc.planSwapExactInput({
    includedAmountIn: p.amountRaw,
    baseForQuote,
    allowPartialFill: fill.allowPartialFill,
    slippageBps: p.slippageBps,
    recipient: account!,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
  });
  let wrapTx: string | null = null;
  if (wrapNeeded > 0n) {
    const r = await send(pc, wc!, account!, { to: WETH, data: viem.encodeFunctionData({ abi: erc20Abi, functionName: "deposit" }), value: wrapNeeded });
    wrapTx = r.transactionHash;
  }
  let approveTx: string | null = null;
  for (const req of plan.approvalRequirements) {
    approveTx = (await ensureAllowance(pc, wc!, account!, req.token, req.spender, req.amount, req.resetToZero)) ?? approveTx;
  }
  const receipt = await send(pc, wc!, account!, { to: plan.transaction.to, data: plan.transaction.data, value: plan.transaction.value });
  const swap = m.parseAmmoraV4SwapReceipt(receipt, curve, { trader: account!, recipient: account!, baseForQuote, requestedAmountIn: p.amountRaw, minimumAmountOut: plan.quote.minimumAmountOut });
  const inDec = baseForQuote ? decimals : 18;
  const outDec = baseForQuote ? 18 : decimals;
  const feeDec = await feeDecimals(pc, (await cc.getStateAtBlock(head)).configId, p.side, decimals);
  return {
    side: p.side,
    amountIn: viem.formatUnits(swap.consumedAmountIn, inDec),
    amountOut: viem.formatUnits(swap.amountOut, outDec),
    fee: viem.formatUnits(swap.fee, feeDec),
    feeAsset: feeDec === 18 ? "WETH" : symbol,
    wrapTx, approveTx,
    swapTx: receipt.transactionHash,
  };
}

/** Amount in raw units for one side of a trade: ETH/WETH (18) for a buy, the token's decimals for a sell. */
export async function parseTradeAmount(token: Address, side: "buy" | "sell", amount: string): Promise<bigint> {
  const { viem, pc } = await clients(false);
  const decimals = side === "buy" ? 18 : Number(await pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }));
  const raw = viem.parseUnits(amount, decimals);
  if (raw <= 0n) throw new Error(`amount ${amount} rounds to zero at ${decimals} decimals`);
  return raw;
}

/** The signer's address, or null (no RPC). */
export async function giwaSignerAddress(): Promise<string | null> {
  const key = giwaSignerKey();
  if (!key) return null;
  return (await import("viem/accounts")).privateKeyToAccount(key).address;
}
