// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Cancelling a RUNNING plugin build (`POST /plugins/queue/:jobId/cancel`).
 *
 * A queued build is simply removed by the route. A running one belongs to a
 * worker on some replica, so the route cannot stop it directly: it sets a flag
 * in the tier queue's Redis, and the worker running the build polls for it
 * ({@link watchBuildCancel}). Once the flag is seen, the watch's signal aborts
 * (which kills the buildctl / crane process in flight) and the worker's next
 * check throws {@link BuildCancelledError}. That error is a BullMQ
 * `UnrecoverableError`, so the build fails for good on the permanent-failure
 * path: its `plugins` slot is refunded, its staged context removed, and it is
 * never retried.
 */

import { ErrorCode, createLogger, errorMessage } from '@pipeline-builder/api-core';
import { UnrecoverableError } from 'bullmq';

const logger = createLogger('plugin-build-cancel');

/** How often a running build looks for its cancel flag. */
export const BUILD_CANCEL_POLL_MS = 2_000;

/** How long a cancel flag lives: longer than any build attempt runs. */
const BUILD_CANCEL_TTL_SECONDS = 24 * 60 * 60;

/** The minimal Redis surface the flag needs (an ioredis client). */
export interface CancelFlagStore {
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  exists(key: string): Promise<number>;
}

/** The flag's key: job ids are per tier queue, so the queue name is part of it. */
export function buildCancelKey(queueName: string, jobId: string): string {
  return `plugin-build-cancel:${queueName}:${jobId}`;
}

/** Ask the worker running `jobId` to stop. `by` (the caller) is stored for the log. */
export async function requestBuildCancel(store: CancelFlagStore, queueName: string, jobId: string, by: string): Promise<void> {
  await store.set(buildCancelKey(queueName, jobId), by, 'EX', BUILD_CANCEL_TTL_SECONDS);
}

/** Whether a cancel was asked for `jobId`. */
export async function buildCancelRequested(store: CancelFlagStore, queueName: string, jobId: string): Promise<boolean> {
  return (await store.exists(buildCancelKey(queueName, jobId))) > 0;
}

/** A build stopped because its org cancelled it. Terminal: never retried. */
export class BuildCancelledError extends UnrecoverableError {
  readonly code = ErrorCode.PLUGIN_BUILD_CANCELLED;
  readonly statusCode = 409;
  constructor(jobId: string) {
    super(`Build ${jobId} was cancelled`);
  }
}

/** A running build's view of its cancel flag. */
export interface BuildCancelWatch {
  /** Aborts once the flag is seen; hand it to the build subprocesses. */
  readonly signal: AbortSignal;
  /** Look now; throws {@link BuildCancelledError} when cancelled. */
  check(): Promise<void>;
  /** Stop polling (always, in the build's `finally`). */
  stop(): void;
}

/**
 * Poll the cancel flag of `jobId` every `pollMs` while its build runs. A Redis
 * error never cancels a build: the poll is retried on the next tick.
 */
export function watchBuildCancel(store: CancelFlagStore, queueName: string, jobId: string, pollMs = BUILD_CANCEL_POLL_MS): BuildCancelWatch {
  const controller = new AbortController();
  const look = async (): Promise<void> => {
    if (controller.signal.aborted) return;
    try {
      if (await buildCancelRequested(store, queueName, jobId)) {
        logger.info('Build cancel requested; stopping the build', { jobId, queueName });
        controller.abort(new BuildCancelledError(jobId));
      }
    } catch (err) {
      logger.debug('Could not read a build cancel flag', { jobId, error: errorMessage(err) });
    }
  };
  const timer = setInterval(() => { void look(); }, pollMs);
  timer.unref?.();
  return {
    signal: controller.signal,
    async check() {
      await look();
      if (controller.signal.aborted) throw new BuildCancelledError(jobId);
    },
    stop() { clearInterval(timer); },
  };
}
