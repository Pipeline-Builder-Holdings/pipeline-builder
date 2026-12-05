// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The replica gate's per-tier FLOOR must be the tier's EFFECTIVE worker
 * concurrency (catalog default + `PLUGIN_BUILD_CONCURRENCY_<TIER>` overlay), the
 * same figure the tier Worker fetches with. A floor read from the catalog alone
 * queued every build an operator's raised concurrency let the worker fetch
 * (with borrowing at its default 0), so raising the tier row did nothing.
 */

import { jest, describe, it, expect, afterEach, beforeEach } from '@jest/globals';
import { BUILD_TIER_CONCURRENCY } from '@pipeline-builder/api-core';
import { stubModule, type AnyFn } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: jest.fn<AnyFn>(),
  setGauge: jest.fn<AnyFn>(),
  observe: jest.fn<AnyFn>(),
}));

const { withReplicaBuildSlot, buildGateState, _resetBuildGate } = await import('../src/queue/build-gate.js');

describe('replica gate floor honours the per-tier concurrency override', () => {
  beforeEach(() => { _resetBuildGate(); });
  afterEach(() => {
    delete process.env.PLUGIN_BUILD_CONCURRENCY_DEVELOPER;
    delete process.env.PLUGIN_BUILD_BORROW_MAX;
  });

  it('admits as many developer builds as PLUGIN_BUILD_CONCURRENCY_DEVELOPER allows', async () => {
    const raised = BUILD_TIER_CONCURRENCY.developer + 2;
    process.env.PLUGIN_BUILD_CONCURRENCY_DEVELOPER = String(raised);
    const releases: Array<() => void> = [];
    const runs = Array.from({ length: raised }, () =>
      withReplicaBuildSlot('developer', () => new Promise<void>((r) => { releases.push(r); })));
    await Promise.resolve();
    await Promise.resolve();

    expect(buildGateState()).toEqual({ inFlight: raised, waiting: 0 });

    releases.forEach((r) => r());
    await Promise.all(runs);
  });
});
