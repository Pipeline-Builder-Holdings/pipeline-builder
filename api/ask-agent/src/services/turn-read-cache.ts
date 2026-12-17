// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The per-turn read cache: within ONE agent turn, tools that GET the same peer
 * path share one request (`inspect_pipeline` then `propose_pipeline_edit` on one
 * id; `/plugins/installs` and `/quotas` read by several tools).
 *
 * It wraps the forwarded clients the turn route builds (routes/agent.ts), so it
 * sits BELOW the tools and is invisible to them: a tool still issues every read
 * it issues (rule R4 counts those), and the tool harness, which hands the tools
 * raw recording clients, never sees it. A new cache is built for every turn, so
 * nothing carries between turns or callers; every client of a turn rides the
 * same caller token and the same turn signal, so sharing an in-flight request
 * shares nothing a waiter would not have had anyway.
 *
 * What it takes, and what it never does:
 *  - GETs only, keyed by service and the EXACT path string (the query is part
 *    of it). A POST, a GET carrying options (a deadline-trimmed `timeoutMs`, a
 *    `generation`) and platform `/config` go straight to the peer;
 *  - the in-flight request is shared, and a failure is dropped at once:
 *    concurrent waiters see the same failure, a later read asks again;
 *  - every caller, the first included, gets its own `structuredClone`, so one
 *    tool shaping (mutating) its result cannot change another's;
 *  - memory is bounded per turn: at most {@link TURN_READ_CACHE_MAX_ENTRIES}
 *    entries (the oldest evicted first), and a body whose JSON is longer than
 *    {@link TURN_READ_CACHE_MAX_BODY_CHARS} is not kept.
 *
 * A stale read is acceptable: a draft built on one still carries the
 * `expectedUpdatedAt` it read, and the peer refuses it at Apply (412).
 */

import { recordReadCache, type ReadCacheService } from './ai-metrics.js';
import type { CallOptions, ServiceClient } from './internal-http.js';

/** Most entries one turn keeps (oldest evicted first). */
export const TURN_READ_CACHE_MAX_ENTRIES = 16;

/** Longest body (its `JSON.stringify` length) one entry keeps: 256 KiB. */
export const TURN_READ_CACHE_MAX_BODY_CHARS = 256 * 1024;

/** Platform's public instance switches: read outside the turn, never cached here. */
const isConfigPath = (path: string): boolean => path === '/config' || path.startsWith('/config?');

/** A body too large to keep, or one that does not serialise. */
function tooLargeToKeep(body: unknown): boolean {
  try {
    const json = JSON.stringify(body);
    return json !== undefined && json.length > TURN_READ_CACHE_MAX_BODY_CHARS;
  } catch {
    return true;
  }
}

/** One turn's shared GETs. Build one per turn; never share it between turns. */
export class TurnReadCache {
  private readonly entries = new Map<string, Promise<unknown>>();

  /**
   * The body at `key`: an entry already held (settled or in flight) is a hit;
   * otherwise `load()` is sent and its promise kept until it fails or proves
   * too large. Each call resolves to its own copy.
   */
  read(service: ReadCacheService, key: string, load: () => Promise<unknown>): Promise<unknown> {
    let entry = this.entries.get(key);
    if (entry) {
      recordReadCache(service, 'hit');
    } else {
      recordReadCache(service, 'miss');
      const pending = Promise.resolve(load());
      entry = pending;
      if (this.entries.size >= TURN_READ_CACHE_MAX_ENTRIES) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
      this.entries.set(key, pending);
      const drop = () => { if (this.entries.get(key) === pending) this.entries.delete(key); };
      pending.then((body) => { if (tooLargeToKeep(body)) drop(); }, drop);
    }
    return entry.then((body) => structuredClone(body));
  }
}

/**
 * `client` with its plain GETs answered through `cache` (see the module notes
 * for what bypasses it). `service` is the peer it is bound to, for the metric.
 */
export function cachedClient(client: ServiceClient, service: ReadCacheService, cache: TurnReadCache): ServiceClient {
  return {
    get: (path: string, opts?: CallOptions) => {
      if (opts !== undefined || isConfigPath(path)) {
        recordReadCache(service, 'skip');
        return opts === undefined ? client.get(path) : client.get(path, opts);
      }
      return cache.read(service, `${service} GET ${path}`, () => client.get(path));
    },
    post: (path: string, body: unknown, opts?: CallOptions) => (opts === undefined ? client.post(path, body) : client.post(path, body, opts)),
  };
}
