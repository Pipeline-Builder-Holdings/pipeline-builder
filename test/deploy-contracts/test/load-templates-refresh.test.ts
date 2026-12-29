// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * load-templates.sh refreshes samples that already exist, and skips samples
 * whose plugins the catalog does not hold.
 *
 * Re-running init-platform must leave the system org's samples matching the
 * files in deploy/samples/templates, so a fixed template reaches an installed
 * platform without a manual edit. Templates load by default but plugins do not,
 * so a sample whose plugins are missing is skipped rather than seeded broken.
 * The script runs for real here, against a fake `curl` on PATH that answers 409
 * to every create and records each call.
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
 *
 * A plugin lookup (GET /api/plugins) answers per `plugins`: `all` finds every
 * plugin, `none-of:<name>` finds every plugin but that one, `down` answers a body that is not JSON.
 */
function runLoader(listMatches: boolean, plugins = 'all'): { status: number | null; out: string; calls: string[] } {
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
case "$url" in
  */api/plugins)
    case "${plugins}" in
      all) jq -n --arg n "$name" '{data:{plugins:[{name:$n}]}}' ;;
      down) printf 'upstream unavailable' ;;
      none-of:*) if [ "$name" = "${plugins.replace(/^none-of:/, '')}" ]; then jq -n '{data:{plugins:[]}}'; else jq -n --arg n "$name" '{data:{plugins:[{name:$n}]}}'; fi ;;
    esac
    exit 0 ;;
esac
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

describe('load-templates.sh checks each sample\'s plugins first', () => {
  it('skips a sample whose plugin the catalog does not hold, and names it', () => {
    // git-secrets is in every sample but spring-boot-java.
    const { status, out, calls } = runLoader(true, 'none-of:git-secrets');

    expect(status).toBe(0);
    const puts = calls.filter(c => c.startsWith('PUT '));
    expect(puts).toEqual(['PUT https://platform.test/api/pipeline-templates/sys:spring-boot-java']);
    expect(out).toContain('SKIP (plugins not in the catalog: git-secrets@');
    expect(out).toMatch(new RegExp(`Skipped:\\s+${sampleNames.length - 1}`));
    expect(out).toContain('LOAD_PLUGINS=y');
  });

  it('uploads anyway, with a warning, when the catalog cannot be asked', () => {
    const { status, out, calls } = runLoader(true, 'down');

    expect(status).toBe(0);
    expect(calls.filter(c => c.startsWith('PUT ')).length).toBe(sampleNames.length);
    expect(out).toContain('could not check this template');
  });
});
