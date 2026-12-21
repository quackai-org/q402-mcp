/**
 * Remote MCP request scope (runWithScope).
 *
 * S-1  Outside a scope, CONFIG is the stdio config (unchanged behaviour).
 * S-2  Inside a scope, CONFIG and resolveApiKey use only that user's values.
 * S-3  Two overlapping requests never see each other's keys.
 * S-4  Inside a scope, server env (process.env) is invisible to envValue().
 * S-5  The per-request CONFIG can't be modified.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { CONFIG, runWithScope, envValue, isRemoteScope, resolveApiKey } from "./config.js";
import { getVerdictFromCache, setVerdictInCache } from "./tools/precheck.js";

const KEY_A = "q402_live_" + "a".repeat(40);
const KEY_B = "q402_live_" + "b".repeat(40);

describe("S-1: no scope = stdio config", () => {
  test("isRemoteScope() is false and CONFIG keeps its stdio value", () => {
    assert.equal(isRemoteScope(), false);
    assert.notEqual(CONFIG.multichainApiKey, KEY_A);
  });
});

describe("S-2: scope supplies the user's config", () => {
  test("CONFIG and resolveApiKey read the scoped key", () => {
    runWithScope({ Q402_MULTICHAIN_API_KEY: KEY_A }, () => {
      assert.equal(isRemoteScope(), true);
      assert.equal(CONFIG.multichainApiKey, KEY_A);
      assert.equal(CONFIG.apiKey, KEY_A);
      assert.equal(CONFIG.apiKeyKind, "live");
      assert.equal(CONFIG.privateKey, null);
      const r = resolveApiKey("eth", "multichain");
      assert.equal(r.apiKey, KEY_A);
    });
  });
  test("remote scope never turns on the travel live adapter", () => {
    const prev = process.env["TRAVEL_MODE"];
    process.env["TRAVEL_MODE"] = "live";
    try {
      runWithScope({ Q402_MULTICHAIN_API_KEY: KEY_A }, () => assert.equal(CONFIG.travelMode, "mock"));
    } finally {
      if (prev === undefined) delete process.env["TRAVEL_MODE"]; else process.env["TRAVEL_MODE"] = prev;
    }
  });
});

describe("S-3: overlapping requests stay isolated", () => {
  test("two interleaved async scopes each see only their own key", async () => {
    const seen: string[] = [];
    const run = (key: string, delays: number[]) =>
      runWithScope({ Q402_MULTICHAIN_API_KEY: key }, async () => {
        for (const d of delays) {
          await new Promise(r => setTimeout(r, d));
          seen.push(`${key === KEY_A ? "A" : "B"}:${CONFIG.multichainApiKey === key ? "ok" : "LEAK"}`);
        }
      });
    await Promise.all([run(KEY_A, [5, 1, 7, 2]), run(KEY_B, [1, 6, 2, 5])]);
    assert.equal(seen.length, 8);
    assert.ok(seen.every(s => s.endsWith(":ok")), seen.join(","));
  });
});

describe("S-4: server env is hidden inside a scope", () => {
  test("envValue() only returns scoped values", () => {
    process.env["Q402_SCOPE_TEST_SECRET"] = "server-secret";
    try {
      assert.equal(envValue("Q402_SCOPE_TEST_SECRET"), "server-secret");
      runWithScope({ Q402_MULTICHAIN_API_KEY: KEY_A }, () => {
        assert.equal(envValue("Q402_SCOPE_TEST_SECRET"), undefined);
        assert.equal(envValue("PATH"), undefined);
        assert.equal(envValue("Q402_MULTICHAIN_API_KEY"), KEY_A);
      });
    } finally {
      delete process.env["Q402_SCOPE_TEST_SECRET"];
    }
  });
  test("a server-side Q402_PRIVATE_KEY never reaches a scoped CONFIG", () => {
    runWithScope({ Q402_MULTICHAIN_API_KEY: KEY_B }, () => {
      assert.equal(CONFIG.privateKey, null);
      assert.equal(CONFIG.agenticPrivateKey, null);
    });
  });
});

describe("S-5: scoped CONFIG is read-only", () => {
  test("assigning inside a scope throws", () => {
    runWithScope({ Q402_MULTICHAIN_API_KEY: KEY_A }, () => {
      assert.throws(() => { (CONFIG as unknown as Record<string, unknown>)["apiKey"] = KEY_B; }, /read-only/);
      assert.equal(CONFIG.apiKey, KEY_A);
    });
  });
});

describe("S-6 (audit M1): only allowlisted user values reach a scope", () => {
  test("private keys, relay URL and unknown keys are dropped", () => {
    const pk = "0x" + "1".repeat(64);
    runWithScope({
      Q402_MULTICHAIN_API_KEY: KEY_A,
      Q402_PRIVATE_KEY: pk,
      Q402_AGENTIC_PRIVATE_KEY: pk,
      Q402_GIWA_PRIVATE_KEY: pk,
      Q402_RELAY_BASE_URL: "http://169.254.169.254/latest",
      TRAVEL_MODE: "live",
    }, () => {
      assert.equal(CONFIG.privateKey, null);
      assert.equal(CONFIG.agenticPrivateKey, null);
      assert.equal(envValue("Q402_PRIVATE_KEY"), undefined);
      assert.equal(envValue("Q402_GIWA_PRIVATE_KEY"), undefined);
      assert.equal(envValue("Q402_RELAY_BASE_URL"), undefined);
      assert.equal(CONFIG.relayBaseUrl, "https://q402.quackai.ai/api");
      assert.equal(CONFIG.apiKey, KEY_A);
    });
  });
  test("the host (not the user) can set the relay base", () => {
    runWithScope({ Q402_MULTICHAIN_API_KEY: KEY_A }, () => {
      assert.equal(CONFIG.relayBaseUrl, "https://preview.example/api");
    }, {}, { relayBaseUrl: "https://preview.example/api/" });
  });
});

describe("S-7 (audit L2): scoped config is deeply read-only", () => {
  test("allowedRecipients can't be mutated", () => {
    runWithScope({ Q402_MULTICHAIN_API_KEY: KEY_A, Q402_ALLOWED_RECIPIENTS: "0x" + "2".repeat(40) }, () => {
      assert.throws(() => (CONFIG.allowedRecipients as string[]).push("0x" + "3".repeat(40)));
      assert.equal(CONFIG.allowedRecipients.length, 1);
    });
  });
});

describe("S-8 (audit M2): no shared precheck cache across remote users", () => {
  test("a verdict cached in one scope is invisible in another", () => {
    const addr = "0x" + "4".repeat(40);
    const verdict = { risk: "low", flags: [], checkedAt: new Date().toISOString(), source: "test" } as never;
    runWithScope({ Q402_MULTICHAIN_API_KEY: KEY_A }, () => setVerdictInCache(addr, verdict));
    runWithScope({ Q402_MULTICHAIN_API_KEY: KEY_B }, () => assert.equal(getVerdictFromCache(addr), null));
  });
});
