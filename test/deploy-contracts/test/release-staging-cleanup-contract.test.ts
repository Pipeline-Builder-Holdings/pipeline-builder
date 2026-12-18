// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The release's "Delete the staging image" step runs against a fake `gh`
 * that behaves like GHCR: it refuses (HTTP 400) to delete a package's last
 * tagged version. The staging package only ever holds the release in
 * flight, so deleting version by version always hit that refusal and left
 * the staging index behind. The step must delete the whole package when
 * nothing else in it is tagged, and per version otherwise.
 */

import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, expect } from '@jest/globals';
import { parse } from 'yaml';
import { read } from '../src/index.js';

type Step = { name?: string; run?: string };
type Version = { id: number; metadata: { container: { tags: string[] } } };

const VERSION = '1.2.3';

function stagingStep(): string {
  const wf = parse(read('.github/workflows/release.yml')) as { jobs: Record<string, { steps: Step[] }> };
  const run = Object.values(wf.jobs).flatMap((j) => j.steps)
    .find((s) => s.name === 'Delete the staging image')?.run;
  if (!run) throw new Error('release.yml has no "Delete the staging image" step');
  return run;
}

/** Runs the step with fake gh/pnpm; returns the gh calls made and the output. */
function runStep(versions: Version[]): { calls: string[]; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'staging-cleanup-'));
  const bin = join(dir, 'bin');
  const proj = join(dir, 'proj');
  mkdirSync(bin);
  mkdirSync(proj);
  writeFileSync(join(proj, 'package.json'), JSON.stringify({ version: VERSION }));
  writeFileSync(join(dir, 'versions.json'), JSON.stringify(versions));
  const lastTagged = versions.filter((v) => v.metadata.container.tags.length > 0);
  writeFileSync(join(dir, 'last-tagged'), lastTagged.length === 1 ? String(lastTagged[0].id) : '');
  const log = join(dir, 'calls.log');

  writeFileSync(join(bin, 'pnpm'), `#!/bin/bash\necho '{"root":"${proj}"}'\n`);
  // Minimal GHCR: GET lists versions (honouring --jq), DELETE of the only
  // tagged version is refused like GHCR does, everything else succeeds.
  writeFileSync(join(bin, 'gh'), [
    '#!/bin/bash',
    `D=${dir}`,
    'echo "$*" >> "$D/calls.log"',
    'shift # api',
    'if [ "$1" = "-X" ] && [ "$2" = "DELETE" ]; then',
    '  path="$3"; id="${path##*/versions/}"',
    '  if [ "$id" != "$path" ] && [ -n "$(cat "$D/last-tagged")" ] && [ "$id" = "$(cat "$D/last-tagged")" ]; then',
    '    echo "gh: You cannot delete the last tagged version of a package. You must delete the package instead. (HTTP 400)" >&2; exit 1',
    '  fi',
    '  exit 0',
    'fi',
    'jqf=""; while [ $# -gt 0 ]; do [ "$1" = "--jq" ] && jqf="$2"; shift; done',
    'if [ -n "$jqf" ]; then jq -r "$jqf" "$D/versions.json"; else cat "$D/versions.json"; fi',
  ].join('\n'));
  chmodSync(join(bin, 'pnpm'), 0o755);
  chmodSync(join(bin, 'gh'), 0o755);

  const out = execFileSync('bash', ['-c', stagingStep()], {
    encoding: 'utf-8',
    env: { PATH: `${bin}:${process.env.PATH}`, PROJECT_NAME: 'image-registry', GH_TOKEN: 'x' },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n') : [];
  return { calls, out };
}

const v = (id: number, ...tags: string[]): Version => ({ id, metadata: { container: { tags } } });

describe('release staging cleanup', () => {
  it('deletes the whole staging package when this release is its only tagged version', () => {
    const { calls, out } = runStep([v(11, VERSION), v(12), v(13)]);
    const deletes = calls.filter((c) => c.includes('DELETE'));
    expect(deletes).toEqual(['api -X DELETE /orgs/pipeline-builder-holdings/packages/container/release-staging%2Fimage-registry']);
    expect(out).not.toContain('::warning::');
  });

  it('deletes only this release\'s versions when another tagged version remains', () => {
    const { calls, out } = runStep([v(11, VERSION), v(12), v(20, '9.9.9')]);
    const deletes = calls.filter((c) => c.includes('DELETE')).map((c) => c.split('/').pop());
    expect(deletes.sort()).toEqual(['11', '12']);
    expect(out).toContain('deleted 2 staging version(s)');
    expect(out).not.toContain('::warning::');
  });
});
