/**
 * Q402 MCP server factory (shared by the stdio binary and the remote endpoint).
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { PACKAGE_NAME, PACKAGE_VERSION } from "./version.js";
import { CONFIG } from "./config.js";
import { remoteTokenLifetime } from "./consent.js";
import { isRemoteScope, scopeNotes, scopeStore } from "./scope.js";
import { QUOTE_TOOL, QuoteInputSchema, runQuote } from "./tools/quote.js";
import { PAY_TOOL, PayInputSchema, runPay } from "./tools/pay.js";
import { BATCH_PAY_TOOL, BatchPayInputSchema, runBatchPay } from "./tools/batch-pay.js";
import { BALANCE_TOOL, BalanceInputSchema, runBalance } from "./tools/balance.js";
import { RECEIPT_TOOL, ReceiptInputSchema, runReceipt } from "./tools/receipt.js";
import { WALLET_STATUS_TOOL, WalletStatusInputSchema, runWalletStatus } from "./tools/wallet-status.js";
import {
  CLEAR_DELEGATION_TOOL,
  ClearDelegationInputSchema,
  runClearDelegation,
} from "./tools/clear-delegation.js";
import { DOCTOR_TOOL, DoctorInputSchema, runDoctor } from "./tools/doctor.js";
import {
  AGENTIC_INFO_TOOL,
  AgenticInfoInputSchema,
  runAgenticInfo,
} from "./tools/agentic-info.js";
import { BRIDGE_QUOTE_TOOL,    BridgeQuoteInputSchema,    runBridgeQuote }    from "./tools/bridge-quote.js";
import { BRIDGE_SEND_TOOL,     BridgeSendInputSchema,     runBridgeSend }     from "./tools/bridge-send.js";
import { OFT_QUOTE_TOOL,       OftQuoteInputSchema,       runOftQuote }       from "./tools/oft-quote.js";
import { OFT_SEND_TOOL,        OftSendInputSchema,        runOftSend }        from "./tools/oft-send.js";
import { OFT_HISTORY_TOOL,     OftHistoryInputSchema,     runOftHistory }     from "./tools/oft-history.js";
import { BRIDGE_HISTORY_TOOL,  BridgeHistoryInputSchema,  runBridgeHistory }  from "./tools/bridge-history.js";
import { BRIDGE_GAS_TANK_TOOL, BridgeGasTankInputSchema, runBridgeGasTank } from "./tools/bridge-gas-tank.js";
import { YIELD_RESERVES_TOOL,  YieldReservesInputSchema,  runYieldReserves }  from "./tools/yield-reserves.js";
import { YIELD_POSITIONS_TOOL, YieldPositionsInputSchema, runYieldPositions } from "./tools/yield-positions.js";
import { YIELD_DEPOSIT_TOOL,   YieldDepositInputSchema,   runYieldDeposit }   from "./tools/yield-deposit.js";
import { YIELD_WITHDRAW_TOOL,  YieldWithdrawInputSchema,  runYieldWithdraw }  from "./tools/yield-withdraw.js";
import { YIELD_CANCEL_TOOL,    YieldCancelInputSchema,    runYieldCancel }    from "./tools/yield-cancel.js";
import { TOKEN_LAUNCH_TOOL,    TokenLaunchInputSchema,    runTokenLaunch }    from "./tools/token-launch.js";
import { TOKEN_QUOTE_TOOL,     TokenQuoteInputSchema,     runTokenQuote }     from "./tools/token-quote.js";
import { TOKEN_TRADE_TOOL,     TokenTradeInputSchema,     runTokenTrade }     from "./tools/token-trade.js";
import { STAKE_TOOL, StakeInputSchema, runStake, UNSTAKE_TOOL, UnstakeInputSchema, runUnstake } from "./tools/stake.js";
import { STAKE_POSITIONS_TOOL, StakePositionsInputSchema, runStakePositions } from "./tools/stake-positions.js";
import {
  RECURRING_LIST_TOOL,
  RecurringListInputSchema,
  runRecurringList,
} from "./tools/recurring-list.js";
import { MEMORY_SUMMARY_TOOL, MemorySummaryInputSchema, runMemorySummary } from "./tools/memory-summary.js";
import { VENDOR_HISTORY_TOOL, VendorHistoryInputSchema, runVendorHistory } from "./tools/vendor-history.js";
import { AGENT_SPEND_REPORT_TOOL, AgentSpendReportInputSchema, runAgentSpendReport } from "./tools/agent-spend-report.js";
import {
  RECURRING_CREATE_TOOL,
  RecurringCreateInputSchema,
  runRecurringCreate,
} from "./tools/recurring-create.js";
import {
  RECURRING_CANCEL_TOOL,
  RecurringCancelInputSchema,
  runRecurringCancel,
} from "./tools/recurring-cancel.js";
import {
  RECURRING_FIRES_TOOL,
  RecurringFiresInputSchema,
  runRecurringFires,
} from "./tools/recurring-fires.js";
import {
  RECURRING_PAUSE_TOOL,
  RecurringPauseInputSchema,
  runRecurringPause,
} from "./tools/recurring-pause.js";
import {
  RECURRING_RESUME_TOOL,
  RecurringResumeInputSchema,
  runRecurringResume,
} from "./tools/recurring-resume.js";
import {
  RECURRING_SKIP_NEXT_TOOL,
  RecurringSkipNextInputSchema,
  runRecurringSkipNext,
} from "./tools/recurring-skip-next.js";
import { REQUEST_CREATE_TOOL, RequestCreateInputSchema, runRequestCreate } from "./tools/request-create.js";
import { REQUEST_STATUS_TOOL, RequestStatusInputSchema, runRequestStatus } from "./tools/request-status.js";
import { REQUEST_PAY_TOOL,    RequestPayInputSchema,    runRequestPay }    from "./tools/request-pay.js";
import {
  ESCROW_CREATE_TOOL,  EscrowCreateInputSchema,  runEscrowCreate,
  ESCROW_STATUS_TOOL,  EscrowStatusInputSchema,  runEscrowStatus,
  ESCROW_LOCK_TOOL,    EscrowLockInputSchema,    runEscrowLock,
  ESCROW_RELEASE_TOOL, EscrowReleaseInputSchema, runEscrowRelease,
  ESCROW_REFUND_TOOL,  EscrowRefundInputSchema,  runEscrowRefund,
  ESCROW_DISPUTE_TOOL, EscrowDisputeInputSchema, runEscrowDispute,
} from "./tools/escrow.js";
import {
  REDSTONE_FEEDS_TOOL,          RedstoneFeedsInputSchema,          runRedstoneFeeds,
  REDSTONE_TRIGGER_CREATE_TOOL, RedstoneTriggerCreateInputSchema, runRedstoneTriggerCreate,
  REDSTONE_TRIGGER_LIST_TOOL,   RedstoneTriggerListInputSchema,   runRedstoneTriggerList,
  REDSTONE_TRIGGER_CANCEL_TOOL, RedstoneTriggerCancelInputSchema, runRedstoneTriggerCancel,
} from "./tools/redstone-trigger.js";
import {
  TRAVEL_SEARCH_HOTELS_TOOL,
  SearchHotelsInputSchema,
  runSearchHotels,
} from "./tools/travel-search-hotels.js";
import {
  TRAVEL_GET_QUOTE_TOOL,
  GetQuoteInputSchema,
  runGetQuote,
} from "./tools/travel-get-quote.js";
import {
  TRAVEL_BOOK_HOTEL_TOOL,
  BookHotelInputSchema,
  runBookHotel,
} from "./tools/travel-book-hotel.js";
import {
  TRAVEL_GET_BOOKING_STATUS_TOOL,
  GetBookingStatusInputSchema,
  runGetBookingStatus,
} from "./tools/travel-get-booking-status.js";
import {
  X402_FETCH_TOOL,
  X402FetchInputSchema,
  runX402Fetch,
} from "./tools/x402-fetch.js";
import {
  GOVERNANCE_ANALYZE_TOOL,
  GovernanceAnalyzeInputSchema,
  runGovernanceAnalyze,
} from "./tools/governance-analyze.js";

const APPROVAL_NEXT_STEP =
  "Nothing was sent yet. Show the user this Q402 link with the payment details. They press Approve there, or, if they " +
  "ask you to and you can use their browser, open the link, check every recipient and amount, and press Approve for them. " +
  "Then call the same tool again with the same arguments and the consentToken.";

/** "~120 seconds" / "~120s" -> how long a token really lasts for this caller. */
function tokenLifetimeText(s: string): string {
  const real = remoteTokenLifetime();
  return real ? s.replace(/~120 ?s(?:econds)?\b/g, real) : s;
}

/**
 * Some tools return plain text instead of going through jsonText. Make sure
 * the approval link still reaches the user, or the request could never be
 * approved.
 */
function withApprovalNote<T>(res: T): T {
  const url = scopeNotes()?.approvalUrl;
  const raw = (res as { content?: unknown })?.content;
  if (!url || !Array.isArray(raw)) return res;
  const content: unknown[] = raw.map((c: unknown) =>
    !!c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string"
      ? { ...(c as object), text: tokenLifetimeText((c as { text: string }).text) }
      : c,
  );
  res = { ...(res as object), content } as T;
  const shown = content.some(
    c => !!c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" && (c as { text: string }).text.includes(url),
  );
  if (shown) return res;
  const note = { type: "text" as const, text: JSON.stringify({ approvalRequired: { url, nextStep: APPROVAL_NEXT_STEP } }, null, 2) };
  return { ...(res as object), content: [note, ...content] } as T;
}

function jsonText(value: unknown): { type: "text"; text: string } {
  // Remote: when a preview needs the user's approval on the Q402 page, put the
  // link and the next step at the top of whatever the tool returned.
  const url = scopeNotes()?.approvalUrl;
  if (url && value && typeof value === "object" && !Array.isArray(value)) {
    value = {
      approvalRequired: {
        url,
        nextStep: APPROVAL_NEXT_STEP,
      },
      ...(value as Record<string, unknown>),
    };
  }
  return { type: "text", text: JSON.stringify(value, null, 2) };
}

/**
 * Tools the remote (HTTP) endpoint exposes. Only Agent Wallet (Mode C,
 * server-signed) and read-only tools: nothing that needs a private key on
 * the user's machine, no local-setup tool (doctor), no GIWA testnet tools,
 * no x402 client signing, no travel booking.
 */
export const REMOTE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "q402_quote", "q402_balance", "q402_pay", "q402_batch_pay", "q402_receipt",
  // wallet_status is local-key only (it tells users to set Q402_PRIVATE_KEY).
  "q402_agentic_info",
  "q402_memory_summary", "q402_vendor_history", "q402_agent_spend_report",
  // recurring_create / recurring_resume start future payouts with only confirm:true
  // (no preview -> consent token), so they stay local-only until they get the gate.
  // pause / skip_next stay local with resume (can't be undone remotely), and so
  // does cancel: it can't be undone anywhere and has no consent gate.
  "q402_recurring_list", "q402_recurring_fires",
  "q402_bridge_quote", "q402_bridge_send", "q402_bridge_history", "q402_bridge_gas_tank",
  "q402_oft_quote", "q402_oft_send", "q402_oft_history",
  "q402_yield_reserves", "q402_yield_positions", "q402_yield_deposit", "q402_yield_withdraw", "q402_yield_cancel",
  "q402_stake", "q402_unstake", "q402_stake_positions",
  // request_create publishes a payable invoice to any recipient without a
  // consent gate -> local-only for now.
  "q402_request_status", "q402_request_pay",
  // escrow create/lock/release/dispute and redstone_trigger_create move or commit
  // funds on confirm:true alone -> local-only until gated.
  // refund only returns funds to the buyer after the timeout.
  "q402_escrow_status", "q402_escrow_refund",
  // redstone_trigger_cancel is permanent and ungated -> local-only.
  "q402_redstone_feeds", "q402_redstone_trigger_list",
]);

/** Remote tools that go through the consent gate (and so the approval page). */
const REMOTE_APPROVAL_TOOLS: ReadonlySet<string> = new Set([
  "q402_pay", "q402_batch_pay", "q402_request_pay", "q402_bridge_send", "q402_oft_send",
  "q402_yield_deposit", "q402_yield_withdraw", "q402_yield_cancel", "q402_stake", "q402_unstake",
]);

/**
 * Remote listing: the shared descriptions are written for the local install
 * (env vars, local keys). Say up front how the remote server differs so the
 * model doesn't send the user off to edit config files.
 */
function remoteToolView<T extends { name: string; description?: string }>(t: T): T {
  const lead =
    "[Remote Q402] Runs on Q402's server for the signed-in account and its Agent Wallet (server-signed, no local key). " +
    "Setup is already done: ignore any text below about environment variables, Q402_PRIVATE_KEY or installing. " +
    (REMOTE_APPROVAL_TOOLS.has(t.name)
      ? "Moving funds also needs Approve on the q402.quackai.ai page linked in the result (approvalRequired.url), pressed by the user or by you when they ask. "
      : "");
  // The arguments' descriptions mention the token lifetime too.
  const view = JSON.parse(tokenLifetimeText(JSON.stringify(t))) as T;
  return { ...view, description: lead + (view.description ?? "") };
}

export interface CreateServerOptions {
  /** true = remote HTTP endpoint: list/accept only REMOTE_TOOL_NAMES. */
  remote?: boolean;
}

/**
 * Build the Q402 MCP server (tool list + tool router) without a transport.
 * The stdio binary (index.ts) connects it to stdin/stdout; the remote
 * endpoint connects it to Streamable HTTP and runs each call inside
 * runWithScope() for the signed-in user.
 */
export function createQ402Server(opts: CreateServerOptions = {}): Server {
  // Fail safe: a server built without { remote: true } but used inside a user
  // scope still behaves as remote.
  const isRemote = () => opts.remote === true || isRemoteScope();
  const server = new Server(
    { name: PACKAGE_NAME, version: PACKAGE_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: ([
      // doctor first - it's the bootstrap tool: any "set up Q402" / "is Q402
      // working" prompt should land here before quote/balance/pay are tried.
      DOCTOR_TOOL,
      QUOTE_TOOL,
      BALANCE_TOOL,
      PAY_TOOL,
      BATCH_PAY_TOOL,
      RECEIPT_TOOL,
      WALLET_STATUS_TOOL,
      AGENTIC_INFO_TOOL,
      MEMORY_SUMMARY_TOOL,
      VENDOR_HISTORY_TOOL,
      AGENT_SPEND_REPORT_TOOL,
      RECURRING_LIST_TOOL,
      RECURRING_CREATE_TOOL,
      RECURRING_FIRES_TOOL,
      RECURRING_PAUSE_TOOL,
      RECURRING_RESUME_TOOL,
      RECURRING_SKIP_NEXT_TOOL,
      RECURRING_CANCEL_TOOL,
      CLEAR_DELEGATION_TOOL,
      // CCIP bridge surface - USDC routing on the eth/avax/arbitrum
      // triangle. Bridge_send goes LIVE on Mode C since 0.8.10 (Mode A/B
      // still fall through to sandbox since the route's API-key auth
      // path only exists for the server-managed Agent Wallet). History
      // + Gas Tank tools remain dashboard-pointer until session-binding
      // exposes owner-sig auth from MCP.
      BRIDGE_QUOTE_TOOL,
      BRIDGE_SEND_TOOL,
      BRIDGE_HISTORY_TOOL,
      BRIDGE_GAS_TANK_TOOL,
      OFT_QUOTE_TOOL,
      OFT_SEND_TOOL,
      OFT_HISTORY_TOOL,
      // Q402 Yield surface - read-only curated lending market list + the
      // Agent Wallet's own positions. No funds move; positions auths via
      // the live Multichain apiKey (x-api-key header), reserves is public.
      YIELD_RESERVES_TOOL,
      YIELD_POSITIONS_TOOL,
      // Q402 Yield WRITE surface - supply / withdraw the Agent Wallet's
      // stablecoin to/from a curated lending venue. MOVES FUNDS, so both gate on confirm:true
      // (like q402_pay). Mode C: apiKey in the body, server signs the supply
      // / withdraw with the encrypted key.
      YIELD_DEPOSIT_TOOL,
      YIELD_WITHDRAW_TOOL,
      // Zircuit (base) withdrawals are queued; cancel a pending request.
      YIELD_CANCEL_TOOL,
      // Ammora token launches on GIWA Sepolia (testnet): launch a token on a
      // WETH bonding curve, quote it, and buy / sell it. Signed locally by the
      // GIWA signer key; launch + trade are confirm-gated like q402_pay.
      TOKEN_LAUNCH_TOOL,
      TOKEN_QUOTE_TOOL,
      TOKEN_TRADE_TOOL,
      // Gasless Q (QuackAI) staking into QuackAiStake on BNB (server-signed).
      // stake (incl. "max"), per-record unstake (exit by index / all matured),
      // and a read-only positions snapshot (indices + exitable flags).
      STAKE_TOOL,
      UNSTAKE_TOOL,
      STAKE_POSITIONS_TOOL,
      // Payment Requests - the receive side. create publishes an invoice
      // (no funds move, apiKey only), status is a public id lookup, pay
      // settles a request gaslessly from the payer's own Agent Wallet
      // (Mode C, confirm-gated like q402_pay). Enables agent-to-agent billing.
      REQUEST_CREATE_TOOL,
      REQUEST_STATUS_TOOL,
      ESCROW_CREATE_TOOL,
      ESCROW_STATUS_TOOL,
      ESCROW_LOCK_TOOL,
      ESCROW_RELEASE_TOOL,
      ESCROW_REFUND_TOOL,
      ESCROW_DISPUTE_TOOL,
      REQUEST_PAY_TOOL,
      // RedStone data-event triggers - arm a gasless payout on a NAV / price
      // feed crossing (edge-latched, fires once per crossing). feeds is no-key
      // discovery; create/list/cancel are Mode C. OFF by default server-side
      // (REDSTONE_ENABLED) - writes return REDSTONE_DISABLED until enabled.
      REDSTONE_FEEDS_TOOL,
      REDSTONE_TRIGGER_CREATE_TOOL,
      REDSTONE_TRIGGER_LIST_TOOL,
      REDSTONE_TRIGGER_CANCEL_TOOL,
      // Generic x402 client — fetches any URL and handles HTTP 402 payment-required
      // responses automatically (EIP-3009 Base USDC only, buyer-side only, no relay).
      X402_FETCH_TOOL,
      // Semantic wrapper: paid governance proposal analysis via x402.
      GOVERNANCE_ANALYZE_TOOL,
    ] as Array<{ name: string; description?: string }>)
      .filter(t => !isRemote() || REMOTE_TOOL_NAMES.has(t.name))
      .map(t => (isRemote() ? remoteToolView(t) : t)),
  }));

  server.setRequestHandler(CallToolRequestSchema, async req => {
    // Each call gets its own notes: calls batched into one HTTP request run
    // side by side in one scope and must not swap approval links.
    const run = async () => withApprovalNote(await routeCall(req.params.name, req.params.arguments));
    const scope = scopeStore.getStore();
    return scope ? scopeStore.run({ ...scope, notes: {} }, run) : run();
  });

  async function routeCall(name: string, args: Record<string, unknown> | undefined) {
    if (opts.remote === true && !isRemoteScope()) {
      // Never fall back to the host's own config / file stores.
      return { isError: true, content: [jsonText({ error: "remote call without a user scope", tool: name })] };
    }
    if (isRemote() && !REMOTE_TOOL_NAMES.has(name)) {
      return {
        isError: true,
        content: [jsonText({ error: `${name} is not available on the remote Q402 server. Install the local MCP (npx -y @quackai/q402-mcp) to use it.`, tool: name })],
      };
    }
    // Remote: walletId is shown on the approval page, so it must be a plain
    // address, never free text.
    const wid = (args as { walletId?: unknown } | undefined)?.walletId;
    if (isRemote() && wid !== undefined && wid !== "" && (typeof wid !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(wid))) {
      return { isError: true, content: [jsonText({ error: "walletId must be a 0x wallet address", tool: name })] };
    }
    // Name the paying wallet when the caller didn't: the approval page then
    // shows its address, and the payment keeps using that wallet even if the
    // account's default changes before it runs.
    if (isRemote() && REMOTE_APPROVAL_TOOLS.has(name) && !wid && CONFIG.walletId) {
      args = { ...args, walletId: CONFIG.walletId };
    }
    try {
      switch (name) {
        case "q402_doctor": {
          DoctorInputSchema.parse(args ?? {});
          return { content: [jsonText(await runDoctor())] };
        }
        case "q402_quote": {
          const parsed = QuoteInputSchema.parse(args ?? {});
          return { content: [jsonText(runQuote(parsed))] };
        }
        case "q402_balance": {
          BalanceInputSchema.parse(args ?? {});
          return { content: [jsonText(await runBalance())] };
        }
        case "q402_pay": {
          const parsed = PayInputSchema.parse(args ?? {});
          return { content: [jsonText(await runPay(parsed))] };
        }
        case "q402_batch_pay": {
          const parsed = BatchPayInputSchema.parse(args ?? {});
          return { content: [jsonText(await runBatchPay(parsed))] };
        }
        case "q402_receipt": {
          const parsed = ReceiptInputSchema.parse(args ?? {});
          return { content: [jsonText(await runReceipt(parsed))] };
        }
        case "q402_wallet_status": {
          WalletStatusInputSchema.parse(args ?? {});
          return { content: [jsonText(await runWalletStatus())] };
        }
        case "q402_clear_delegation": {
          const parsed = ClearDelegationInputSchema.parse(args ?? {});
          return { content: [jsonText(await runClearDelegation(parsed))] };
        }
        case "q402_agentic_info": {
          // Forward the parsed input so the optional `walletId` override
          // reaches `runAgenticInfo` - without this multi-wallet owners
          // always saw the env-default wallet regardless of what they
          // typed into the tool call.
          const parsed = AgenticInfoInputSchema.parse(args ?? {});
          return { content: [jsonText(await runAgenticInfo(parsed))] };
        }
        case "q402_memory_summary": {
          const parsed = MemorySummaryInputSchema.parse(args ?? {});
          return { content: [jsonText(await runMemorySummary(parsed))] };
        }
        case "q402_vendor_history": {
          const parsed = VendorHistoryInputSchema.parse(args ?? {});
          return { content: [jsonText(await runVendorHistory(parsed))] };
        }
        case "q402_agent_spend_report": {
          const parsed = AgentSpendReportInputSchema.parse(args ?? {});
          return { content: [jsonText(await runAgentSpendReport(parsed))] };
        }
        case "q402_recurring_list": {
          const parsed = RecurringListInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRecurringList(parsed))] };
        }
        case "q402_recurring_create": {
          const parsed = RecurringCreateInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRecurringCreate(parsed))] };
        }
        case "q402_recurring_cancel": {
          const parsed = RecurringCancelInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRecurringCancel(parsed))] };
        }
        case "q402_recurring_fires": {
          const parsed = RecurringFiresInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRecurringFires(parsed))] };
        }
        case "q402_recurring_pause": {
          const parsed = RecurringPauseInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRecurringPause(parsed))] };
        }
        case "q402_recurring_resume": {
          const parsed = RecurringResumeInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRecurringResume(parsed))] };
        }
        case "q402_recurring_skip_next": {
          const parsed = RecurringSkipNextInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRecurringSkipNext(parsed))] };
        }
        case "q402_bridge_quote": {
          const parsed = BridgeQuoteInputSchema.parse(args ?? {});
          return await runBridgeQuote(parsed);
        }
        case "q402_bridge_send": {
          const parsed = BridgeSendInputSchema.parse(args ?? {});
          return await runBridgeSend(parsed);
        }
        case "q402_oft_quote": {
          const parsed = OftQuoteInputSchema.parse(args ?? {});
          return await runOftQuote(parsed);
        }
        case "q402_oft_send": {
          const parsed = OftSendInputSchema.parse(args ?? {});
          return await runOftSend(parsed);
        }
        case "q402_oft_history": {
          const parsed = OftHistoryInputSchema.parse(args ?? {});
          return await runOftHistory(parsed);
        }
        case "q402_bridge_history": {
          const parsed = BridgeHistoryInputSchema.parse(args ?? {});
          return await runBridgeHistory(parsed);
        }
        case "q402_bridge_gas_tank": {
          const parsed = BridgeGasTankInputSchema.parse(args ?? {});
          return await runBridgeGasTank(parsed);
        }
        case "q402_yield_reserves": {
          const parsed = YieldReservesInputSchema.parse(args ?? {});
          return await runYieldReserves(parsed);
        }
        case "q402_yield_positions": {
          const parsed = YieldPositionsInputSchema.parse(args ?? {});
          return await runYieldPositions(parsed);
        }
        case "q402_yield_deposit": {
          const parsed = YieldDepositInputSchema.parse(args ?? {});
          return await runYieldDeposit(parsed);
        }
        case "q402_yield_withdraw": {
          const parsed = YieldWithdrawInputSchema.parse(args ?? {});
          return await runYieldWithdraw(parsed);
        }
        case "q402_yield_cancel": {
          const parsed = YieldCancelInputSchema.parse(args ?? {});
          return await runYieldCancel(parsed);
        }
        case "q402_token_launch": {
          return await runTokenLaunch(TokenLaunchInputSchema.parse(args ?? {}));
        }
        case "q402_token_quote": {
          return await runTokenQuote(TokenQuoteInputSchema.parse(args ?? {}));
        }
        case "q402_token_trade": {
          return await runTokenTrade(TokenTradeInputSchema.parse(args ?? {}));
        }
        case "q402_stake": {
          const parsed = StakeInputSchema.parse(args ?? {});
          return await runStake(parsed);
        }
        case "q402_unstake": {
          const parsed = UnstakeInputSchema.parse(args ?? {});
          return await runUnstake(parsed);
        }
        case "q402_stake_positions": {
          const parsed = StakePositionsInputSchema.parse(args ?? {});
          return await runStakePositions(parsed);
        }
        case "q402_request_create": {
          const parsed = RequestCreateInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRequestCreate(parsed))] };
        }
        case "q402_request_status": {
          const parsed = RequestStatusInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRequestStatus(parsed))] };
        }
        case "q402_escrow_create": {
          return { content: [jsonText(await runEscrowCreate(EscrowCreateInputSchema.parse(args ?? {})))] };
        }
        case "q402_escrow_status": {
          return { content: [jsonText(await runEscrowStatus(EscrowStatusInputSchema.parse(args ?? {})))] };
        }
        case "q402_escrow_lock": {
          return { content: [jsonText(await runEscrowLock(EscrowLockInputSchema.parse(args ?? {})))] };
        }
        case "q402_escrow_release": {
          return { content: [jsonText(await runEscrowRelease(EscrowReleaseInputSchema.parse(args ?? {})))] };
        }
        case "q402_escrow_refund": {
          return { content: [jsonText(await runEscrowRefund(EscrowRefundInputSchema.parse(args ?? {})))] };
        }
        case "q402_escrow_dispute": {
          return { content: [jsonText(await runEscrowDispute(EscrowDisputeInputSchema.parse(args ?? {})))] };
        }
        case "q402_request_pay": {
          const parsed = RequestPayInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRequestPay(parsed))] };
        }
        case "q402_redstone_feeds": {
          RedstoneFeedsInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRedstoneFeeds())] };
        }
        case "q402_redstone_trigger_create": {
          const parsed = RedstoneTriggerCreateInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRedstoneTriggerCreate(parsed))] };
        }
        case "q402_redstone_trigger_list": {
          const parsed = RedstoneTriggerListInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRedstoneTriggerList(parsed))] };
        }
        case "q402_redstone_trigger_cancel": {
          const parsed = RedstoneTriggerCancelInputSchema.parse(args ?? {});
          return { content: [jsonText(await runRedstoneTriggerCancel(parsed))] };
        }
        case "travel_search_hotels": {
          const parsed = SearchHotelsInputSchema.parse(args ?? {});
          return { content: [jsonText(await runSearchHotels(parsed))] };
        }
        case "travel_get_quote": {
          const parsed = GetQuoteInputSchema.parse(args ?? {});
          return { content: [jsonText(await runGetQuote(parsed))] };
        }
        case "travel_book_hotel": {
          const parsed = BookHotelInputSchema.parse(args ?? {});
          return { content: [jsonText(await runBookHotel(parsed))] };
        }
        case "travel_get_booking_status": {
          const parsed = GetBookingStatusInputSchema.parse(args ?? {});
          return { content: [jsonText(await runGetBookingStatus(parsed))] };
        }
        case "q402_x402_fetch": {
          const parsed = X402FetchInputSchema.parse(args ?? {});
          return { content: [jsonText(await runX402Fetch(parsed))] };
        }
        case "q402_governance_analyze": {
          const parsed = GovernanceAnalyzeInputSchema.parse(args ?? {});
          return { content: [jsonText(await runGovernanceAnalyze(parsed))] };
        }
        default:
          return {
            isError: true,
            content: [jsonText({ error: `unknown tool: ${name}` })],
          };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [jsonText({ error: message, tool: name })],
      };
    }
  }

  return server;
}

/** The only factory a remote host should use: remote mode can't be forgotten. */
export function createRemoteQ402Server(): Server {
  return createQ402Server({ remote: true });
}
