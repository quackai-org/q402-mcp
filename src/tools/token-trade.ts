/**
 * q402_token_trade - WRITE (testnet). Buys or sells an Ammora-launched token on
 * its GIWA Sepolia bonding curve. A buy wraps any missing WETH from ETH first;
 * approvals are exact-amount. Same sandbox + two-phase consent as the launch,
 * and the consent binds the minimum output shown in the preview: if the price
 * has moved below it by execution time, nothing is sent.
 */

import { z } from "zod";
import { consentGateAsync } from "../consent.js";
import { errorText, GIWA, GiwaTxError, giwaSignerAddress, parseAmount, quoteToken, tokenUrl, tradeDecimals, tradeOnCurve, txUrl } from "../giwa/ammora.js";

const AMOUNT_RE = /^(?=.*[1-9])\d{1,24}(\.\d{1,18})?$/;

export const TokenTradeInputSchema = z.object({
  token: z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe("Token address (from q402_token_launch)"),
  side: z.enum(["buy", "sell"]).describe("buy = spend ETH/WETH for the token, sell = spend the token for WETH"),
  amount: z.string().regex(AMOUNT_RE).describe("Exact input: ETH for a buy, tokens for a sell"),
  slippageBps: z.number().int().min(1).max(1000).default(100).describe("Max slippage in bps (default 100 = 1%)"),
  minAmountOut: z.string().regex(AMOUNT_RE).optional().describe("Minimum output from the preview. Pass it back unchanged with the consentToken."),
  sandbox: z.boolean().optional().describe("Sandbox mode (default true). Set false for a real GIWA Sepolia trade."),
  confirm: z.boolean().optional().describe("Must be true (with the consentToken) for a real trade."),
  consentToken: z.string().optional().describe("Consent token from the preview."),
});

export const TOKEN_TRADE_TOOL = {
  name: "q402_token_trade",
  description:
    "WRITE (testnet) - buys or sells an Ammora-launched token on its GIWA Sepolia bonding curve (chain 91342). " +
    "Exact input: a buy spends ETH (wrapped to WETH automatically), a sell spends tokens and returns WETH. " +
    "Signed by the local GIWA key (Q402_GIWA_PRIVATE_KEY); gas is GIWA Sepolia faucet ETH, no real funds. " +
    "\n\n" +
    "REQUIRES CONFIRMATION - call FIRST with sandbox:false and no confirm to get a preview with a minAmountOut and a " +
    "consentToken, show it to the user, then re-call with confirm:true, the same minAmountOut AND the consentToken. " +
    "If the price has moved below minAmountOut by then, nothing is sent.",
  inputSchema: {
    type: "object" as const,
    properties: {
      token: { type: "string" as const, description: "Token address." },
      side: { type: "string" as const, enum: ["buy", "sell"], description: "buy (ETH in) or sell (tokens in)." },
      amount: { type: "string" as const, description: "Exact input amount: ETH for a buy, tokens for a sell." },
      slippageBps: { type: "number" as const, description: "Max slippage in bps (default 100)." },
      minAmountOut: { type: "string" as const, description: "Minimum output from the preview; pass back unchanged with the consentToken." },
      sandbox: { type: "boolean" as const, description: "Sandbox mode (default true)." },
      confirm: { type: "boolean" as const, description: "Must be true for a real trade." },
      consentToken: { type: "string" as const, description: "Consent token from the preview." },
    },
    required: ["token", "side", "amount"],
  },
};

type Input = z.infer<typeof TokenTradeInputSchema>;
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

const intentFor = (input: Input, from: string, minOut: string) =>
  ({ t: "giwa_trade", from: from.toLowerCase(), token: input.token.toLowerCase(), side: input.side, amount: input.amount, slip: input.slippageBps, min: minOut });

export async function runTokenTrade(input: Input) {
  if (input.sandbox !== false) {
    return text(JSON.stringify({ sandbox: true, chain: GIWA.name, ...input, note: "Sandbox response, nothing was sent. Re-call with sandbox:false to preview a real GIWA Sepolia trade." }, null, 2));
  }

  let signer: string | null;
  try {
    signer = await giwaSignerAddress();
  } catch (e) {
    return { ...text(errorText(e)), isError: true };
  }
  if (!signer) return text("No GIWA signer key configured. Set Q402_GIWA_PRIVATE_KEY in ~/.q402/mcp.env (a testnet-only key funded from a GIWA Sepolia faucet).");
  const token = input.token as `0x${string}`;

  // Execute only when the caller echoes the previewed minimum together with its token.
  let why = "";
  if (input.confirm === true && input.consentToken) {
    const minOut = input.minAmountOut;
    const consent = minOut ? await consentGateAsync(intentFor(input, signer, minOut), input.consentToken) : null;
    if (!consent?.ok) why = `The consent token was not accepted (${consent && !consent.ok ? consent.reason : "minAmountOut missing"}), so nothing was sent. Fresh preview:\n\n`;
    if (consent?.ok && minOut) {
      try {
        const { inDecimals, outDecimals } = await tradeDecimals(token, input.side);
        const r = await tradeOnCurve({
          token,
          side: input.side,
          amountRaw: await parseAmount(input.amount, inDecimals),
          slippageBps: input.slippageBps,
          minAmountOutRaw: await parseAmount(minOut, outDecimals),
        });
        return text(JSON.stringify({
          chain: GIWA.name,
          token: input.token,
          ...r,
          links: { token: tokenUrl(input.token), swapTx: txUrl(r.swapTx), ...Object.fromEntries(r.sent.filter(s => s.step !== "swap").map(s => [`${s.step}Tx`, txUrl(s.hash)])) },
        }, null, 2));
      } catch (e) {
        return { ...text(failureText(e)), isError: true };
      }
    }
  }

  // Preview: quote now, bind the floor it implies, hand back a token.
  try {
    const q = await quoteToken({ token, side: input.side, amount: input.amount, slippageBps: input.slippageBps, wallet: signer as `0x${string}` });
    const consent = await consentGateAsync(intentFor(input, signer, q.minAmountOut), undefined);
    const inAsset = input.side === "buy" ? "ETH" : q.symbol;
    const outAsset = input.side === "buy" ? q.symbol : "WETH";
    return text(
      why +
      `Will ${input.side} on ${GIWA.name} from ${signer}:${q.amountIn} ${inAsset} -> about ${q.amountOut} ${outAsset}, ` +
        `at least ${q.minAmountOut} ${outAsset} (fee ${q.fee} ${q.feeAsset}, max slippage ${input.slippageBps / 100}%). ` +
        `Curve ${q.graduationProgressBps / 100}% of the way to graduation. Balances: ${JSON.stringify(q.walletBalances)}. Testnet only.\n\n` + // chain-copy-allow: GIWA Sepolia is a testnet by definition; Ammora token tools have no mainnet path
        `Confirm with the user, then re-call with sandbox:false, confirm:true, minAmountOut="${q.minAmountOut}" AND consentToken="${consent.ok ? "" : consent.newToken}".`,
    );
  } catch (e) {
    return { ...text(`Preview failed: ${errorText(e)}`), isError: true };
  }
}

function failureText(e: unknown): string {
  if (e instanceof GiwaTxError) {
    const lines = e.sent.map(s => `- ${s.step}: ${s.status} ${txUrl(s.hash)}`).join("\n");
    return `Trade did not complete: ${errorText(e)}\nAlready sent:\n${lines}\nDo not retry until these are checked. Any ETH wrapped here stays in the wallet as WETH.`;
  }
  return `Trade not sent: ${errorText(e)}`;
}
