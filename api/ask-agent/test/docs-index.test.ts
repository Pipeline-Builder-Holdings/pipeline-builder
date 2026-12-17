// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * services/docs-index.ts — the how-to grounding corpus: every `*.md` under
 * ASK_DOCS_DIR (recursively, nothing else) becomes a doc with a docs-site url;
 * the built index is cached once built, concurrent first callers share ONE
 * build, and an EMPTY corpus (missing dir) is never cached so a later call
 * retries instead of leaving every answer ungrounded for the process lifetime.
 */

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { stubModule, type AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const DIR = mkdtempSync(join(tmpdir(), 'ask-docs-'));
process.env.ASK_DOCS_DIR = join(DIR, 'docs');

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());
const built: Array<Array<{ id: string; url: string; content: string }>> = [];
const buildDocsIndexFromFiles = jest.fn<AnyFn>((files: Array<{ id: string; url: string; content: string }>) => {
  built.push(files);
  return { size: files.length, search: () => [] };
});
jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', { buildDocsIndexFromFiles }));
const setGauge = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { setGauge }));

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

beforeEach(() => {
  jest.resetModules();
  built.length = 0;
  buildDocsIndexFromFiles.mockClear();
  setGauge.mockClear();
  process.env.ASK_DOCS_DIR = join(DIR, 'docs');
  rmSync(join(DIR, 'docs'), { recursive: true, force: true });
});

const load = async () => (await import('../src/services/docs-index.js')).getDocsIndex;

describe('getDocsIndex', () => {
  it('indexes every markdown file recursively, with a docs-site url, and ignores other files', async () => {
    mkdirSync(join(DIR, 'docs', 'runbooks'), { recursive: true });
    writeFileSync(join(DIR, 'docs', 'deployment.md'), '# Deploy');
    writeFileSync(join(DIR, 'docs', 'runbooks', 'secret-rotation.md'), '# Rotate');
    writeFileSync(join(DIR, 'docs', 'diagram.png'), 'not markdown');
    const getDocsIndex = await load();
    const index = await getDocsIndex();
    expect(index.size).toBe(2);
    expect(built[0]!.map((f) => [f.id, f.url]).sort()).toEqual([
      ['deployment.md', 'docs/deployment'],
      ['runbooks/secret-rotation.md', 'docs/runbooks/secret-rotation'],
    ]);
  });

  it('builds once: concurrent first callers share the build and later calls hit the cache', async () => {
    mkdirSync(join(DIR, 'docs'), { recursive: true });
    writeFileSync(join(DIR, 'docs', 'a.md'), '# A');
    const getDocsIndex = await load();
    const [a, b] = await Promise.all([getDocsIndex(), getDocsIndex()]);
    const c = await getDocsIndex();
    expect(a).toBe(b);
    expect(c).toBe(a);
    expect(buildDocsIndexFromFiles).toHaveBeenCalledTimes(1);
  });

  it('never caches an EMPTY corpus, but backs off 60s before rebuilding it', async () => {
    let now = 1_000_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const getDocsIndex = await load();
      expect((await getDocsIndex()).size).toBe(0);
      mkdirSync(join(DIR, 'docs'), { recursive: true });
      writeFileSync(join(DIR, 'docs', 'late.md'), '# Late');
      // Within the back-off: the empty index is served, no rebuild (a hot loop of
      // directory walks per question on a broken image).
      now += 59_000;
      expect((await getDocsIndex()).size).toBe(0);
      expect(buildDocsIndexFromFiles).toHaveBeenCalledTimes(1);
      now += 2_000;
      expect((await getDocsIndex()).size).toBe(1);
      expect(buildDocsIndexFromFiles).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('publishes the chunk count as ask_docs_index_chunks, zero included', async () => {
    const getDocsIndex = await load();
    await getDocsIndex();
    expect(setGauge).toHaveBeenLastCalledWith('ask_docs_index_chunks', {}, 0);
    jest.resetModules();
    mkdirSync(join(DIR, 'docs'), { recursive: true });
    writeFileSync(join(DIR, 'docs', 'a.md'), '# A');
    await (await load())();
    expect(setGauge).toHaveBeenLastCalledWith('ask_docs_index_chunks', {}, 1);
  });

  it('publishes zero when the build throws, so the empty-corpus alert still fires', async () => {
    mkdirSync(join(DIR, 'docs'), { recursive: true });
    writeFileSync(join(DIR, 'docs', 'deployment.md'), '# Deploy');
    buildDocsIndexFromFiles.mockImplementationOnce(() => { throw new Error('chunker failed'); });
    const getDocsIndex = await load();
    await expect(getDocsIndex()).rejects.toThrow('chunker failed');
    expect(setGauge).toHaveBeenCalledWith('ask_docs_index_chunks', {}, 0);
  });

  it('links a README to its FOLDER (docs/plugins/), as the docs site serves it', async () => {
    mkdirSync(join(DIR, 'docs', 'plugins'), { recursive: true });
    writeFileSync(join(DIR, 'docs', 'plugins', 'README.md'), '# Plugins');
    writeFileSync(join(DIR, 'docs', 'plugins', 'ai.md'), '# AI');
    await (await load())();
    expect(built[0]!.map((f) => [f.id, f.url]).sort()).toEqual([
      ['plugins/README.md', 'docs/plugins/'],
      ['plugins/ai.md', 'docs/plugins/ai'],
    ]);
  });
});

describe('the REAL docs corpus (drift guard)', () => {
  const REPO_DOCS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'docs');
  /** Repository docs, not product docs: excluded from grounding, and nothing else is. */
  const EXCLUDED = ['README.md', 'content-index.md', 'permission-contract.md', 'testing.md'];

  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return walk(full);
    return e.isFile() && e.name.endsWith('.md') ? [relative(REPO_DOCS, full).split(sep).join('/')] : [];
  });

  it('indexes exactly docs/**/*.md minus the non-product docs, every runbook included', async () => {
    process.env.ASK_DOCS_DIR = REPO_DOCS;
    const { NON_PRODUCT_DOCS, getDocsIndex } = await import('../src/services/docs-index.js');
    expect([...NON_PRODUCT_DOCS].sort()).toEqual(EXCLUDED);
    await getDocsIndex();
    const ids = built[0]!.map((f) => f.id).sort();
    const onDisk = walk(REPO_DOCS);
    expect(ids).toEqual(onDisk.filter((id) => !EXCLUDED.includes(id)).sort());
    const runbooks = onDisk.filter((id) => id.startsWith('runbooks/'));
    expect(runbooks.length).toBeGreaterThan(0);
    for (const r of runbooks) expect(ids).toContain(r);
  });

  it('names only real, indexed docs as operator-only', async () => {
    process.env.ASK_DOCS_DIR = REPO_DOCS;
    const { OPERATOR_DOCS, getDocsIndex } = await import('../src/services/docs-index.js');
    await getDocsIndex();
    const ids = built[0]!.map((f) => f.id);
    expect(OPERATOR_DOCS.size).toBeGreaterThan(0);
    for (const d of OPERATOR_DOCS) expect(ids).toContain(d);
  });
});
