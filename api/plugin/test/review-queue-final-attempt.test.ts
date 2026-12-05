// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * BullMQ fails a job TERMINALLY when the thrown error is an
 * `UnrecoverableError` by class OR by name (`err.name == 'UnrecoverableError'`).
 * `assertPluginNameUnlocked` relies on the by-name form (its error stays an
 * AppError so a route answers 409). The failure handlers' own "is this the
 * last attempt?" check must agree with BullMQ, or a build refused by the name
 * lock is never cleaned up: no slot refund, no context cleanup, no terminal
 * event — BullMQ will not run it again.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  db: undefined,
  schema: {},
  reportingService: {},
  runWithTenantContext: (_org: string, fn: () => unknown) => fn(),
  withTenantTx: async () => undefined,
}));

const { AppError, ErrorCode } = await import('@pipeline-builder/api-core');
const { classifyFailure, isFinalAttempt } = await import('../src/queue/build-failures.js');

describe('isFinalAttempt / classifyFailure agree with BullMQ on a by-name UnrecoverableError', () => {
  const byName = (): Error => Object.assign(
    new AppError(409, ErrorCode.PLUGIN_NAME_LOCKED, 'Plugin "x" is being deleted'),
    { name: 'UnrecoverableError' },
  );

  it('is the final attempt even with attempts left', () => {
    expect(isFinalAttempt({ attemptsMade: 1, opts: { attempts: 3 } }, byName())).toBe(true);
  });

  it('is permanent even when it is not an AppError', () => {
    const plain = Object.assign(new Error('refused'), { name: 'UnrecoverableError' });
    expect(classifyFailure(plain)).toBe('permanent');
  });

  it('still treats an ordinary error with attempts left as not final', () => {
    expect(isFinalAttempt({ attemptsMade: 1, opts: { attempts: 3 } }, new Error('flaky'))).toBe(false);
  });
});
