// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createEnvRedisClient, createLogger, errorMessage } from '@pipeline-builder/api-core';

const logger = createLogger('gc-history');

/** Redis list holding the run records, newest first. */
export const GC_HISTORY_KEY = 'image-registry:gc-history';

/** Runs kept: older ones are trimmed on every write. The list has no TTL. */
export const GC_HISTORY_CAP = 50;

/** How a run ended. */
export type GcRunOutcome = 'success' | 'partial' | 'failed' | 'aborted';

/**
 * One registry GC run — a manual `POST /api/admin/gc` (one namespace) or one
 * scheduled sweep (every `org-*` namespace, summed into one record). Dry runs
 * are recorded too: their `candidates` is what a real run would have pruned.
 */
export interface GcRunRecord {
  id: string;
  trigger: 'manual' | 'scheduled';
  /** The namespace (`org-acme/`); `org-*` for a scheduled sweep. */
  prefix: string;
  dryRun: boolean;
  maxAgeDays: number;
  startedAt: string;
  finishedAt: string;
  /** The caller; `{ id: 'system' }` for the scheduler. */
  by: { id: string; email?: string };
  reposScanned: number;
  candidates: number;
  manifestsDeleted: number;
  companionsDeleted: number;
  /**
   * The drop in the namespace's storage rollup across a manual real run (GC
   * removes REFERENCES: the rollup drops at once, while disk blobs go at the
   * registry's own blob-gc). Null for dry runs, scheduled sweeps, and when a
   * measurement failed.
   */
  bytesFreed: number | null;
  outcome: GcRunOutcome;
  error?: string;
}

/** Where the records live: Redis when configured, else this process. */
export interface GcHistoryStore {
  push(record: GcRunRecord): Promise<void>;
  /** The newest `limit` records, newest first. */
  list(limit: number): Promise<GcRunRecord[]>;
}

interface RedisList {
  lpush(key: string, value: string): Promise<unknown>;
  ltrim(key: string, start: number, stop: number): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
}

function parse(raw: string): GcRunRecord | null {
  try {
    return JSON.parse(raw) as GcRunRecord;
  } catch {
    return null;
  }
}

/** The in-process store (no Redis): each pod keeps its own runs. */
export function createMemoryGcHistoryStore(): GcHistoryStore {
  const runs: GcRunRecord[] = [];
  return {
    push: async (record) => {
      runs.unshift(record);
      runs.splice(GC_HISTORY_CAP);
    },
    list: async (limit) => runs.slice(0, limit),
  };
}

function createStore(): GcHistoryStore {
  const redis = createEnvRedisClient<RedisList>('gc-history');
  if (redis) {
    return {
      push: async (record) => {
        await redis.lpush(GC_HISTORY_KEY, JSON.stringify(record));
        await redis.ltrim(GC_HISTORY_KEY, 0, GC_HISTORY_CAP - 1);
      },
      list: async (limit) =>
        (await redis.lrange(GC_HISTORY_KEY, 0, limit - 1))
          .map(parse)
          .filter((r): r is GcRunRecord => r !== null),
    };
  }
  logger.info('Redis not configured — GC run history kept in process memory');
  return createMemoryGcHistoryStore();
}

let store: GcHistoryStore | null = null;
const getStore = (): GcHistoryStore => (store ??= createStore());

/** Tests: swap the backing store (null → recreate from env on next use). */
export function setGcHistoryStoreForTests(next: GcHistoryStore | null): void {
  store = next;
}

/** Record a run. Never throws: a history failure must not fail the GC it describes. */
export async function recordGcRun(record: GcRunRecord): Promise<void> {
  try {
    await getStore().push(record);
  } catch (err) {
    logger.warn('GC run not recorded', { id: record.id, trigger: record.trigger, error: errorMessage(err) });
  }
}

/** The newest `limit` runs, newest first. Throws when the store cannot be read. */
export function listGcRuns(limit: number = GC_HISTORY_CAP): Promise<GcRunRecord[]> {
  return getStore().list(Math.min(limit, GC_HISTORY_CAP));
}

/** Outcome of one namespace's GC result. */
export function gcOutcome(result: { reposScanned: number; failedRepos: number; aborted?: boolean }): GcRunOutcome {
  if (result.aborted) return 'aborted';
  if (result.failedRepos > 0) return result.failedRepos >= result.reposScanned ? 'failed' : 'partial';
  return 'success';
}
