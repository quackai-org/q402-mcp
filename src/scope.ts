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
  /**
   * The exact canonical intent that was hashed (JSON). The host's approval
   * page renders THIS, so the human approves every money field - not a
   * summary written by the tool or the agent.
   */
  intent?: string;
  /** Set by the host ONLY after the signed-in user approved on its own page. */
  approvedAt?: string;
  /** Where the user approves this request (host page). */
  approvalUrl?: string;
}

/**
 * Shared, per-user consent storage for the remote endpoint. Serverless
 * instances don't share memory or disk, so the preview call and the confirm
 * call may land on different machines - the record must live in shared
 * storage. `claim` MUST be atomic (e.g. Redis SET NX): it is what stops the
 * same token from being used twice, even by two concurrent requests.
 */
export interface RemoteConsentBackend {
  /**
   * true = every preview must be approved by the signed-in user on the
   * host's page (out of band) before a confirm can execute. The agent or the
   * MCP client alone can then never complete a payment. On unless this is
   * explicitly false (only for tests or a host with its own out-of-band check).
   */
  requireApproval?: boolean;
  /** Store a new record; may return the URL where the user approves it. */
  put(token: string, record: RemoteConsentRecord, ttlSec: number): Promise<void | { approvalUrl?: string }>;
  get(token: string): Promise<RemoteConsentRecord | null>;
  /** Atomically mark the token used. true = this call won; false = already used. */
  claim(token: string, ttlSec: number): Promise<boolean>;
}

export interface ScopeBackends {
  consent?: RemoteConsentBackend;
}

/** Per-request scratch space (never shared between requests). */
export interface ScopeNotes {
  approvalUrl?: string;
}

export interface RequestScopeData<C> {
  config: C;
  env: Readonly<Record<string, string | undefined>>;
  backends: ScopeBackends;
  notes: ScopeNotes;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const scopeStore = new AsyncLocalStorage<RequestScopeData<any>>();

export function isRemoteScope(): boolean {
  return scopeStore.getStore() !== undefined;
}

export function scopeBackends(): ScopeBackends | undefined {
  return scopeStore.getStore()?.backends;
}

export function scopeNotes(): ScopeNotes | undefined {
  return scopeStore.getStore()?.notes;
}
