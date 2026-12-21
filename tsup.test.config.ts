import { defineConfig } from "tsup";

export default defineConfig({
  entry: [
    "src/config.test.ts",
    "src/config-scope.test.ts",
    "src/consent-remote.test.ts",
    "src/travala/travala.test.ts",
    "src/travala/live-adapter.test.ts",
    "src/sandbox-receipt.test.ts",
    "src/tools/x402-fetch.test.ts",
    "src/tools/governance-analyze.test.ts",
    "src/tools/guards.test.ts",
    "src/tools/delegation-selfheal.test.ts",
    "src/tools/precheck.test.ts",
    "src/tools/yield-cancel.test.ts",
    "src/tools/doctor.test.ts",
    "src/tools/token-tools.test.ts",
    "src/tools/receipt-pq.test.ts",
  ],
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist-test",
  splitting: false,
  sourcemap: false,
  clean: true,
  external: ["@modelcontextprotocol/sdk", "ethers", "zod", "viem", "@ammora-protocol/sdk", "@noble/post-quantum"],
});
