/**
 * Library entry for the remote (HTTP) Q402 MCP endpoint.
 *
 *   import { handleRemoteMcpRequest } from "@quackai/q402-mcp/remote";
 *
 * The host app owns auth and storage: it authenticates the caller, looks up
 * that user's Q402 values server-side, and passes them in. Everything the
 * tools do for this request then runs inside runWithScope(), so they see only
 * that user's values and the host's per-user consent backend.
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createQ402Server } from "./server.js";
import { runWithScope } from "./config.js";
import type { ScopeBackends } from "./scope.js";

export { createQ402Server, REMOTE_TOOL_NAMES, type CreateServerOptions } from "./server.js";
export { runWithScope, isRemoteScope } from "./config.js";
export type { RemoteConsentBackend, RemoteConsentRecord, ScopeBackends } from "./scope.js";
export { PACKAGE_NAME, PACKAGE_VERSION } from "./version.js";

export interface RemoteRequestOptions {
  /** This user's Q402 values (e.g. Q402_MULTICHAIN_API_KEY). Never process.env. */
  values: Record<string, string | undefined>;
  /** Per-user shared storage. `consent` is required for fund-moving tools. */
  backends: ScopeBackends;
  /** Host-chosen Q402 API base (default https://q402.quackai.ai/api). */
  relayBaseUrl?: string;
}

/**
 * Handle one MCP HTTP request statelessly (new server + transport per
 * request, JSON responses, no server-side MCP session), entirely inside the
 * user's scope. Suitable for serverless hosts.
 */
export async function handleRemoteMcpRequest(request: Request, opts: RemoteRequestOptions): Promise<Response> {
  return runWithScope(
    opts.values,
    async () => {
      const server = createQ402Server({ remote: true });
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      try {
        return await transport.handleRequest(request);
      } finally {
        await server.close().catch(() => {});
      }
    },
    opts.backends,
    { relayBaseUrl: opts.relayBaseUrl },
  );
}
