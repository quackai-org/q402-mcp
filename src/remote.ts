/**
 * Library entry for the remote (HTTP) Q402 MCP endpoint.
 *
 *   import { createQ402Server, runWithScope } from "@quackai/q402-mcp/remote";
 *
 * The host app owns transport, auth and storage: it authenticates the user,
 * builds a server with createQ402Server({ remote: true }), and runs each
 * request inside runWithScope(userValues, fn, { consent: backend }).
 */
export { createQ402Server, REMOTE_TOOL_NAMES, type CreateServerOptions } from "./server.js";
export { runWithScope, isRemoteScope } from "./config.js";
export type { RemoteConsentBackend, RemoteConsentRecord, ScopeBackends } from "./scope.js";
export { PACKAGE_NAME, PACKAGE_VERSION } from "./version.js";
