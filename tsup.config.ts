import { defineConfig } from "tsup";

// ethers + MCP SDK kept external so the published bundle stays small;
// npm/npx resolves them at install time.
const external = ["@modelcontextprotocol/sdk", "ethers", "zod", "viem", "@ammora-protocol/sdk", "@noble/post-quantum"];

export default defineConfig([
  {
    // the npx binary (stdio)
    entry: ["src/index.ts"],
    format: ["esm"],
    target: "node20",
    outDir: "dist",
    splitting: false,
    sourcemap: false,
    clean: true,
    shims: false,
    banner: { js: "#!/usr/bin/env node" },
    external,
  },
  {
    // library for the remote HTTP endpoint: no shebang, no auto-start
    entry: { remote: "src/remote.ts" },
    format: ["esm"],
    target: "node20",
    outDir: "dist",
    splitting: false,
    sourcemap: false,
    clean: false,
    shims: false,
    dts: true,
    external,
  },
]);
