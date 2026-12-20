// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * setup-account's real AWS half: which account and region its calls reach. The
 * SDK clients and the spawned `aws` / `cdk` must agree on the credentials, so
 * the children inherit the environment applyAwsProfile settled and are never
 * given `--profile` (which the AWS CLI prefers over environment credentials).
 */

import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const realCp = await import('node:child_process');
const spawned: string[][] = [];
const cpMock = {
  ...realCp,
  execFileSync: (cmd: string, args: string[]) => { spawned.push([cmd, ...args]); return Buffer.from(''); },
  execFile: (cmd: string, args: string[], _o: unknown, cb: (e: null, out: string, err: string) => void) => { spawned.push([cmd, ...args]); cb(null, '["us-east-1"]', ''); },
};
jest.unstable_mockModule('child_process', () => ({ ...cpMock, default: cpMock }));

const stsRegions: unknown[] = [];
const realSts = await import('@aws-sdk/client-sts');
jest.unstable_mockModule('@aws-sdk/client-sts', () => ({
  ...realSts,
  STSClient: class { constructor(c: { region?: string }) { stsRegions.push(c.region); } async send() { return { Account: '111111111111' }; } },
}));
const cdkCommands: string[] = [];
const realCdk = await import('../src/utils/cdk-utils.js');
jest.unstable_mockModule('../src/utils/cdk-utils.js', () => ({ ...realCdk, executeCdkShellCommand: (c: string) => { cdkCommands.push(c); } }));

const { awsEnabledRegions, realAwsDeps } = await import('../src/commands/setup-account-deps.js');

beforeEach(() => { spawned.length = 0; stsRegions.length = 0; cdkCommands.length = 0; });

describe('realAwsDeps', () => {
  const deps = () => realAwsDeps(false);

  it('reads the account id in the home region, so it works with no region configured', async () => {
    await expect(deps().accountId('us-west-2')).resolves.toBe('111111111111');
    expect(stsRegions).toEqual(['us-west-2']);
  });

  it('uploads the template only when given a bucket', async () => {
    const stack = { stackName: 's', template: {}, parameters: ['A=b'], region: 'eu-west-2' };
    await deps().deployStack(stack);
    expect(spawned[0]).not.toContain('--s3-bucket');
    await deps().deployStack({ ...stack, s3Bucket: 'bkt' });
    expect(spawned[1]).toEqual(expect.arrayContaining(['--s3-bucket', 'bkt', '--s3-prefix', 'pipeline-builder-account']));
  });

  it('gives the aws and cdk children no --profile: they inherit the credentials the SDK clients use', async () => {
    await deps().deployStack({ stackName: 's', template: {}, parameters: [], region: 'us-east-1' });
    await awsEnabledRegions('us-east-1');
    await deps().runBootstrap('us-east-1', 'hnb659fds');
    expect(spawned).toHaveLength(2);
    expect(spawned.flat()).not.toContain('--profile');
    expect(cdkCommands).toHaveLength(1);
    expect(cdkCommands[0]).not.toContain('--profile');
  });
});
