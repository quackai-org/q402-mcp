/**
 * q402_receipt - read-only, no API key required.
 *
 * Looks up a Q402 Trust Receipt **by receiptId** and returns the public-shaped
 * record plus a `verified` boolean from a client-side ECDSA recovery against
 * the relayer EOA, and a `pqVerified` result from a client-side ML-DSA-65
 * (NIST FIPS 204) check of the receipt's post-quantum co-signature against
 * Q402's anchored public key. txHash-only lookup is **not** supported in v0.2.x - the
 * public JSON endpoint doesn't expose the tx → receiptId index yet, so the
 * tool returns notFound when given txHash alone. Pass `receiptId` (rct_…)
 * for everything that exists today.
 *
 * The receipt itself is the canonical settlement attestation produced by the
 * relay route - every successful POST /api/relay creates one (with a backfill
 * cron as the durability safety net). The MCP tool exists so an agent can:
 *
 *   - hand the user a verifiable URL after a payment ("here's the receipt")
 *   - independently check that a receipt the user shared is actually signed
 *     by the relayer ("verify this rct_… is real")
 *   - audit by tx hash without needing the receipt id ("did this tx produce
 *     a receipt?")
 *
 * Verification is deliberately done locally inside this tool - the receipt
 * page already runs the same check in the browser, but exposing it through
 * MCP lets agents reason about the truthfulness of a receipt without a
 * round-trip through a UI.
 */

import { z } from "zod";
import { keccak256, toUtf8Bytes, getBytes, verifyMessage } from "ethers";
import { CONFIG } from "../config.js";
import { getSandboxReceipt } from "../sandbox-store.js";

// Public-shaped fields. Mirrors app/lib/receipt-shared.ts on the server side.
export const ReceiptShape = z.object({
  receiptId:      z.string(),
  createdAt:      z.string(),
  txHash:         z.string(),
  blockNumber:    z.number().optional(),
  chain:          z.string(),
  payer:          z.string(),
  recipient:      z.string(),
  token:          z.enum(["USDC", "USDT", "RLUSD", "USDG"]),
  tokenAmount:    z.string(),
  tokenAmountRaw: z.string(),
  method:         z.enum(["eip7702", "eip3009", "eip7702_xlayer", "eip7702_stable", "sandbox"]),
  gasCostNative:  z.string().optional(),
  apiKeyTier:     z.string().optional(),       // hidden by default in publicView
  showTier:       z.boolean(),
  sandbox:        z.boolean(),
  webhook: z.object({
    configured:       z.boolean(),
    event:            z.string(),
    deliveryStatus:   z.enum(["pending", "delivered", "failed", "not_configured"]),
    attempts:         z.number().optional(),
    lastStatusCode:   z.number().optional(),
    lastError:        z.string().optional(),
    deliveredAt:      z.string().optional(),
    payloadSha256:    z.string().optional(),
    signatureSha256:  z.string().optional(),
  }),
  signature:      z.string(),
  signedBy:       z.string(),
  signedAt:       z.string(),
  // Post-quantum co-signature (ML-DSA-65) over the same digest as `signature`.
  // Optional: receipts from before co-signing went live don't carry one.
  // pqAlg is kept as a plain string so an unknown future value fails the
  // check instead of failing the whole parse.
  pqSignature:    z.string().optional(),
  pqAlg:          z.string().optional(),
  pqKeyId:        z.string().optional(),
  // Hook check context — present only when a hook check ran (config non-null).
  // Absent on wallets with no hooks and on receipts minted before this feature.
  ruleCheckVersion: z.string().optional(),
  ruleCheckedAt:    z.string().optional(),
  ruleCheckResult:  z.enum(["allow", "require_approval", "split"]).optional(),
});

export type Receipt = z.infer<typeof ReceiptShape>;

// Subset that goes into the canonical hash - must match
// app/lib/receipt-shared.ts ReceiptSignedFields exactly. Sorted-keys JSON +
// keccak256 + EIP-191 personal_sign on the server; we reproduce here for
// local verification.
type SignedFields = Pick<Receipt,
  | "receiptId" | "createdAt" | "txHash" | "chain"
  | "payer" | "recipient" | "token" | "tokenAmount"
  | "tokenAmountRaw" | "method" | "sandbox"
  | "ruleCheckVersion" | "ruleCheckedAt" | "ruleCheckResult"
>;

function canonicalize(fields: SignedFields): string {
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(fields).sort()) {
    sorted[k] = (fields as unknown as Record<string, unknown>)[k];
  }
  return JSON.stringify(sorted);
}

function digest(canonical: string): string {
  return keccak256(toUtf8Bytes(canonical));
}

// The Q402 relayer EOA that signs every Trust Receipt - app/lib/wallets.ts
// RELAYER_ADDRESS, which app/lib/relayer-key.ts asserts the signing key derives
// to. The `verified` boolean is only a real trust signal if it anchors here:
// recovering against the receipt's OWN self-reported signedBy (the previous
// behaviour) just checks internal consistency, so a receipt forged + signed by
// any attacker key and labelled with a matching signedBy would pass. Hardcoded
// - the signer is a stable, publicly-known address; the on-chain key-rotation
// guard keeps every receipt anchored to it.
const RELAYER_SIGNER = "0xfc77ff29178b7286a8ba703d7a70895ca74ff466";

function signedFields(r: Receipt): SignedFields {
  const fields: SignedFields = {
    receiptId:      r.receiptId,
    createdAt:      r.createdAt,
    txHash:         r.txHash,
    chain:          r.chain,
    payer:          r.payer,
    recipient:      r.recipient,
    token:          r.token,
    tokenAmount:    r.tokenAmount,
    tokenAmountRaw: r.tokenAmountRaw,
    method:         r.method,
    sandbox:        r.sandbox,
  };
  if (r.ruleCheckVersion) fields.ruleCheckVersion = r.ruleCheckVersion;
  if (r.ruleCheckedAt)    fields.ruleCheckedAt    = r.ruleCheckedAt;
  if (r.ruleCheckResult)  fields.ruleCheckResult  = r.ruleCheckResult;
  return fields;
}

function verifyReceiptSignature(r: Receipt): boolean {
  try {
    const recovered = verifyMessage(getBytes(digest(canonicalize(signedFields(r)))), r.signature).toLowerCase();
    // Must recover to the known relayer AND the receipt must claim that signer.
    return recovered === RELAYER_SIGNER && r.signedBy.toLowerCase() === RELAYER_SIGNER;
  } catch {
    return false;
  }
}

// -----------------------------------------------------------------------------
// Post-quantum co-signature (ML-DSA-65)
// -----------------------------------------------------------------------------
//
// Every receipt created from RECEIPT_PQ_REQUIRED_FROM on is signed twice over
// the same 32-byte digest: ECDSA by the relayer EOA (above) and ML-DSA-65
// (NIST FIPS 204, lattice-based) by a second, independent key. Mirrors
// app/lib/receipt-pq-key.ts on the server. The check always runs against the
// public key pinned HERE, never a key the receipt carries, so a forged receipt
// cannot bring its own key.

export const RECEIPT_PQ_ALG = "ML-DSA-65";

/** FIPS 204 context string; binds every co-signature to this one purpose. */
export const RECEIPT_PQ_CONTEXT = "q402-trust-receipt-v1";

/** First 8 bytes of keccak256(RECEIPT_PQ_PUBLIC_KEY). Matches the receipt's pqKeyId. */
export const RECEIPT_PQ_KEY_ID = "0x31a563468ba038ee";

/**
 * Receipts created at or after this moment must carry a co-signature. One
 * without it reports pqVerified:false, so the co-signature can't be silently
 * stripped (createdAt is itself covered by both signatures).
 */
export const RECEIPT_PQ_REQUIRED_FROM = "2026-12-08T14:38:46.441Z";

/** 0x-prefixed hex of the 1,952-byte ML-DSA-65 public key. */
export const RECEIPT_PQ_PUBLIC_KEY =
  "0x3674401e4177b2ff87a4b44ddd58b2631f51cf68fb2a0010a38f8f0b506166a20bcad6c2b2140679cc8e0979fa9e6865dc69c38175b89fddfc1483f5f553cd9005180b3ceb7c37169316de8e2b19c7bdd91e39cc48d75bb582c8375c0ec2a33c31b50c48dc565053b0d3066f6c386b47516d99380fb1a10c4fd2fbf37bc3370da36d1da4c2ddc8d0880025a934bf9decf7f60f56795c900ae35c2758e87004bf6492b598fb0ebf41650213f52e56538d8c54ce8b2109cc316438c4a3da3dc57b58abf5a474f482255050cef94babb2b802148bf4a4f928a35f8ec85aa941dfdf15b292bdb8419e9285d2db0cf2c08ad777d8b2384a0d6c6c76baaf4f9c38e37ebb22d7790379f324bbc9e62d31ab10cdd768ebd26bc5614ca39e70e1f4537005ff7c4506f0262991c0f40cbbce509e4d318b566c561009cb9b0728f1449cfef57737952d8c58b78b7533cf6a8c9df19458baa2ec7bc0728db00f47765e42e270a61cb92855ec7751e639278e12b9497d412f250e3c945d0b5d16bf5852bd1126a6d7d126698682726f62518f2accd36d80755446a8fd8c9d39588a0efce76078eb5bf9118363ac4b1b579d51df714c91c21ba278f4ad19c575c1f7a5bf3a636c2a13f820764646bd91192b6190d1719a7e5b7f338cada71abb234c2f2db5ed9ca5c92f8375d485b0798430dc87ea9811eb81db425734d18b151b50c66a39eddccc557be190f377dab268fa1ce469ac1581d63adca2479b2306f4520e41838c233d54b2bc81a48e034824d9b227269c24f6dc7f6e19d6bd931a7b286294f9517940610b078cc973b47723563e80d8fd2a77e7970905b5dd2655e1c690afe1c900c7303db9d21d6826da312f03579b86c786087da578d9e61f0775cb3cd71e5c7b8882a4783cedeaa4ca1bb070684519c206095643cd055e99ea9069c8b019f12ec181b9f417f458223b7070161f0f1515d961456a97bbf446303283afc20e24db6a5a086a979a718b049bd156207de302d7adaa001a1fdcffd259f2db576e27d0238c0042dfc1f82ed47c354c9ac44e96e73f2ebeb3c092adee39769c7d5187db08d66fd7914f8d4eeee2b0083b7f9508c67b2b6f3b5c7b929645ecf77f761ab1cb680b9637e5bcb6f2df1fbf5f65e9a8eda492273e23d6936f5a834690be7527694b897001c91d5dda8cb3a07eb539bbc8d33e1b99429fa0bafaecf1127e9fa40355feee0309dbdee2fb2b5b7c5fc54cabfa2558af1450ed16595e117ffac0b196c452cadbc9c4b4dc44c71b93d8a1d9cb4154b77afd47c9fab9d95583a1e79e2f3859c801c9b876feb58e50bc25134cc25f01280bbb2552df4deb8f0249892add5856ea73a82b891e2bf457496401147cac3deb379baaeba7417ffc32b2bfdff20dd09487178e77c3c6bb51425f28815d89db1b6a4d79f6f04fc0f59cbcaf7c78506bae7977a1079711852bf43609df900810c6f9f6caa190dd2d158a56f52958bc171628396d15ff638436f8bd82d4bd572d10c6305831f36a51c64418335ce3a346033a6d25983bed692fe4196230110efa2b106c75730e58a64d342b2e1890ea317c254139c6b57859780bab560f4b316edfc1ffd49436b20f4fb4339d8a046ab18f03e70f18c234f807d6f9b5b7ab7aec3741689ec8a252a043fc13675ac6ce1ef331f1eef5f9a5e487c4fff05dd56b63f192b6c7c5990397b39a399572f436e1726b31bc4c0a4730fffc2dcf5e85335de0e7db0bccbc911ea1507d6eaf6be45b1de9023fe05633c77235c070a832a5b50c266f38b0f9926c81ca9258ff76c3d18098144fe626b36a1239d12f19875524834fde2c5883d7b5eaf9b69ae09216f27e5db9585d18b9edfb39a8d0e20e95cf87ae3b70c23ba72b7cbeef695a4731e7e62a310f2e7b2840bf7429bc33c245fef9c6e34ab7aa049d399cd469bd863f2ef995641d61b36d22bec7d0d5047c48824c50cd2cde1a7aa554f68b9694fdd2d9dcec584c2613c17d4c80dcfe3609cd430092ae2a8cddd4b6f3b4f1180da87da802fc7d95509ee33fb3427defae33bf54c83f99b2f9c0f52e139e2ec1f8dcae118e8de28f5127d5b923647c7cd535508de2f41c564bcde34f56e95acd097db473fa00f5f8fd9b65eaa2117b728c5ced3f4e5f35ccbd1105c5f531026beaf8e7dc0218ca1c89dc43942fd50c6add42729418bb5f9f57b75da7d4ca9e05e4e9bf46dbc3470d4c2ed76e7b9495b1bda0f9e6e2fe99c24d8cc109fd0cd79109c194668018aad51a1426d5d165f48d4cbfa81345c0925c0cfab8889386bdccab348454cd9a238bd42d7f492f52a66497dae3e81b49db89513924d670eb4c96f996ef584b3cdceea23a183b54fd8935f6d05b5bfccbd011e61c26e7e1cf7340d830c0c1b092a93556fb20e755b68571446827db035c55c77f4dec82545e82f33d1c110a6f3e99787a5d7c1643fede3e68a5d356a027e11e801c31e7a56219cf5593e7572cec0b9e0b23db39df54bca2a8b4bc183a401fa8b5c9a976054770e0f69a7721c90c42286d09180496a3f8a73801cd3e5edb6e49eb630a4c7396615b8e58978ff77e63b822c87bce1b43ab1d01ef932f9d81c96321888d72c35c43d53a7d3b6a0369a1e808b1d080b447ba9c73beec40fcc56aab4e4ff2906220a57365eb82d6d7402cba4b9676ba5b0834eae6fd5c0eb25659a0cb679a60e4857fd515674f5044bf2d02b2913557c595440e2a4e678b3b1cc357ab817046bbeb51df9a";

/**
 * Verify the ML-DSA-65 co-signature against `publicKeyHex` (the anchored key
 * by default). The library is loaded only when a co-signature is checked.
 */
export async function verifyReceiptPqSignature(
  r: Receipt,
  publicKeyHex: string = RECEIPT_PQ_PUBLIC_KEY,
): Promise<boolean> {
  try {
    if (!r.pqSignature || !publicKeyHex) return false;
    if (r.pqAlg !== undefined && r.pqAlg !== RECEIPT_PQ_ALG) return false;
    const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
    return ml_dsa65.verify(
      getBytes(r.pqSignature),
      getBytes(digest(canonicalize(signedFields(r)))),
      getBytes(publicKeyHex),
      { context: toUtf8Bytes(RECEIPT_PQ_CONTEXT) },
    );
  } catch {
    return false;
  }
}

/**
 * true  = co-signature present and valid against the anchored key.
 * false = co-signature invalid, or missing on a receipt created after
 *         RECEIPT_PQ_REQUIRED_FROM.
 * null  = receipt predates co-signing and carries none (only `verified` applies).
 */
export async function receiptPqVerified(
  r: Receipt,
  publicKeyHex: string = RECEIPT_PQ_PUBLIC_KEY,
): Promise<boolean | null> {
  if (r.pqSignature) return verifyReceiptPqSignature(r, publicKeyHex);
  return r.createdAt >= RECEIPT_PQ_REQUIRED_FROM ? false : null;
}

// -----------------------------------------------------------------------------
// Tool input + output
// -----------------------------------------------------------------------------

export const ReceiptInputSchema = z.object({
  receiptId: z.string()
    .regex(/^rct_[0-9a-f]{24}$/, "receiptId must match rct_<24-hex>")
    .optional(),
  txHash: z.string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "txHash must be a 0x-prefixed 32-byte hex")
    .optional(),
}).refine(v => !!v.receiptId || !!v.txHash, {
  message: "Provide receiptId OR txHash (at least one)",
});

export type ReceiptInput = z.infer<typeof ReceiptInputSchema>;

export interface ReceiptSummary {
  receiptId:    string | null;
  url:          string | null;
  /** Pretty link to the human-readable receipt page. */
  pageUrl:      string | null;
  /** ECDSA recovery against the relayer EOA happened locally inside this tool. */
  verified:     boolean;
  /**
   * ML-DSA-65 (post-quantum) co-signature, checked locally against the
   * anchored Q402 key. true = valid; false = invalid, or missing on a receipt
   * created on or after 2026-12-08T14:38:46Z; null = older receipt without
   * one, or no receipt.
   */
  pqVerified:   boolean | null;
  /** Echo of the on-chain block explorer URL for the underlying tx. */
  explorerUrl:  string | null;
  receipt:      Receipt | null;
  notFound?:    boolean;
}

const EXPLORERS: Record<string, (h: string) => string> = {
  bnb:       h => `https://bscscan.com/tx/${h}`,
  eth:       h => `https://etherscan.io/tx/${h}`,
  avax:      h => `https://snowtrace.io/tx/${h}`,
  xlayer:    h => `https://www.oklink.com/xlayer/tx/${h}`,
  stable:    h => `https://stable-explorer.io/tx/${h}`,
  mantle:    h => `https://mantlescan.xyz/tx/${h}`,
  injective: h => `https://blockscout.injective.network/tx/${h}`,
};

// /api/relay → /api/receipt/{id} share the same /api root.
function receiptApiBase(): string {
  return CONFIG.relayBaseUrl;
}

// Public page is served from the host root, not /api.
function pageBase(): string {
  return CONFIG.relayBaseUrl.replace(/\/api\/?$/, "");
}

export async function runReceipt(input: ReceiptInput): Promise<ReceiptSummary> {
  const apiBase = receiptApiBase();

  // Resolve receiptId - directly given, or looked up via the relay's
  // /api/receipt index. We use the public JSON endpoint, which already
  // strips server-only fields (apiKeyId, optional apiKeyTier).
  const receiptId = input.receiptId ?? null;

  if (!receiptId && input.txHash) {
    // No public tx-lookup endpoint exists today; the relay route owns the
    // receipt-by-tx mapping privately. The agent should pass receiptId when
    // it has one. We surface a clear notFound so the agent can ask the
    // user for the rct_ id instead of looping.
    return {
      receiptId:   null,
      url:         null,
      pageUrl:     null,
      verified:    false,
      pqVerified:  null,
      explorerUrl: null,
      receipt:     null,
      notFound:    true,
    };
  }

  if (!receiptId) {
    return {
      receiptId: null, url: null, pageUrl: null, verified: false, pqVerified: null,
      explorerUrl: null, receipt: null, notFound: true,
    };
  }

  // Local sandbox store: check before any relay fetch.
  // On hit, return with sandbox:true, verified:false, explorerUrl:null.
  // On miss, fall through to the live relay path (real receipts unaffected).
  const sandboxRecord = getSandboxReceipt(receiptId);
  if (sandboxRecord) {
    const sandboxReceipt: Receipt = {
      receiptId:      sandboxRecord.receiptId,
      createdAt:      sandboxRecord.createdAt,
      txHash:         sandboxRecord.txHash,
      chain:          sandboxRecord.chain,
      payer:          sandboxRecord.payer,
      recipient:      sandboxRecord.recipient,
      token:          sandboxRecord.token as Receipt["token"],
      tokenAmount:    sandboxRecord.tokenAmount,
      tokenAmountRaw: sandboxRecord.tokenAmountRaw,
      method:         "sandbox",
      showTier:       false,
      sandbox:        true,
      webhook: {
        configured:     false,
        event:          "",
        deliveryStatus: "not_configured",
      },
      signature: "",
      signedBy:  "",
      signedAt:  sandboxRecord.createdAt,
    };
    // Local sandbox receipts are never signed: both checks report false.
    return {
      receiptId:   sandboxRecord.receiptId,
      url:         null,
      pageUrl:     null,
      verified:    false,
      pqVerified:  false,
      explorerUrl: null,
      receipt:     sandboxReceipt,
    };
  }

  // 10s timeout - receipt read is a small static lookup; a stall longer
  // than that means the relay is unhealthy and we should fail the tool
  // call explicitly instead of hanging the MCP session indefinitely.
  const resp = await fetch(`${apiBase}/receipt/${receiptId}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (resp.status === 404) {
    return {
      receiptId, url: null, pageUrl: null, verified: false, pqVerified: null,
      explorerUrl: null, receipt: null, notFound: true,
    };
  }
  if (!resp.ok) {
    throw new Error(`receipt fetch failed: HTTP ${resp.status}`);
  }

  const raw = await resp.json();
  const receipt = ReceiptShape.parse(raw);

  const pUrl       = `${pageBase()}/receipt/${receipt.receiptId}`;
  const explorer   = EXPLORERS[receipt.chain];
  const explorerUrl = explorer ? explorer(receipt.txHash) : null;
  const verified   = verifyReceiptSignature(receipt);
  const pqVerified = await receiptPqVerified(receipt);

  return {
    receiptId:   receipt.receiptId,
    url:         pUrl,
    pageUrl:     pUrl,
    verified,
    pqVerified,
    explorerUrl,
    receipt,
  };
}

export const RECEIPT_TOOL = {
  name: "q402_receipt",
  description:
    "Look up a Q402 Trust Receipt by its rct_… receiptId and return the settlement record + a locally-verified " +
    "ECDSA boolean `verified` (the tool re-runs the same canonical-JSON + EIP-191 recovery the receipt page does in the " +
    "browser) + `pqVerified`, a local check of the receipt's ML-DSA-65 (NIST FIPS 204, quantum-resistant) " +
    "co-signature against Q402's pinned public key (true = valid; false = invalid or missing on a receipt from " +
    "2026-12-08 on; null = older receipt without one). Read-only; no API key required. Use after q402_pay to give the user a shareable verified-by-Q402 URL, " +
    "or to independently verify a receipt id someone shared with you. " +
    "**receiptId is required**; passing only txHash returns notFound (tx → receiptId lookup is reserved for a future release).",
  inputSchema: {
    type: "object" as const,
    properties: {
      receiptId: {
        type:        "string",
        pattern:     "^rct_[0-9a-f]{24}$",
        description: "Receipt id (rct_ + 24 hex chars). Returned by q402_pay; also visible at the end of any /receipt/ URL. This is the only path that resolves today.",
      },
      txHash: {
        type:        "string",
        pattern:     "^0x[0-9a-fA-F]{64}$",
        description: "Reserved for a future tx → receipt index. Today this is unimplemented and the tool returns notFound when only txHash is provided. Pass receiptId instead.",
      },
    },
    additionalProperties: false,
  },
} as const;
