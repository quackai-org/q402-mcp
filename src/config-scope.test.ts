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
