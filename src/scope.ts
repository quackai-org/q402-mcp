/**
 * Per-request scope for the remote (HTTP) MCP endpoint.
 *
 * The stdio server (npx install) never enters a scope, so everything below
 * is a no-op there. The remote endpoint wraps each tool call in a scope that
 * carries ONE signed-in user's Q402 values plus server-provided backends
 * (shared storage), so a single server process can serve many users without
 * sharing keys, files or consent tokens.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** A consent record as stored by the remote backend. */
export interface RemoteConsentRecord {
  intentHash: string;
  issuedAt: string;
  /** Hash of the scoped user's identity; a record only validates for that user. */
  who?: string;
}

/**
 * Shared, per-user consent storage for the remote endpoint. Serverless
 * instances don't share memory or disk, so the preview call and the confirm
 * call may land on different machines - the record must live in shared
 * storage. `claim` MUST be atomic (e.g. Redis SET NX): it is what stops the
 * same token from being used twice, even by two concurrent requests.
 */
export interface RemoteConsentBackend {
  put(token: string, record: RemoteConsentRecord, ttlSec: number): Promise<void>;
  get(token: string): Promise<RemoteConsentRecord | null>;
  /** Atomically mark the token used. true = this call won; false = already used. */
  claim(token: string, ttlSec: number): Promise<boolean>;
}

export interface ScopeBackends {
  consent?: RemoteConsentBackend;
}

export interface RequestScopeData<C> {
  config: C;
  env: Readonly<Record<string, string | undefined>>;
  backends: ScopeBackends;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const scopeStore = new AsyncLocalStorage<RequestScopeData<any>>();

export function isRemoteScope(): boolean {
  return scopeStore.getStore() !== undefined;
}

export function scopeBackends(): ScopeBackends | undefined {
  return scopeStore.getStore()?.backends;
}
