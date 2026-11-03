/**
 * q402_token_quote - READ-ONLY (testnet). Quotes an exact-input buy or sell of
 * an Ammora-launched token on its GIWA Sepolia bonding curve, with the curve's
 * graduation progress and the GIWA signer's balances. No funds move.
 */

import { z } from "zod";
import { quoteToken, tokenUrl } from "../giwa/ammora.js";

export const TokenQuoteInputSchema = z.object({
  token: z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe("Token address (from q402_token_launch)"),
  side: z.enum(["buy", "sell"]).describe("buy = spend WETH for the token, sell = spend the token for WETH"),
  amount: z.string().regex(/^(?=.*[1-9])\d{1,24}(\.\d{1,18})?$/).describe("Exact input: ETH/WETH for a buy, tokens for a sell"),
  wallet: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().describe("Wallet to show balances for. Defaults to the GIWA signer."),
});

export const TOKEN_QUOTE_TOOL = {
  name: "q402_token_quote",
  description:
    "READ-ONLY (testnet) - quotes a buy or sell of an Ammora-launched token on GIWA Sepolia (chain 91342). " +
    "Returns the exact-input output, fee, how close the curve is to graduating, and the wallet's ETH / WETH / " +
    "token balances. Buy amounts are in ETH (WETH), sell amounts are in tokens. No funds move.",
  inputSchema: {
    type: "object" as const,
    properties: {
      token: { type: "string" as const, description: "Token address." },
      side: { type: "string" as const, enum: ["buy", "sell"], description: "buy (WETH in) or sell (tokens in)." },
      amount: { type: "string" as const, description: "Exact input amount: ETH for a buy, tokens for a sell." },
      wallet: { type: "string" as const, description: "Optional wallet for balances (default: GIWA signer)." },
    },
    required: ["token", "side", "amount"],
  },
};

export async function runTokenQuote(input: z.infer<typeof TokenQuoteInputSchema>) {
  try {
    const q = await quoteToken({ token: input.token as `0x${string}`, side: input.side, amount: input.amount, wallet: input.wallet as `0x${string}` | undefined });
    return { content: [{ type: "text" as const, text: JSON.stringify({ ...q, link: tokenUrl(q.token) }, null, 2) }] };
  } catch (e) {
    return { content: [{ type: "text" as const, text: `Quote failed: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
  }
}
