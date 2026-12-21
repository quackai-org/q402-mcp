/**
 * @quackai/q402-mcp - MCP server entry point (stdio transport).
 *
 * Exposes 52 tools to any MCP-compatible AI client (Claude Desktop,
 * Claude Code, OpenAI Codex CLI, Cursor, Cline, …):
 *
 *   q402_doctor             read-only, no key - first-install onboarding +
 *                           ongoing health check. AI calls this BEFORE pay /
 *                           balance whenever the user mentions setup or "is
 *                           Q402 working". Returns recommendedActions[] for
 *                           creating ~/.q402/mcp.env on first install.
 *   q402_quote              read-only, no key, no funds - gas comparison
 *   q402_balance            read-only, requires key - verify + remaining quota
 *   q402_pay                single-recipient settlement. Sandbox-default - real
 *                           TX only when API key (live tier), private key, and
 *                           Q402_ENABLE_REAL_PAYMENTS=1 all set
 *   q402_batch_pay          multi-recipient settlement (trial: 5 / paid: 20 per
 *                           call). Same chain + token across all recipients.
 *                           Same sandbox gating as q402_pay
 *   q402_receipt            read-only, no key - fetch + locally verify a Trust
 *                           Receipt
 *   q402_wallet_status      read-only, requires key - per-chain EIP-7702
 *   q402_agentic_info       read-only, requires key - Agent Wallet info + balance
 *                           delegation state across all 12 chains
 *   q402_recurring_list     read-only, requires key - list Agent Wallet's
 *                           recurring rules + status + next-run time
 *   q402_recurring_create   write, requires key - author a new recurring
 *                           rule (single-recipient via MCP path)
 *   q402_recurring_fires    read-only, requires key - past-fire history of
 *                           one rule (last 50 with tx hashes + amounts)
 *   q402_recurring_pause    write, requires key - pause an active rule
 *                           (reversible via _resume)
 *   q402_recurring_resume   write, requires key - bring a paused / stopped
 *                           rule back to active
 *   q402_recurring_skip_next write, requires key - skip ONLY the next
 *                           scheduled fire, preserve cadence
 *   q402_recurring_cancel   write, requires key - permanently stop a rule
 *   q402_clear_delegation   write, requires key - clears the EIP-7702
 *                           delegation on a chain (Q402-sponsored gas, local
 *                           signing)
 *   q402_bridge_quote       read-only, no key - CCIP bridge quote across the
 *                           eth/avax/arbitrum triangle. Surfaces fee + ETA +
 *                           token path so AI agents can preview before send.
 *   q402_bridge_send        write, requires live Multichain key - execute a
 *                           CCIP bridge from the Agent Wallet (Mode C). The
 *                           server signs ccipSend with the AES-GCM-encrypted
 *                           PK and auto-funds source-chain gas from the
 *                           user's Gas Tank. Sandbox-default; sandbox: false
 *                           + Q402_ENABLE_REAL_PAYMENTS=1 fires real bridge.
 *   q402_bridge_history     read-only, requires key - recent bridge attempts
 *                           for the caller's Agent Wallet (src/dst/amount/
 *                           CCIP msgId/status), most-recent first.
 *   q402_bridge_gas_tank    read-only, requires key - per-chain Gas Tank
 *                           native balance + auto-fund debit window so AI
 *                           can decide whether to top up before bridging.
 *   q402_yield_reserves     read-only, no key - list Q402 Yield lending
 *                           markets + supply APY. Aave V3 + Lista on BNB, Morpho + Zircuit on Base.
 *   q402_yield_positions    read-only, requires key - Agent Wallet's open
 *                           Q402 Yield positions + total supplied (USD)
 *   q402_yield_deposit      write, requires key - supply stablecoins into
 *                           Q402 Yield: Aave V3 or Lista on BNB (USDC/USDT), or Morpho on
 *                           Base (USDC). Mode C, confirm-gated, sandbox-default
 *   q402_yield_withdraw     write, requires key - withdraw out of Q402 Yield
 *                           (BNB Aave/Lista, Base Morpho; amount "max" = full). Zircuit
 *                           files a queued request instead. Mode C, confirm-gated, sandbox-default
 *   q402_yield_cancel       write, requires key - cancel a pending Zircuit withdraw
 *                           request (shares return to the position). Mode C,
 *                           confirm-gated, sandbox-default
 *   q402_request_create     write, requires key - publish a payment request
 *                           (invoice). No funds move; returns a /pay link +
 *                           req_ id. Recipient defaults to the Agent Wallet.
 *   q402_request_status     read-only, no key - look up a request by req_ id
 *                           (amount/token/chain/recipient/status). notFound
 *                           instead of throw.
 *   q402_request_pay        write, requires key - pay a request gaslessly from
 *                           the payer's own Agent Wallet (Mode C). terms come
 *                           from the request; confirm-gated like q402_pay.
 *
 * Trial-scope policy (server-enforced via API key plan): trial keys are
 * restricted to BNB Chain + USDC/USDT and capped at 5 recipients per
 * batch. Paid keys get the full 12-chain surface and 20-recipient batches.
 *
 * Configuration is read from `~/.q402/mcp.env` (created by q402_doctor
 * on first install) AND from `process.env` (process.env wins on
 * conflict). See README for the full env reference and the layered
 * security story behind the file-based default.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { CONFIG } from "./config.js";
import { PACKAGE_NAME, PACKAGE_VERSION } from "./version.js";
import { createQ402Server } from "./server.js";

async function main(): Promise<void> {
  const server = createQ402Server();
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Stdio MCP servers stay attached to the parent process; the transport keeps
  // the event loop alive until the host (Claude Desktop, Codex CLI, …) closes
  // the pipe.
  // `$$` is an escape for a literal `$` in a template literal - easy to
  // misread as a typo. The full token `$${var}` renders as `$<value>`.
  process.stderr.write(
    `${PACKAGE_NAME} v${PACKAGE_VERSION} ready (mode=${CONFIG.mode}, ` +
      `cap=$${CONFIG.maxAmountPerCallUsd}, allowlist=${CONFIG.allowedRecipients.length})\n`,
  );
}

main().catch(err => {
  process.stderr.write(`fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
