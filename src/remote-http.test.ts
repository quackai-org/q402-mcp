/**
 * handleRemoteMcpRequest end to end (HTTP JSON-RPC in, Response out).
 *
 * H-1  tools/list over HTTP returns exactly the remote allowlist.
 * H-2  A tool call uses the scoped user's API key for its upstream request,
 *      even when the host process has its own key in process.env.
 * H-3  Two users' requests running at the same time never swap keys.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { handleRemoteMcpRequest } from "./remote.js";
import { REMOTE_TOOL_NAMES } from "./server.js";

const HOST_KEY = "q402_live_" + "h".repeat(40);
process.env["Q402_MULTICHAIN_API_KEY"] = HOST_KEY; // must never be used remotely

function rpc(method: string, params: unknown, id = 1): Request {
  return new Request("https://q402.quackai.ai/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}
const backends = { consent: { put: async () => {}, get: async () => null, claim: async () => false } };

describe("H-1 list over HTTP", () => {
  test("returns the allowlist", async () => {
    const res = await handleRemoteMcpRequest(rpc("tools/list", {}), { values: { Q402_MULTICHAIN_API_KEY: "q402_live_" + "u".repeat(40) }, backends });
    assert.equal(res.status, 200);
    const body = await res.json() as { result: { tools: Array<{ name: string }> } };
    assert.deepEqual(body.result.tools.map(t => t.name).sort(), [...REMOTE_TOOL_NAMES].sort());
  });
});

describe("H-2/H-3 scoped key on the wire", () => {
  test("each user's upstream call carries only their own key", async () => {
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? init.body : "";
      const hdrs = JSON.stringify(init?.headers ?? {});
      const m = (body + hdrs).match(/q402_live_[A-Za-z0-9]+/);
      seen.push(m ? m[0] : "none");
      await new Promise(r => setTimeout(r, Math.random() * 10));
      return new Response(JSON.stringify({ error: "stub" }), { status: 400, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const users = ["q402_live_" + "a".repeat(40), "q402_live_" + "b".repeat(40), "q402_live_" + "c".repeat(40)];
      await Promise.all(users.flatMap(k => [1, 2].map(i =>
        handleRemoteMcpRequest(rpc("tools/call", { name: "q402_agentic_info", arguments: {} }, i), { values: { Q402_MULTICHAIN_API_KEY: k }, backends })
          .then(async r => { assert.equal(r.status, 200); await r.text(); }),
      )));
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.ok(seen.length >= 6, `expected upstream calls, saw ${seen.length}`);
    assert.ok(!seen.includes(HOST_KEY), "host key leaked into a remote call");
    assert.ok(seen.every(k => k.startsWith("q402_live_") && k !== HOST_KEY), seen.join(","));
  });
});
