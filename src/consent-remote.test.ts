/**
 * Remote consent (consentGateAsync inside runWithScope).
 *
 * R-1  First call issues a token into the user's shared store (no local file).
 * R-2  A valid confirm passes once; reuse is "consumed".
 * R-3  Two simultaneous confirms with one token: exactly one passes.
 * R-4  User A's token is unknown to user B.
 * R-5  Changed parameters = intent_mismatch.
 * R-6  Confirm faster than 2 s burns the token.
 * R-7  No backend or a failing backend = nothing executes (fail closed).
 * R-8  Local sandbox receipts are invisible inside a remote scope.
 */

import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runWithScope } from "./config.js";
import { consentGateAsync, _setConsentClock } from "./consent.js";
import type { RemoteConsentBackend, RemoteConsentRecord } from "./scope.js";
import { saveSandboxReceipt, getSandboxReceipt } from "./sandbox-store.js";

const KEY = "q402_live_" + "c".repeat(40);
const INTENT = { tool: "q402_pay", to: "0x" + "1".repeat(40), amount: "5", chain: "bnb" };

/** In-memory backend with an atomic claim (single JS thread = atomic Map ops). */
function memoryBackend(): RemoteConsentBackend & { records: Map<string, RemoteConsentRecord> } {
  const records = new Map<string, RemoteConsentRecord>();
  const claimed = new Set<string>();
  return {
    records,
    // These tests cover the plain two-phase flow; approval has its own suite.
    requireApproval: false,
    async put(token, record) { await Promise.resolve(); records.set(token, record); },
    async get(token) { await Promise.resolve(); return records.get(token) ?? null; },
    async claim(token) {
      await new Promise(r => setTimeout(r, Math.random() * 3));
      if (claimed.has(token)) return false;
      claimed.add(token);
      return true;
    },
  };
}

let now = Date.parse("2026-12-21T00:00:00Z");
beforeEach(() => { now = Date.parse("2026-12-21T00:00:00Z"); _setConsentClock(() => now); });
afterEach(() => _setConsentClock(null));

const inScope = <T>(be: RemoteConsentBackend | undefined, fn: () => Promise<T>) =>
  runWithScope({ Q402_MULTICHAIN_API_KEY: KEY }, fn, be ? { consent: be } : {});

describe("R-1/R-2: issue, confirm once", () => {
  test("token goes to the shared store; second use is consumed", async () => {
    const be = memoryBackend();
    const first = await inScope(be, () => consentGateAsync(INTENT, undefined));
    assert.equal(first.ok, false);
    assert.ok(!first.ok && first.reason === "needs_confirmation");
    const token = !first.ok ? first.newToken : "";
    assert.match(token, /^ct_[0-9a-f]{32}$/);
    assert.ok(be.records.has(token));
    now += 5_000;
    const ok = await inScope(be, () => consentGateAsync(INTENT, token));
    assert.equal(ok.ok, true);
    const again = await inScope(be, () => consentGateAsync(INTENT, token));
    assert.ok(!again.ok && again.reason === "consumed");
  });
});

describe("R-3: simultaneous confirms", () => {
  test("exactly one of 10 parallel confirms with the same token passes", async () => {
    const be = memoryBackend();
    const first = await inScope(be, () => consentGateAsync(INTENT, undefined));
    const token = !first.ok ? first.newToken : "";
    now += 5_000;
    const results = await Promise.all(Array.from({ length: 10 }, () => inScope(be, () => consentGateAsync(INTENT, token))));
    assert.equal(results.filter(r => r.ok).length, 1);
    assert.ok(results.filter(r => !r.ok).every(r => !r.ok && r.reason === "consumed"));
  });
});

describe("R-4: users are isolated", () => {
  test("a token issued for user A is unknown in user B's store", async () => {
    const a = memoryBackend(), b = memoryBackend();
    const first = await inScope(a, () => consentGateAsync(INTENT, undefined));
    const token = !first.ok ? first.newToken : "";
    now += 5_000;
    const r = await inScope(b, () => consentGateAsync(INTENT, token));
    assert.ok(!r.ok && r.reason === "unknown");
  });
});

describe("R-5: parameters changed after preview", () => {
  test("intent_mismatch", async () => {
    const be = memoryBackend();
    const first = await inScope(be, () => consentGateAsync(INTENT, undefined));
    const token = !first.ok ? first.newToken : "";
    now += 5_000;
    const r = await inScope(be, () => consentGateAsync({ ...INTENT, amount: "500" }, token));
    assert.ok(!r.ok && r.reason === "intent_mismatch");
  });
});

describe("R-6: too fast", () => {
  test("confirm within 2 s is refused and the token is burned", async () => {
    const be = memoryBackend();
    const first = await inScope(be, () => consentGateAsync(INTENT, undefined));
    const token = !first.ok ? first.newToken : "";
    now += 500;
    const fast = await inScope(be, () => consentGateAsync(INTENT, token));
    assert.ok(!fast.ok && fast.reason === "too_fast");
    now += 5_000;
    const later = await inScope(be, () => consentGateAsync(INTENT, token));
    assert.ok(!later.ok && later.reason === "consumed");
  });
});

describe("R-7: fail closed", () => {
  test("no backend in scope = store_unwritable and no token", async () => {
    const r = await inScope(undefined, () => consentGateAsync(INTENT, undefined));
    assert.ok(!r.ok && r.reason === "store_unwritable" && r.newToken === "");
  });
  test("backend that throws = store_unwritable", async () => {
    const be: RemoteConsentBackend = {
      put: async () => { throw new Error("kv down"); },
      get: async () => { throw new Error("kv down"); },
      claim: async () => { throw new Error("kv down"); },
    };
    const r1 = await inScope(be, () => consentGateAsync(INTENT, undefined));
    assert.ok(!r1.ok && r1.reason === "store_unwritable");
    const r2 = await inScope(be, () => consentGateAsync(INTENT, "ct_" + "0".repeat(32)));
    assert.ok(!r2.ok && r2.reason === "store_unwritable");
  });
});

describe("R-8: no local files in a remote scope", () => {
  test("a sandbox receipt saved locally is not readable inside a scope", () => {
    const dir = mkdtempSync(join(tmpdir(), "q402-scope-"));
    const path = join(dir, "sandbox.json");
    try {
      saveSandboxReceipt({
        receiptId: "rct_scope_test", createdAt: new Date().toISOString(), txHash: "0x" + "a".repeat(64), chain: "bnb",
        payer: "0x" + "1".repeat(40), recipient: "0x" + "2".repeat(40), token: "USDC", tokenAmount: "1",
        tokenAmountRaw: "1000000", method: "eip7702", sandbox: true,
      }, path);
      assert.ok(getSandboxReceipt("rct_scope_test", path));
      runWithScope({ Q402_MULTICHAIN_API_KEY: KEY }, () => {
        assert.equal(getSandboxReceipt("rct_scope_test", path), null);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("R-9 (audit M3): malformed records fail closed", () => {
  test("an unparseable issuedAt never passes", async () => {
    const be = memoryBackend();
    const first = await inScope(be, () => consentGateAsync(INTENT, undefined));
    const token = !first.ok ? first.newToken : "";
    const rec = be.records.get(token)!;
    be.records.set(token, { ...rec, issuedAt: "not-a-date" });
    now += 5_000;
    const r = await inScope(be, () => consentGateAsync(INTENT, token));
    assert.equal(r.ok, false);
  });
});

describe("R-10 (audit L1): token format checked before the backend", () => {
  test("odd tokens are unknown and never reach get()", async () => {
    const be = memoryBackend();
    let gets = 0;
    const orig = be.get.bind(be);
    be.get = async (t: string) => { gets++; return orig(t); };
    for (const t of ["../x", "ct_" + "z".repeat(32), "ct_" + "0".repeat(31), "x".repeat(5000)]) {
      const r = await inScope(be, () => consentGateAsync(INTENT, t));
      assert.ok(!r.ok && r.reason === "unknown");
    }
    assert.equal(gets, 0);
  });
});

describe("R-11 (audit L1): a record only validates for the user it was issued to", () => {
  test("same backend, different user = unknown", async () => {
    const be = memoryBackend();
    const first = await runWithScope({ Q402_MULTICHAIN_API_KEY: KEY }, () => consentGateAsync(INTENT, undefined), { consent: be });
    const token = !first.ok ? first.newToken : "";
    now += 5_000;
    const other = "q402_live_" + "9".repeat(40);
    const r = await runWithScope({ Q402_MULTICHAIN_API_KEY: other }, () => consentGateAsync(INTENT, token), { consent: be });
    assert.ok(!r.ok && r.reason === "unknown");
    const mine = await runWithScope({ Q402_MULTICHAIN_API_KEY: KEY }, () => consentGateAsync(INTENT, token), { consent: be });
    assert.equal(mine.ok, true);
  });
});
