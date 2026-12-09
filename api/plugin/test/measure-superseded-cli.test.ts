// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The operator CLI `scripts/measure-superseded` never reaches startServer's
 * environment check, so it runs its own over EVERY setting the measurement
 * reads — the shared ones too (pipeline-data's database knobs, the S3 client),
 * not only the plugin service's own `config`. A malformed shared value used to
 * slip past it and the run measured on the default.
 */

import { jest, describe, it, expect, afterEach } from '@jest/globals';

const measureSuperseded = jest.fn(async () => ({ versions: 0 }));
jest.unstable_mockModule('../src/services/retention/measure.js', () => ({ measureSuperseded }));

const { resetEnvProblems } = await import('@pipeline-builder/api-core');

afterEach(() => {
  delete process.env.SOFT_DELETE_PURGE_INTERVAL_HOURS;
  resetEnvProblems();
  jest.restoreAllMocks();
});

describe('measure-superseded CLI', () => {
  it('refuses the run (exit 1, nothing measured) on a malformed pipeline-data setting', async () => {
    process.env.SOFT_DELETE_PURGE_INTERVAL_HOURS = 'six';
    const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await import('../src/scripts/measure-superseded.js');

    expect(exit).toHaveBeenCalledWith(1);
    expect(exit).not.toHaveBeenCalledWith(0);
    expect(measureSuperseded).not.toHaveBeenCalled();
    expect(String(stderr.mock.calls[0]?.[0])).toMatch(/SOFT_DELETE_PURGE_INTERVAL_HOURS/);
  });
});
