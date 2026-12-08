/**
 * q402_receipt post-quantum co-signature (ML-DSA-65) checks.
 *
 * Signing happens with a throwaway key generated here; the digest is rebuilt
 * independently of receipt.ts (sorted-keys JSON + keccak256) so a drift in
 * canonicalization would fail these tests too.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toUtf8Bytes, getBytes, hexlify } from "ethers";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

import {
  runReceipt,
  receiptPqVerified,
  verifyReceiptPqSignature,
  RECEIPT_PQ_CONTEXT,
  RECEIPT_PQ_KEY_ID,
  RECEIPT_PQ_PUBLIC_KEY,
  RECEIPT_PQ_REQUIRED_FROM,
  type Receipt,
} from "./receipt.js";

const SIGNED_KEYS = [
  "receiptId", "createdAt", "txHash", "chain", "payer", "recipient",
  "token", "tokenAmount", "tokenAmountRaw", "method", "sandbox",
] as const;

function digestOf(r: Receipt): Uint8Array {
  const sorted: Record<string, unknown> = {};
  for (const k of [...SIGNED_KEYS].sort()) sorted[k] = r[k];
  return getBytes(keccak256(toUtf8Bytes(JSON.stringify(sorted))));
}

const testKey = ml_dsa65.keygen(new Uint8Array(32).fill(7));
const testPub = hexlify(testKey.publicKey);

function baseReceipt(createdAt: string): Receipt {
  return {
    receiptId:      "rct_0123456789abcdef01234567",
    createdAt,
    txHash:         "0x" + "ab".repeat(32),
    chain:          "bnb",
    payer:          "0x1111111111111111111111111111111111111111",
    recipient:      "0x2222222222222222222222222222222222222222",
    token:          "USDC",
    tokenAmount:    "5.00",
    tokenAmountRaw: "5000000000000000000",
    method:         "eip7702",
    showTier:       false,
    sandbox:        false,
    webhook:        { configured: false, event: "relay.success", deliveryStatus: "not_configured" },
    signature:      "0x" + "00".repeat(65),
    signedBy:       "0xfc77ff29178b7286a8ba703d7a70895ca74ff466",
    signedAt:       createdAt,
  };
}

function coSign(r: Receipt, context = RECEIPT_PQ_CONTEXT): Receipt {
  const sig = ml_dsa65.sign(digestOf(r), testKey.secretKey, { context: toUtf8Bytes(context) });
  return { ...r, pqSignature: hexlify(sig), pqAlg: "ML-DSA-65", pqKeyId: "0x0000000000000000" };
}

const AFTER  = "2026-12-09T00:00:00.000Z";
const BEFORE = "2026-07-01T00:00:00.000Z";

describe("anchored ML-DSA-65 key", () => {
  test("is a 1,952-byte public key whose id matches RECEIPT_PQ_KEY_ID", () => {
    assert.equal(getBytes(RECEIPT_PQ_PUBLIC_KEY).length, 1952);
    assert.equal(keccak256(RECEIPT_PQ_PUBLIC_KEY).slice(0, 18), RECEIPT_PQ_KEY_ID);
  });
});

describe("verifyReceiptPqSignature", () => {
  test("accepts a valid co-signature", async () => {
    assert.equal(await verifyReceiptPqSignature(coSign(baseReceipt(AFTER)), testPub), true);
  });

  test("rejects a tampered signed field", async () => {
    const r = coSign(baseReceipt(AFTER));
    assert.equal(await verifyReceiptPqSignature({ ...r, tokenAmount: "500.00" }, testPub), false);
    assert.equal(await verifyReceiptPqSignature({ ...r, recipient: "0x3333333333333333333333333333333333333333" }, testPub), false);
    assert.equal(await verifyReceiptPqSignature({ ...r, sandbox: true }, testPub), false);
  });

  test("rejects a signature made under another context", async () => {
    assert.equal(await verifyReceiptPqSignature(coSign(baseReceipt(AFTER), "other-context"), testPub), false);
  });

  test("rejects a receipt signed by any key other than the anchored one", async () => {
    // Default key = the pinned Q402 key, so a forger's own signature fails.
    assert.equal(await verifyReceiptPqSignature(coSign(baseReceipt(AFTER))), false);
  });

  test("rejects an unknown algorithm label and malformed hex", async () => {
    const r = coSign(baseReceipt(AFTER));
    assert.equal(await verifyReceiptPqSignature({ ...r, pqAlg: "SLH-DSA" }, testPub), false);
    assert.equal(await verifyReceiptPqSignature({ ...r, pqSignature: "0x1234" }, testPub), false);
    assert.equal(await verifyReceiptPqSignature({ ...r, pqSignature: "not-hex" }, testPub), false);
  });
});

describe("receiptPqVerified", () => {
  test("null for an older receipt without a co-signature", async () => {
    assert.equal(await receiptPqVerified(baseReceipt(BEFORE)), null);
  });

  test("false when a receipt from the required date on has none", async () => {
    assert.equal(await receiptPqVerified(baseReceipt(AFTER)), false);
    assert.equal(await receiptPqVerified(baseReceipt(RECEIPT_PQ_REQUIRED_FROM)), false);
  });

  test("true for a valid co-signature, false for a broken one", async () => {
    const r = coSign(baseReceipt(AFTER));
    assert.equal(await receiptPqVerified(r, testPub), true);
    assert.equal(await receiptPqVerified({ ...r, payer: "0x4444444444444444444444444444444444444444" }, testPub), false);
  });
});

describe("runReceipt reports pqVerified", () => {
  async function withFetch<T>(body: unknown, fn: () => Promise<T>): Promise<T> {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    try { return await fn(); } finally { globalThis.fetch = original; }
  }

  test("passes pq fields through and reports null on an older receipt", async () => {
    const r = baseReceipt(BEFORE);
    const out = await withFetch(r, () => runReceipt({ receiptId: r.receiptId }));
    assert.equal(out.pqVerified, null);
  });

  test("reports false for a co-signature from a key that isn't Q402's", async () => {
    const r = coSign(baseReceipt(AFTER));
    const out = await withFetch(r, () => runReceipt({ receiptId: r.receiptId }));
    assert.equal(out.pqVerified, false);
    assert.equal(out.receipt?.pqSignature, r.pqSignature, "pqSignature survives the zod parse");
    assert.equal(out.receipt?.pqAlg, "ML-DSA-65");
  });

  test("reports false when a recent receipt has the co-signature stripped", async () => {
    const r = baseReceipt(AFTER);
    const out = await withFetch(r, () => runReceipt({ receiptId: r.receiptId }));
    assert.equal(out.pqVerified, false);
  });
});
