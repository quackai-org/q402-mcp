/**
 * q402_token_launch - WRITE (testnet). Launches a token on GIWA Sepolia through
 * the Ammora SDK: the agent creates the token on an enabled Ammora launch Config
 * (a WETH bonding curve) and can make the first buy in the same call.
 *
 * Signed locally by the GIWA signer key (see src/giwa/ammora.ts); gas is GIWA
 * Sepolia faucet ETH. Sandbox by default; a live launch needs sandbox:false +
 * confirm:true + the consentToken from the preview.
 */

import { z } from "zod";
import { consentGateAsync } from "../consent.js";
import { errorText, FIRST_BUY_SLIPPAGE_BPS, GIWA, GiwaTxError, giwaSignerAddress, launchConfigId, launchToken, readLaunchConfig, tokenUrl, txUrl } from "../giwa/ammora.js";

const ETH_AMOUNT_RE = /^(?=.*[1-9])\d{1,6}(\.\d{1,18})?$/;

export const TokenLaunchInputSchema = z.object({
  name: z.string().trim().min(1).max(32).describe("Token name, e.g. 'Quack Agent'"),
  symbol: z.string().trim().regex(/^[A-Za-z0-9]{1,10}$/, "symbol must be 1-10 letters or digits").transform(s => s.toUpperCase()).describe("Ticker, 1-10 letters or digits"),
  description: z.string().max(280).optional().describe("Optional one-line description stored in the token metadata"),
  metadataURI: z.string().max(512).optional().describe("Optional metadata URI (ipfs:// or https://). Defaults to inline JSON built from name/symbol/description."),
  firstBuyEth: z.string().regex(ETH_AMOUNT_RE).optional().describe("Optional first buy right after launch, in ETH (wrapped to WETH), e.g. '0.0005'"),
  configId: z.string().regex(/^\d+$/).optional().describe("Ammora launch Config id. Defaults to Q402_GIWA_LAUNCH_CONFIG_ID or 21."),
  sandbox: z.boolean().optional().describe("Sandbox mode (default true). Set false for a real GIWA Sepolia launch."),
  confirm: z.boolean().optional().describe("Must be true (with the consentToken) for a real launch."),
  consentToken: z.string().optional().describe("Consent token from the preview."),
});

export const TOKEN_LAUNCH_TOOL = {
  name: "q402_token_launch",
  description:
    "WRITE (testnet) - launches a new token on GIWA Sepolia (chain 91342) through the Ammora SDK. The token " +
    "starts on an Ammora bonding curve priced in WETH; anyone can buy or sell it there (q402_token_trade) until " +
    "it raises the Config's graduation threshold and moves to a pool. Optionally makes the first buy in the same " +
    "call (firstBuyEth). The launching wallet is the token's creator and earns the Config's creator share of " +
    "trading fees. Signed by the local GIWA signer key (Q402_GIWA_PRIVATE_KEY); gas is GIWA Sepolia faucet ETH, " +
    "no real funds. " +
    "\n\n" +
    "REQUIRES CONFIRMATION - call FIRST without confirm to get a preview and a consentToken, show it to the " +
    "user, then re-call with sandbox:false, confirm:true AND the consentToken.",
  inputSchema: {
    type: "object" as const,
    properties: {
      name: { type: "string" as const, description: "Token name (1-32 chars)." },
      symbol: { type: "string" as const, description: "Ticker, 1-10 letters or digits." },
      description: { type: "string" as const, description: "Optional one-line description for the token metadata." },
      metadataURI: { type: "string" as const, description: "Optional metadata URI (ipfs:// or https://)." },
      firstBuyEth: { type: "string" as const, description: "Optional first buy in ETH right after launch, e.g. '0.0005'." },
      configId: { type: "string" as const, pattern: "^[0-9]+$", description: "Ammora launch Config id (default 21)." },
      sandbox: { type: "boolean" as const, description: "Sandbox mode (default true)." },
      confirm: { type: "boolean" as const, description: "Must be true for a real launch." },
      consentToken: { type: "string" as const, description: "Consent token from the preview." },
    },
    required: ["name", "symbol"],
  },
};

type Input = z.infer<typeof TokenLaunchInputSchema>;
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (o: unknown) => text(JSON.stringify(o, null, 2));

function metadataFor(input: Input): string {
  if (input.metadataURI) return input.metadataURI;
  const meta = { name: input.name, symbol: input.symbol, description: input.description ?? "", launchedBy: "Q402 MCP (Quack AI) via Ammora" };
  return `data:application/json;base64,${Buffer.from(JSON.stringify(meta)).toString("base64")}`;
}

export async function runTokenLaunch(input: Input) {
  const configId = launchConfigId(input.configId);
  const firstBuyWei = input.firstBuyEth ? (await import("viem")).parseEther(input.firstBuyEth) : null;

  if (input.sandbox !== false) {
    return json({
      sandbox: true,
      chain: GIWA.name,
      name: input.name,
      symbol: input.symbol,
      configId: configId.toString(),
      firstBuyEth: input.firstBuyEth ?? null,
      note: "Sandbox response, nothing was sent. Re-call with sandbox:false to preview a real GIWA Sepolia launch.",
    });
  }

  let signer: string | null;
  try {
    signer = await giwaSignerAddress();
  } catch (e) {
    return { ...text(errorText(e)), isError: true };
  }
  if (!signer) return text("No GIWA signer key configured. Set Q402_GIWA_PRIVATE_KEY in ~/.q402/mcp.env (a testnet-only key funded from a GIWA Sepolia faucet).");
  const intent = { t: "giwa_launch", from: signer.toLowerCase(), name: input.name, symbol: input.symbol, meta: metadataFor(input), cfg: configId.toString(), buy: input.firstBuyEth ?? null };
  // A token is only spent on an actual confirm; any other call previews and issues a fresh one.
  const gate = input.confirm === true && input.consentToken ? await consentGateAsync(intent, input.consentToken) : null;
  if (!gate?.ok) {
    const why = gate && !gate.ok ? `The consent token was not accepted (${gate.reason}), so nothing was sent. Fresh preview:\n\n` : "";
    try {
      const cfg = await readLaunchConfig(configId);
      if (!cfg.enabled) return text(`Ammora launch Config ${cfg.configId} is disabled. Pass another configId.`);
      if (cfg.quoteToken.toLowerCase() !== "0x4200000000000000000000000000000000000006") return text(`Ammora launch Config ${cfg.configId} is not a WETH Config. Pass another configId.`);
      const consent = await consentGateAsync(intent, undefined);
      const { raw: _raw, ...config } = cfg;
      return text(
        why +
        `Will launch ${input.name} (${input.symbol}) on ${GIWA.name} from ${signer} using Ammora Config ${cfg.configId} ` +
          `(WETH curve, ${cfg.tokenDecimals} decimals, graduates at ${cfg.graduationThresholdWeth} WETH, creator gets ` +
          `${cfg.creatorFeeShareBps / 100}% of the non-protocol trading fees)` +
          (input.firstBuyEth
            ? `, then buy ${input.firstBuyEth} ETH of it in a second transaction (max slippage ${FIRST_BUY_SLIPPAGE_BPS / 100}% from a fresh quote; another wallet can trade in between).`
            : ".") +
          ` Testnet only, gas is faucet ETH.\n\nConfig: ${JSON.stringify(config)}\n\n` + // chain-copy-allow: GIWA Sepolia is a testnet by definition; Ammora token tools have no mainnet path
          `Confirm with the user, then re-call with sandbox:false, confirm:true AND consentToken="${consent.ok ? "" : consent.newToken}".`,
      );
    } catch (e) {
      return { ...text(`Preview failed: ${errorText(e)}`), isError: true };
    }
  }

  try {
    const r = await launchToken({ name: input.name, symbol: input.symbol, metadataURI: metadataFor(input), configId, firstBuyWei });
    return json({
      chain: GIWA.name,
      ...r,
      links: {
        token: tokenUrl(r.token),
        launchTx: txUrl(r.launchTx),
        ...(r.firstBuy ? { firstBuyTx: txUrl(r.firstBuy.swapTx) } : {}),
      },
      ...(r.firstBuyError ? { note: "The token launched; only the first buy did not complete. Do not launch again. Check firstBuySent before buying with q402_token_trade." } : {}),
    });
  } catch (e) {
    if (e instanceof GiwaTxError) {
      const lines = e.sent.map(s => `- ${s.step}: ${s.status} ${txUrl(s.hash)}`).join("\n");
      return { ...text(`Launch did not complete: ${errorText(e)}\nAlready sent:\n${lines}\nDo not launch again until these are checked.`), isError: true };
    }
    return { ...text(`Launch not sent: ${errorText(e)}`), isError: true };
  }
}
