// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Nx orders builds by the dependencies each package.json declares. A package
 * whose source or tests import another workspace package's build output
 * without declaring it only works when that other package happens to be
 * built already: on a run where only the importer is affected, its typecheck
 * fails with "Cannot find module '../../pipeline-events/lib/config.js'".
 */

import { execFileSync } from 'child_process';
import { readdirSync, existsSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from '@jest/globals';
import { read, REPO_ROOT } from '../src/index.js';

type Pkg = { name: string; dependencies?: object; devDependencies?: object; peerDependencies?: object };

/** Every workspace project dir (packages/*, api/*) with its package.json. */
function projects(): Array<{ dir: string; pkg: Pkg }> {
  return ['packages', 'api'].flatMap((root) => readdirSync(join(REPO_ROOT, root))
    .filter((d) => existsSync(join(REPO_ROOT, root, d, 'package.json')))
    .map((d) => ({ dir: `${root}/${d}`, pkg: JSON.parse(read(`${root}/${d}/package.json`)) as Pkg })));
}

describe('workspace imports are declared dependencies', () => {
  it('every relative import of a sibling package\'s lib/ names a declared dependency', () => {
    const all = projects();
    const byDir = new Map(all.map((p) => [p.dir.split('/')[1], p.pkg.name]));
    const missing: string[] = [];
    for (const { dir, pkg } of all) {
      const declared = new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
        ...Object.keys(pkg.peerDependencies ?? {}),
      ]);
      let out = '';
      try {
        out = execFileSync('git', ['grep', '-h', '-o', '-E', String.raw`\.\./\.\./[a-z-]+/lib/`, '--', `${dir}/src`, `${dir}/test`], { cwd: REPO_ROOT, encoding: 'utf-8' });
      } catch (e) {
        if ((e as { status?: number }).status !== 1) throw e;
      }
      for (const sibling of new Set(out.split('\n').filter(Boolean).map((m) => m.split('/')[2]))) {
        const name = byDir.get(sibling);
        if (name && name !== pkg.name && !declared.has(name)) missing.push(`${pkg.name} imports ${name} without declaring it`);
      }
    }
    expect(missing).toEqual([]);
  });
});
