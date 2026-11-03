/**
 * q402_token_trade - WRITE (testnet). Buys or sells an Ammora-launched token on
 * its GIWA Sepolia bonding curve. A buy wraps any missing WETH from ETH first;
 * approvals are exact-amount. Same sandbox + two-phase consent as the launch.
 */

import { z } from "zod";
import { consentGate } from "../consent.js";
import { GIWA, giwaSignerAddress, parseTradeAmount, quoteToken, tokenUrl, tradeOnCurve, txUrl } from "../giwa/ammora.js";

export const TokenTradeInputSchema = z.object({
  token: z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe("Token address (from q402_token_launch)"),
  side: z.enum(["buy", "sell"]).describe("buy = spend ETH/WETH for the token, sell = spend the token for WETH"),
  amount: z.string().regex(/^(?=.*[1-9])\d{1,24}(\.\d{1,18})?$/).describe("Exact input: ETH for a buy, tokens for a sell"),
  slippageBps: z.number().int().min(1).max(1000).default(100).describe("Max slippage in bps (default 100 = 1%)"),
  sandbox: z.boolean().optional().describe("Sandbox mode (default true). Set false for a real GIWA Sepolia trade."),
  confirm: z.boolean().optional().describe("Must be true (with the consentToken) for a real trade."),
  consentToken: z.string().optional().describe("Consent token from the preview."),
});

export const TOKEN_TRADE_TOOL = {
  name: "q402_token_trade",
  description:
    "WRITE (testnet) - buys or sells an Ammora-launched token on its GIWA Sepolia bonding curve (chain 91342). " +
    "Exact input: a buy spends ETH (wrapped to WETH automatically), a sell spends tokens and returns WETH. " +
    "Signed by the local GIWA signer key; gas is GIWA Sepolia faucet ETH, no real funds. Use q402_token_quote " +
    "first to show the expected output. " +
    "\n\n" +
    "REQUIRES CONFIRMATION - call FIRST without confirm to get a preview and a consentToken, show it to the " +
    "user, then re-call with sandbox:false, confirm:true AND the consentToken.",
  inputSchema: {
    type: "object" as const,
    properties: {
      token: { type: "string" as const, description: "Token address." },
      side: { type: "string" as const, enum: ["buy", "sell"], description: "buy (ETH in) or sell (tokens in)." },
      amount: { type: "string" as const, description: "Exact input amount: ETH for a buy, tokens for a sell." },
      slippageBps: { type: "number" as const, description: "Max slippage in bps (default 100)." },
      sandbox: { type: "boolean" as const, description: "Sandbox mode (default true)." },
      confirm: { type: "boolean" as const, description: "Must be true for a real trade." },
      consentToken: { type: "string" as const, description: "Consent token from the preview." },
    },
    required: ["token", "side", "amount"],
  },
};

type Input = z.infer<typeof TokenTradeInputSchema>;
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

export async function runTokenTrade(input: Input) {
  if (input.sandbox !== false) {
    return text(JSON.stringify({ sandbox: true, chain: GIWA.name, ...input, note: "Sandbox response, nothing was sent. Re-call with sandbox:false to preview a real GIWA Sepolia trade." }, null, 2));
  }

  const signer = await giwaSignerAddress();
  if (!signer) return text("No GIWA signer key configured. Set Q402_GIWA_PRIVATE_KEY in ~/.q402/mcp.env (a testnet-only key funded from a GIWA Sepolia faucet).");
  const consent = consentGate({ t: "giwa_trade", from: signer.toLowerCase(), token: input.token.toLowerCase(), side: input.side, amount: input.amount, slip: input.slippageBps }, input.consentToken);
  if (input.confirm !== true || !consent.ok) {
    try {
      const q = await quoteToken({ token: input.token as `0x${string}`, side: input.side, amount: input.amount, wallet: signer as `0x${string}` });
      const inAsset = input.side === "buy" ? "ETH" : q.symbol;
      const outAsset = input.side === "buy" ? q.symbol : "WETH";
      return text(
        `Will ${input.side} on ${GIWA.name} from ${signer}: ${q.amountIn} ${inAsset} -> about ${q.amountOut} ${outAsset} ` +
          `(fee ${q.fee} ${q.feeAsset}, max slippage ${input.slippageBps / 100}%). Curve ${q.graduationProgressBps / 100}% of the way to graduation. ` +
          `Balances: ${JSON.stringify(q.walletBalances)}. Testnet only.\n\n` +
          `Confirm with the user, then re-call with sandbox:false, confirm:true AND consentToken="${consent.ok ? "" : consent.newToken}".`,
      );
    } catch (e) {
      return { ...text(`Preview failed: ${e instanceof Error ? e.message : String(e)}`), isError: true };
    }
  }

  try {
    const token = input.token as `0x${string}`;
    const r = await tradeOnCurve({ token, side: input.side, amountRaw: await parseTradeAmount(token, input.side, input.amount), slippageBps: input.slippageBps });
    return text(JSON.stringify({
      chain: GIWA.name,
      token: input.token,
      ...r,
      links: {
        token: tokenUrl(input.token),
        swapTx: txUrl(r.swapTx),
        ...(r.wrapTx ? { wrapTx: txUrl(r.wrapTx) } : {}),
        ...(r.approveTx ? { approveTx: txUrl(r.approveTx) } : {}),
      },
    }, null, 2));
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { ...text(`Trade failed: ${why}. Any ETH already wrapped for this buy stays in the wallet as WETH; check balances with q402_token_quote before retrying.`), isError: true };
  }
}
