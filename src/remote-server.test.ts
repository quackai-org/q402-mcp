/**
 * Remote server surface (createQ402Server({ remote: true })).
 *
 * M-1  Remote lists exactly the allowlist; every allowlisted name is a real tool.
 * M-2  Local-only tools (doctor, private-key, GIWA, x402, travel) are hidden.
 * M-3  Calling a hidden tool remotely is refused with an install hint.
 * M-4  stdio (default) still lists every tool.
 * M-5  A tool call inside runWithScope sees the scoped user's config.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createQ402Server, REMOTE_TOOL_NAMES } from "./server.js";
import { runWithScope } from "./config.js";

async function connect(remote: boolean) {
  const server = createQ402Server({ remote });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

const LOCAL_ONLY = [
  "q402_doctor", "q402_clear_delegation", "q402_token_launch", "q402_token_quote",
  "q402_token_trade", "q402_x402_fetch", "q402_governance_analyze",
];

describe("M-1/M-2/M-4: tool lists", () => {
  test("remote = allowlist only, all real; stdio = everything", async () => {
    const full = await connect(false);
    const all = (await full.client.listTools()).tools.map(t => t.name);
    await full.close();
    const rem = await connect(true);
    const remote = (await rem.client.listTools()).tools.map(t => t.name);
    await rem.close();

    for (const n of REMOTE_TOOL_NAMES) assert.ok(all.includes(n), `allowlisted tool does not exist: ${n}`);
    assert.equal(remote.length, REMOTE_TOOL_NAMES.size);
    assert.deepEqual([...remote].sort(), [...REMOTE_TOOL_NAMES].sort());
    for (const n of LOCAL_ONLY) {
      assert.ok(all.includes(n), `expected stdio tool ${n}`);
      assert.ok(!remote.includes(n), `local-only tool leaked to remote: ${n}`);
    }
    assert.ok(all.length > remote.length);
  });
});

describe("M-3: hidden tools refused", () => {
  test("calling q402_doctor remotely returns an error, not a result", async () => {
    const r = await runWithScope({ Q402_MULTICHAIN_API_KEY: "q402_live_" + "e".repeat(40) }, async () => {
      const rem = await connect(true);
      try { return await rem.client.callTool({ name: "q402_doctor", arguments: {} }); } finally { await rem.close(); }
    });
    assert.equal(r.isError, true);
    const text = (r.content as Array<{ text: string }>)[0]!.text;
    assert.match(text, /not available on the remote Q402 server/);
  });
});

describe("M-5: scoped call", () => {
  test("q402_quote runs inside a user scope through the remote server", async () => {
    const out = await runWithScope({ Q402_MULTICHAIN_API_KEY: "q402_live_" + "d".repeat(40) }, async () => {
      const rem = await connect(true);
      try {
        return await rem.client.callTool({ name: "q402_quote", arguments: { chain: "bnb", token: "USDT", amount: "1" } });
      } finally { await rem.close(); }
    });
    assert.notEqual(out.isError, true, JSON.stringify(out.content).slice(0, 300));
  });
});

describe("M-6 (audit H1): no scope = no tool call", () => {
  test("an allowlisted tool called outside runWithScope is refused, never run on the host config", async () => {
    const rem = await connect(true);
    const r = await rem.client.callTool({ name: "q402_quote", arguments: { chain: "bnb", token: "USDT", amount: "1" } });
    await rem.close();
    assert.equal(r.isError, true);
    assert.match((r.content as Array<{ text: string }>)[0]!.text, /without a user scope/);
  });
});

describe("M-7 (audit C1): tools that move funds without the consent gate are local-only", () => {
  const UNGATED = [
    "q402_escrow_create", "q402_escrow_lock", "q402_escrow_release", "q402_escrow_dispute",
    "q402_recurring_create", "q402_recurring_resume", "q402_redstone_trigger_create",
  ];
  test("not listed and refused remotely", async () => {
    for (const n of UNGATED) assert.ok(!REMOTE_TOOL_NAMES.has(n), n);
    const r = await runWithScope({ Q402_MULTICHAIN_API_KEY: "q402_live_" + "f".repeat(40) }, async () => {
      const rem = await connect(true);
      try { return await rem.client.callTool({ name: "q402_escrow_lock", arguments: { escrowId: "esc_1", confirm: true } }); } finally { await rem.close(); }
    });
    assert.equal(r.isError, true);
    assert.match((r.content as Array<{ text: string }>)[0]!.text, /not available on the remote/);
  });
});
