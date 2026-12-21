// Post-process compiled test bundles: restore "node:" prefix stripped by esbuild.
// esbuild normalises built-in specifiers to the bare form when bundling
// (e.g. "node:test" → "test"), which Node 22 then can't resolve as a package.
// This script runs after tsup and patches the bundles back to the correct form.
"use strict";
const fs = require("fs");
const path = require("path");

const testFiles = [
  path.join(__dirname, "..", "dist-test", "config.test.js"),
  path.join(__dirname, "..", "dist-test", "config-scope.test.js"),
  path.join(__dirname, "..", "dist-test", "consent-remote.test.js"),
  path.join(__dirname, "..", "dist-test", "remote-server.test.js"),
  path.join(__dirname, "..", "dist-test", "remote-http.test.js"),
  path.join(__dirname, "..", "dist-test", "remote-approval.test.js"),
  path.join(__dirname, "..", "dist-test", "travala", "travala.test.js"),
  path.join(__dirname, "..", "dist-test", "travala", "live-adapter.test.js"),
  path.join(__dirname, "..", "dist-test", "sandbox-receipt.test.js"),
  path.join(__dirname, "..", "dist-test", "tools", "x402-fetch.test.js"),
  path.join(__dirname, "..", "dist-test", "tools", "governance-analyze.test.js"),
  path.join(__dirname, "..", "dist-test", "tools", "guards.test.js"),
  path.join(__dirname, "..", "dist-test", "tools", "delegation-selfheal.test.js"),
  path.join(__dirname, "..", "dist-test", "tools", "precheck.test.js"),
  path.join(__dirname, "..", "dist-test", "tools", "doctor.test.js"),
  path.join(__dirname, "..", "dist-test", "tools", "yield-cancel.test.js"),
  path.join(__dirname, "..", "dist-test", "tools", "token-tools.test.js"),
  path.join(__dirname, "..", "dist-test", "tools", "receipt-pq.test.js"),
];

for (const file of testFiles) {
  if (!fs.existsSync(file)) continue;
  let content = fs.readFileSync(file, "utf8");
  content = content
    .replace(/from "test"/g, 'from "node:test"')
    .replace(/from "assert\/strict"/g, 'from "node:assert/strict"')
    .replace(/from "os"/g, 'from "node:os"')
    .replace(/from "fs"/g, 'from "node:fs"')
    .replace(/from "path"/g, 'from "node:path"')
    .replace(/from "async_hooks"/g, 'from "node:async_hooks"')
    .replace(/from "crypto"/g, 'from "node:crypto"');
  fs.writeFileSync(file, content);
}
