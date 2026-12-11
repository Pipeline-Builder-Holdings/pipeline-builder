// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * load-templates.sh refreshes samples that already exist.
 *
 * Re-running init-platform must leave the system org's samples matching the
 * files in deploy/samples/templates, so a fixed template reaches an installed
 * platform without a manual edit. The script runs for real here, against a fake
 * `curl` on PATH that answers 409 to every create and records each call.
 */

import { spawnSync } from 'child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, expect } from '@jest/globals';
import { REPO_ROOT } from '../src/index.js';

const SYSTEM_ORG_ID = '000000000000000000000001';
const TEMPLATES_DIR = join(REPO_ROOT, 'deploy/samples/templates');

const sampleNames = readdirSync(TEMPLATES_DIR)
  .filter(d => existsSync(join(TEMPLATES_DIR, d, 'template.json')))
  .map(d => (JSON.parse(readFileSync(join(TEMPLATES_DIR, d, 'template.json'), 'utf8')) as { name: string }).name);

/**
 * A fake curl. POST answers 409, PUT answers 200, and a list GET returns the
 * requested name three times: in another org, in the system org (the one to
 * refresh) and as a longer name the substring filter also matches. With
 * `listMatches=false` the list holds no system-org row of that exact name.
 */
function runLoader(listMatches: boolean): { status: number | null; out: string; calls: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'load-templates-'));
  const log = join(dir, 'calls.log');
  const curl = join(dir, 'curl');
  writeFileSync(curl, `#!/usr/bin/env bash
method=GET; url=""; name=""; prev=""; body=""
for a in "$@"; do
  case "$prev" in
    -X) method="$a" ;;
    --data-urlencode) case "$a" in name=*) name="\${a#name=}" ;; esac ;;
    -d) body="$a" ;;
  esac
  case "$a" in http*) url="$a" ;; esac
  prev="$a"
done
printf '%s %s %s\\n' "$method" "$url" "$name" >> "${log}"
case "$method" in
  POST) printf 409 ;;
  PUT)  jq -e '.visibility == "public" and (.props | type == "object")' "\${body#@}" >/dev/null && printf 200 || printf 400 ;;
  GET)
    if [ "${listMatches}" = true ]; then
      jq -n --arg n "$name" --arg o "${SYSTEM_ORG_ID}" '{data:{templates:[
        {id:"other-org", name:$n, orgId:"org-x"},
        {id:("sys:" + $n), name:$n, orgId:$o},
        {id:"substring", name:($n + " copy"), orgId:$o}]}}'
    else
      jq -n --arg n "$name" '{data:{templates:[{id:"other-org", name:$n, orgId:"org-x"}]}}'
    fi ;;
esac
`);
  chmodSync(curl, 0o755);
  const r = spawnSync('bash', [join(REPO_ROOT, 'deploy/bin/load-templates.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      PLATFORM_TOKEN: 'x'.repeat(24),
      PLATFORM_BASE_URL: 'https://platform.test',
      UPLOAD_DELAY: '0',
      UPLOAD_RETRIES: '1',
    },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').map(l => l.trim()).filter(Boolean) : [];
  return { status: r.status, out: r.stdout + r.stderr, calls };
}

describe('load-templates.sh on a platform that already has the samples', () => {
  it('PUTs each shipped template over the system-org row of the same name', () => {
    expect(sampleNames.length).toBeGreaterThan(0);
    const { status, out, calls } = runLoader(true);

    expect(status).toBe(0);
    const puts = calls.filter(c => c.startsWith('PUT '));
    expect(puts.sort()).toEqual(
      sampleNames.map(n => `PUT https://platform.test/api/pipeline-templates/sys:${n}`).sort(),
    );
    expect(out).toMatch(/Failed:\s+0/);
    expect(out).toMatch(/Skipped:\s+0/);
  });

  it('fails the run when the 409 has no system-org template to refresh', () => {
    const { status, out, calls } = runLoader(false);

    expect(status).toBe(1);
    expect(calls.some(c => c.startsWith('PUT '))).toBe(false);
    expect(out).toContain('no system-org template named');
  });
});
