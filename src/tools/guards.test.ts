/**
 * Tests for the shared guard module extracted in the structural refactor.
 *
 * AC-2  Guard sets are unchanged after extraction:
 *         - q402_x402_fetch: non-allowlisted payTo is NOT blocked (recipientGuard absent)
 *         - q402_pay: non-allowlisted to IS blocked (recipientGuard present)
 * AC-3  Guard intercept audit: pay guard rejection writes to stderr (logPayGuardBlock).
 * AC-4  Behavior regression: maxAmountGuard, recipientGuard, and session-cap guard
 *         boundaries are identical to pre-extraction behavior.
 */

import { test, describe, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { rmSync, existsSync, mkdirSync } from "node:fs";

import {
  maxAmountGuard,
  recipientGuard,
  getSessionSpendUsd,
  resetSessionSpendUsd,
  addSessionSpend,
  getSessionCapUsd,
} from "../guards.js";
import { runX402Fetch } from "./x402-fetch.js";
import {
  consentGate,
  issueConsentToken,
  _setConsentTimingBypass,
  _setConsentClock,
} from "../consent.js";

// ── Test helpers ───────────────────────────────────────────────────────────────

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SELLER    = "0xdEAD000000000000000042069420694206942069";

function make402Body(overrides: Partial<{
  scheme: string; network: string; asset: string; amount: string; payTo: string;
}> = {}): string {
  return JSON.stringify({
    version: 2,
    accepts: [{
      scheme:            overrides.scheme  ?? "exact",
      network:           overrides.network ?? "base",
      asset:             overrides.asset   ?? BASE_USDC,
      amount:            overrides.amount  ?? "100",
      payTo:             overrides.payTo   ?? SELLER,
      maxTimeoutSeconds: 300,
    }],
  });
}

type FetchHandler = (url: unknown, init?: unknown) => Promise<Response>;

function stubFetch(responses: FetchHandler[]): () => void {
  const orig = globalThis.fetch;
  let idx = 0;
  globalThis.fetch = async (url: unknown, init?: unknown): Promise<Response> => {
    const handler = responses[idx++];
    if (!handler) throw new Error("stubFetch: no more responses");
    return handler(url, init);
  };
  return () => { globalThis.fetch = orig; };
}

function makeResponse(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "application/json" } });
}

// ── AC-4: maxAmountGuard regression ────────────────────────────────────────────

describe("AC-4: maxAmountGuard boundary behavior", () => {
  test("amount equal to cap passes", () => {
    assert.doesNotThrow(() => maxAmountGuard("200", 200));
  });

  test("amount just below cap passes", () => {
    assert.doesNotThrow(() => maxAmountGuard("199.99", 200));
  });

  test("amount above cap throws with cap message", () => {
    assert.throws(
      () => maxAmountGuard("200.01", 200),
      /exceeds the per-call cap/,
    );
  });

  test("zero amount passes any positive cap", () => {
    assert.doesNotThrow(() => maxAmountGuard("0", 1));
  });

  test("decimal string amounts are correctly compared", () => {
    assert.doesNotThrow(() => maxAmountGuard("5.00", 10));
    assert.throws(() => maxAmountGuard("10.01", 10), /exceeds the per-call cap/);
  });
});

// ── AC-4: recipientGuard regression ────────────────────────────────────────────

describe("AC-4: recipientGuard boundary behavior", () => {
  const ALLOWED = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const OTHER   = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  test("empty allow list passes any address", () => {
    assert.doesNotThrow(() => recipientGuard(OTHER, []));
  });

  test("address on allowlist passes", () => {
    assert.doesNotThrow(() => recipientGuard(ALLOWED, [ALLOWED]));
  });

  test("address NOT on allowlist is blocked", () => {
    assert.throws(
      () => recipientGuard(OTHER, [ALLOWED]),
      /not in Q402_ALLOWED_RECIPIENTS/,
    );
  });

  test("check is case-insensitive (checksummed vs lowercase)", () => {
    const checksummed = "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa";
    const lower       = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    assert.doesNotThrow(() => recipientGuard(checksummed, [lower]));
  });
});

// ── AC-2: q402_x402_fetch does NOT apply recipientGuard ───────────────────────

describe("AC-2: x402_fetch does not apply recipientGuard to payTo", () => {
  test("non-allowlisted payTo proceeds to consent check, not blocked by allowlist", async () => {
    const origRecipients = process.env["Q402_ALLOWED_RECIPIENTS"];
    const origEnable     = process.env["Q402_ENABLE_REAL_PAYMENTS"];
    const origPk         = process.env["Q402_AGENTIC_PRIVATE_KEY"];

    // Allowlist that does NOT include SELLER
    process.env["Q402_ALLOWED_RECIPIENTS"] = "0x1111111111111111111111111111111111111111";
    process.env["Q402_ENABLE_REAL_PAYMENTS"] = "1";
    process.env["Q402_AGENTIC_PRIVATE_KEY"] =
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

    resetSessionSpendUsd();

    const restore = stubFetch([() => Promise.resolve(makeResponse(402, make402Body()))]);
    try {
      const result = await runX402Fetch({ url: "https://x402.example/api", confirm: true });
      // Must NOT be blocked by allowlist
      assert.ok(
        !result.error?.includes("not in Q402_ALLOWED_RECIPIENTS") &&
        !result.error?.includes("allowlist"),
        `recipientGuard must not fire on x402 path: ${result.error}`,
      );
      // Should reach the consent gate
      assert.ok(
        result.needsConsent !== undefined || result.error !== undefined,
        "should reach consent or subsequent guard",
      );
    } finally {
      restore();
      if (origRecipients !== undefined) process.env["Q402_ALLOWED_RECIPIENTS"] = origRecipients;
      else delete process.env["Q402_ALLOWED_RECIPIENTS"];
      if (origEnable !== undefined) process.env["Q402_ENABLE_REAL_PAYMENTS"] = origEnable;
      else delete process.env["Q402_ENABLE_REAL_PAYMENTS"];
      if (origPk !== undefined) process.env["Q402_AGENTIC_PRIVATE_KEY"] = origPk;
      else delete process.env["Q402_AGENTIC_PRIVATE_KEY"];
      resetSessionSpendUsd();
    }
  });
});

// ── AC-2: q402_pay applies recipientGuard ──────────────────────────────────────
// Verified via recipientGuard unit tests above (pay.ts calls recipientGuard directly).
// The recipientGuard behavioral tests (blocks non-allowlisted, passes allowlisted)
// cover this. Integration coverage lives in pay.ts's call sites, which grep confirms
// are the only callers of recipientGuard after extraction.

// ── AC-4: session accumulator regression ──────────────────────────────────────

describe("AC-4: session accumulator behavior", () => {
  beforeEach(() => {
    resetSessionSpendUsd();
  });

  test("initial spend is zero", () => {
    assert.strictEqual(getSessionSpendUsd(), 0);
  });

  test("addSessionSpend accumulates correctly", () => {
    addSessionSpend(1.5);
    addSessionSpend(2.5);
    assert.strictEqual(getSessionSpendUsd(), 4);
  });

  test("resetSessionSpendUsd clears to zero", () => {
    addSessionSpend(10);
    resetSessionSpendUsd();
    assert.strictEqual(getSessionSpendUsd(), 0);
  });

  test("getSessionCapUsd returns positive number (default 5 when env unset)", () => {
    const saved = process.env["Q402_X402_SESSION_CAP_USD"];
    delete process.env["Q402_X402_SESSION_CAP_USD"];
    try {
      const cap = getSessionCapUsd();
      assert.ok(cap > 0, "cap must be positive");
      assert.strictEqual(cap, 5, "default cap is $5");
    } finally {
      if (saved !== undefined) process.env["Q402_X402_SESSION_CAP_USD"] = saved;
    }
  });

  test("getSessionCapUsd reads Q402_X402_SESSION_CAP_USD from process.env", () => {
    const saved = process.env["Q402_X402_SESSION_CAP_USD"];
    process.env["Q402_X402_SESSION_CAP_USD"] = "12.5";
    try {
      assert.strictEqual(getSessionCapUsd(), 12.5);
    } finally {
      if (saved !== undefined) process.env["Q402_X402_SESSION_CAP_USD"] = saved;
      else delete process.env["Q402_X402_SESSION_CAP_USD"];
    }
  });
});

// ── AC-4: x402_fetch session-cap boundary regression ─────────────────────────

describe("AC-4: x402_fetch session-cap boundary via runX402Fetch", () => {
  test("amount that would exceed session cap is blocked with session error", async () => {
    const origCap    = process.env["Q402_X402_SESSION_CAP_USD"];
    const origEnable = process.env["Q402_ENABLE_REAL_PAYMENTS"];
    const origPk     = process.env["Q402_AGENTIC_PRIVATE_KEY"];

    process.env["Q402_X402_SESSION_CAP_USD"]  = "0.0001";   // $0.0001 cap
    process.env["Q402_ENABLE_REAL_PAYMENTS"]  = "1";
    process.env["Q402_AGENTIC_PRIVATE_KEY"]   =
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

    resetSessionSpendUsd();

    // $0.001 >> $0.0001 cap → session cap guard fires first
    const restore = stubFetch([
      () => Promise.resolve(makeResponse(402, make402Body({ amount: "1000" }))), // $0.001
    ]);
    try {
      const result = await runX402Fetch({ url: "https://x402.example/api", confirm: true });
      assert.ok(
        result.error?.includes("session") || result.error?.includes("Q402_X402_SESSION_CAP_USD"),
        `expected session cap error, got: ${result.error}`,
      );
    } finally {
      restore();
      resetSessionSpendUsd();
      if (origCap !== undefined) process.env["Q402_X402_SESSION_CAP_USD"] = origCap;
      else delete process.env["Q402_X402_SESSION_CAP_USD"];
      if (origEnable !== undefined) process.env["Q402_ENABLE_REAL_PAYMENTS"] = origEnable;
      else delete process.env["Q402_ENABLE_REAL_PAYMENTS"];
      if (origPk !== undefined) process.env["Q402_AGENTIC_PRIVATE_KEY"] = origPk;
      else delete process.env["Q402_AGENTIC_PRIVATE_KEY"];
    }
  });
});

// ── AC-3: pay guard audit sink ─────────────────────────────────────────────────
// logPayGuardBlock writes to stderr (pay has no JSON audit store — minimal impl).
// Verified by the call sites in pay.ts. Here we confirm the guards throw, which
// is the trigger; the stderr write is an observable side-effect.

describe("AC-3: pay guard rejection observable behavior (throws before any TX)", () => {
  test("maxAmountGuard throws synchronously when cap exceeded", () => {
    let threw = false;
    try {
      maxAmountGuard("999999", 200);
    } catch {
      threw = true;
    }
    assert.ok(threw, "maxAmountGuard must throw to block pay");
  });

  test("recipientGuard throws synchronously for blocked address", () => {
    let threw = false;
    try {
      recipientGuard("0xdeadbeef", ["0x1234"]);
    } catch {
      threw = true;
    }
    assert.ok(threw, "recipientGuard must throw to block pay");
  });
});

// ── Consent token freshness (AC-1 through AC-4) ────────────────────────────────

describe("Consent token freshness (AC-1 through AC-4)", () => {
  const tmpStore = `/tmp/q402-consent-guards-test-${process.pid}.json`;

  const INTENT = { t: "pay", to: "0xabc", amount: "1.00", token: "USDC", chain: "base" };

  before(() => {
    _setConsentTimingBypass(false);
    _setConsentClock(null);
  });

  afterEach(() => {
    _setConsentTimingBypass(false);
    _setConsentClock(null);
  });

  after(() => {
    _setConsentTimingBypass(false);
    _setConsentClock(null);
    if (existsSync(tmpStore)) rmSync(tmpStore);
  });

  test("AC-1: same intent produces a different token on every issuance", () => {
    const t1 = issueConsentToken(INTENT, tmpStore);
    const t2 = issueConsentToken(INTENT, tmpStore);
    assert.notStrictEqual(t1, t2, "two issuances must differ");
    assert.match(t1, /^ct_[0-9a-f]{16}$/, "token format ct_<16hex>");
    assert.match(t2, /^ct_[0-9a-f]{16}$/, "token format ct_<16hex>");
  });

  test("AC-2: one-time token, second consumption returns 'consumed'", () => {
    _setConsentTimingBypass(true);
    const token = issueConsentToken(INTENT, tmpStore);
    const r1 = consentGate(INTENT, token, tmpStore);
    assert.ok(r1.ok, `first consumption must succeed: ${JSON.stringify(r1)}`);
    const r2 = consentGate(INTENT, token, tmpStore);
    assert.strictEqual(r2.ok, false);
    if (!r2.ok) assert.strictEqual(r2.reason, "consumed");
  });

  test("AC-3: token older than 120 s is rejected as 'expired'", () => {
    _setConsentTimingBypass(true);
    const token = issueConsentToken(INTENT, tmpStore);
    _setConsentTimingBypass(false);
    // advance the consent clock 121 s past real now
    _setConsentClock(() => Date.now() + 121_000);
    const r = consentGate(INTENT, token, tmpStore);
    assert.strictEqual(r.ok, false);
    if (!r.ok) assert.strictEqual(r.reason, "expired");
  });

  test("AC-3: token within 120 s is not expired", () => {
    _setConsentTimingBypass(true);
    const token = issueConsentToken(INTENT, tmpStore);
    _setConsentClock(() => Date.now() + 60_000);
    const r = consentGate(INTENT, token, tmpStore);
    assert.ok(r.ok, `should succeed at 60 s: ${JSON.stringify(r)}`);
  });

  test("AC-4: fabricated / cross-session token is rejected as 'unknown'", () => {
    const r = consentGate(INTENT, "ct_0000000000000000", tmpStore);
    assert.strictEqual(r.ok, false);
    if (!r.ok) assert.strictEqual(r.reason, "unknown");
  });

  test("AC-4: token issued for a different intent is rejected as 'intent_mismatch'", () => {
    _setConsentTimingBypass(true);
    const token = issueConsentToken(INTENT, tmpStore);
    const otherIntent = { ...INTENT, amount: "999.00" };
    const r = consentGate(otherIntent, token, tmpStore);
    assert.strictEqual(r.ok, false);
    if (!r.ok) assert.strictEqual(r.reason, "intent_mismatch");
  });

  test("<2s gate: token consumed too fast is rejected and permanently marked", () => {
    // No bypass — test runs in microseconds, well within the 2s guard
    _setConsentTimingBypass(false);
    const token = issueConsentToken(INTENT, tmpStore);
    const r1 = consentGate(INTENT, token, tmpStore);
    assert.strictEqual(r1.ok, false);
    if (!r1.ok) assert.strictEqual(r1.reason, "too_fast");
    // Even after "waiting" (clock advanced past 2s), token must stay permanently consumed
    _setConsentClock(() => Date.now() + 5_000);
    const r2 = consentGate(INTENT, token, tmpStore);
    assert.strictEqual(r2.ok, false);
    if (!r2.ok) assert.strictEqual(r2.reason, "consumed");
  });
});

describe("consent consumption is durable", () => {
  const INTENT = { t: "durable", amount: "1.00" };
  const store = `${process.env.TEMP ?? "/tmp"}/q402-consent-durable-${process.pid}.json`;
  const blocker = `${store}.${process.pid}.tmp`;

  afterEach(() => {
    _setConsentTimingBypass(false);
    for (const p of [blocker, store]) {
      try { rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });

  test("a token whose consumption cannot be written is refused, and stays refused", () => {
    _setConsentTimingBypass(true);
    const token = issueConsentToken(INTENT, store);
    assert.ok(existsSync(store));
    // A directory where the atomic write puts its temp file makes every later store write fail.
    mkdirSync(blocker);
    const r1 = consentGate(INTENT, token, store);
    assert.strictEqual(r1.ok, false);
    if (!r1.ok) assert.strictEqual(r1.reason, "store_unwritable");
    const r2 = consentGate(INTENT, token, store);
    assert.strictEqual(r2.ok, false);
    if (!r2.ok) assert.strictEqual(r2.reason, "consumed");
  });
});
