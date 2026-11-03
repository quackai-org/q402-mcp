/**
 * q402_token_launch / q402_token_quote / q402_token_trade - schema + sandbox (no network).
 *   - names, tickers, addresses and amounts are validated before anything runs
 *   - the default call is a sandbox response that never touches GIWA
 *   - the JSON schema and the Zod schema accept the same fields
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { TokenLaunchInputSchema, TOKEN_LAUNCH_TOOL, runTokenLaunch } from "./token-launch.js";
import { TokenQuoteInputSchema, TOKEN_QUOTE_TOOL } from "./token-quote.js";
import { TokenTradeInputSchema, TOKEN_TRADE_TOOL, runTokenTrade } from "./token-trade.js";

const TOKEN = "0x103597a27034A0338792eA3209C1B6Aa06F1e1fC";

describe("q402_token_launch schema", () => {
  test("uppercases the ticker and keeps optional fields optional", () => {
    const p = TokenLaunchInputSchema.parse({ name: "Quack Agent", symbol: "qagent" });
    assert.equal(p.symbol, "QAGENT");
    assert.equal(p.firstBuyEth, undefined);
  });

  test("rejects a bad ticker, an empty name and a zero or malformed first buy", () => {
    assert.throws(() => TokenLaunchInputSchema.parse({ name: "x", symbol: "TOO-LONG-TICKER" }));
    assert.throws(() => TokenLaunchInputSchema.parse({ name: "   ", symbol: "OK" }));
    assert.throws(() => TokenLaunchInputSchema.parse({ name: "x", symbol: "OK", firstBuyEth: "0" }));
    assert.throws(() => TokenLaunchInputSchema.parse({ name: "x", symbol: "OK", firstBuyEth: "0.000" }));
    assert.throws(() => TokenLaunchInputSchema.parse({ name: "x", symbol: "OK", firstBuyEth: "-1" }));
    assert.throws(() => TokenLaunchInputSchema.parse({ name: "x", symbol: "OK", configId: "abc" }));
  });

  test("JSON schema lists the same properties as the Zod schema", () => {
    assert.deepEqual(Object.keys(TOKEN_LAUNCH_TOOL.inputSchema.properties).sort(), Object.keys(TokenLaunchInputSchema.shape).sort());
    assert.deepEqual(TOKEN_LAUNCH_TOOL.inputSchema.required, ["name", "symbol"]);
  });

  test("the default call is a sandbox response", async () => {
    const r = await runTokenLaunch(TokenLaunchInputSchema.parse({ name: "Quack Agent", symbol: "QAGENT", firstBuyEth: "0.0005" }));
    const body = JSON.parse(r.content[0]?.text ?? "{}");
    assert.equal(body.sandbox, true);
    assert.equal(body.symbol, "QAGENT");
    assert.equal(body.firstBuyEth, "0.0005");
  });
});

describe("q402_token_quote / q402_token_trade schema", () => {
  test("accepts a token address, a side and a positive decimal amount", () => {
    const q = TokenQuoteInputSchema.parse({ token: TOKEN, side: "buy", amount: "0.001" });
    assert.equal(q.side, "buy");
    const t = TokenTradeInputSchema.parse({ token: TOKEN, side: "sell", amount: "1000" });
    assert.equal(t.slippageBps, 100);
  });

  test("rejects a bad address, an unknown side, a zero amount and out-of-range slippage", () => {
    assert.throws(() => TokenQuoteInputSchema.parse({ token: "0x123", side: "buy", amount: "1" }));
    assert.throws(() => TokenQuoteInputSchema.parse({ token: TOKEN, side: "hold", amount: "1" }));
    assert.throws(() => TokenTradeInputSchema.parse({ token: TOKEN, side: "buy", amount: "0" }));
    assert.throws(() => TokenTradeInputSchema.parse({ token: TOKEN, side: "buy", amount: "1", slippageBps: 0 }));
    assert.throws(() => TokenTradeInputSchema.parse({ token: TOKEN, side: "buy", amount: "1", slippageBps: 5000 }));
  });

  test("JSON schemas list the same properties as the Zod schemas", () => {
    assert.deepEqual(Object.keys(TOKEN_QUOTE_TOOL.inputSchema.properties).sort(), Object.keys(TokenQuoteInputSchema.shape).sort());
    assert.deepEqual(Object.keys(TOKEN_TRADE_TOOL.inputSchema.properties).sort(), Object.keys(TokenTradeInputSchema.shape).sort());
  });

  test("the default trade call is a sandbox response", async () => {
    const r = await runTokenTrade(TokenTradeInputSchema.parse({ token: TOKEN, side: "buy", amount: "0.001" }));
    const body = JSON.parse(r.content[0]?.text ?? "{}");
    assert.equal(body.sandbox, true);
    assert.equal(body.side, "buy");
  });
});
