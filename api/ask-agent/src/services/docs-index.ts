// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { buildDocsIndexFromFiles } from '@pipeline-builder/ai-core';
import type { GroundingIndex, DocFile } from '@pipeline-builder/ai-core';
import { createLogger } from '@pipeline-builder/api-core';
import { setGauge } from '@pipeline-builder/api-server';
import { config } from '../config.js';

const logger = createLogger('ask-docs-index');

// Directory the how-to grounding corpus is loaded from. The service image bundles
// the repo's `docs/*.md` (the source-of-truth the in-app help mirrors); override the
// location with ASK_DOCS_DIR.
const DOCS_DIR = config.docsDir;

let cached: GroundingIndex | null = null;
let building: Promise<GroundingIndex> | null = null;

/**
 * How long an EMPTY index is served before the corpus is walked again. Without
 * it a broken image (no docs bundled) re-walked the directory on every
 * question; with it the retry is bounded and a late-mounted corpus still loads.
 */
const EMPTY_INDEX_RETRY_MS = 60_000;
let empty: { index: GroundingIndex; at: number } | null = null;

/** Recursively collect `*.md` file paths under `dir`. */
async function walkMarkdown(dir: string, out: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out; // missing dir → empty corpus (logged by caller via size 0)
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkMarkdown(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Docs that are about the REPOSITORY, not the product — excluded from the
 * grounding corpus.
 *
 * `walkMarkdown` takes everything under `docs/`, the two contributor docs
 * included. The in-app help generator excludes exactly these, as docs that
 * "document the test suite rather than the product", and the agent answers the
 * same users help serves: it must not cite the test suite or an internal
 * permission table at people asking how to use the product.
 *
 * Everything else stays, deliberately: `docs/plugins/**` and `docs/runbooks/**`
 * are product and operator content that help omits only because other topics
 * already cover them, and an agent is a better fit for that long tail than an
 * accordion is.
 *
 * `README.md` and `content-index.md` are the corpus's own tables of contents:
 * every heading in them names another doc, so they out-ranked the doc they
 * point at and the answer cited an index instead of the page.
 *
 * `test/docs-index.test.ts` pins this against the REAL `docs/` tree: the indexed
 * ids are exactly `docs/**\/*.md` minus this set, and every `docs/runbooks/*.md`
 * is among them — so a doc added (or a runbook) is grounded without anyone
 * remembering to list it, and only this set can take one out.
 */
export const NON_PRODUCT_DOCS: ReadonlySet<string> = new Set([
  'README.md',
  'content-index.md',
  'permission-contract.md',
  'testing.md',
]);

/**
 * Docs written for the people who RUN the platform, not the organizations that
 * use it: deploy settings, the mesh, failover, the billing providers' setup and
 * the staff runbooks. They stay in the index, but only a superadmin's answers
 * are grounded on them (`answer_how_to`, `explain_error`, `POST /ask-agent`
 * pass them as `excludeDocs` for everyone else). Without this, a tenant asking
 * "where do I download my invoices" was answered from the Stripe setup guide,
 * and every such hit took one of the few grounding slots.
 *
 * `test/docs-index.test.ts` pins that every entry is a real doc, so a rename
 * cannot quietly put an operator doc back in front of tenants.
 */
export const OPERATOR_DOCS: ReadonlySet<string> = new Set([
  'architecture-flow.md',
  'billing-providers.md',
  'deploy-operations.md',
  'environment-variables.md',
  'service-mesh.md',
  'runbooks/ecosystem-moderation.md',
  'runbooks/postgres-failover.md',
  'runbooks/postgres-scaling.md',
  'runbooks/secret-rotation.md',
]);

/**
 * The docs-site page for a doc id: `authentication.md` → `docs/authentication`;
 * a README is its folder's index page (`plugins/README.md` → `docs/plugins/`,
 * `README.md` → `docs/`).
 */
function docsUrlOf(rel: string): string {
  if (rel === 'README.md') return 'docs/';
  if (rel.endsWith('/README.md')) return `docs/${rel.slice(0, -'README.md'.length)}`;
  return `docs/${rel.replace(/\.md$/, '')}`;
}

/** Load every product `docs/**.md` file into {@link DocFile}s (id + content + docs-site url). */
async function loadDocFiles(): Promise<DocFile[]> {
  const paths = await walkMarkdown(DOCS_DIR);
  const files: DocFile[] = [];
  for (const path of paths) {
    const rel = relative(DOCS_DIR, path).split(sep).join('/');
    if (NON_PRODUCT_DOCS.has(rel)) continue;
    const content = await readFile(path, 'utf8');
    files.push({ id: rel, content, url: docsUrlOf(rel) });
  }
  return files;
}

/**
 * Lazily build and cache the BM25 grounding index over the docs corpus. Built once
 * per process on first use; the corpus is static within a deploy.
 *
 * @returns The queryable grounding index
 */
export async function getDocsIndex(): Promise<GroundingIndex> {
  if (cached) return cached;
  if (empty && Date.now() - empty.at < EMPTY_INDEX_RETRY_MS) return empty.index;
  // Dedupe concurrent first-callers by caching the in-flight promise, not just the result.
  if (building) return building;
  building = (async () => {
    let files: DocFile[];
    let index: GroundingIndex;
    try {
      files = await loadDocFiles();
      index = buildDocsIndexFromFiles(files);
    } catch (err) {
      // A failed build is an empty corpus to the alert: publish the 0 it reads.
      setGauge('ask_docs_index_chunks', {}, 0);
      throw err;
    }
    // Published on every build, zero included: an alert on an empty corpus needs the 0.
    setGauge('ask_docs_index_chunks', {}, index.size);
    if (index.size === 0) {
      // Do NOT cache an empty index for good — a missing/transient corpus would
      // otherwise leave every how-to answer ungrounded for the whole process
      // lifetime. Warn loudly and retry after EMPTY_INDEX_RETRY_MS.
      logger.warn('Docs grounding index is EMPTY — how-to answers will be ungrounded', { files: files.length, dir: DOCS_DIR, retryInMs: EMPTY_INDEX_RETRY_MS });
      empty = { index, at: Date.now() };
      return index;
    }
    empty = null;
    cached = index;
    logger.info('Docs grounding index built', { files: files.length, chunks: index.size, dir: DOCS_DIR });
    return index;
  })();
  try {
    return await building;
  } finally {
    building = null;
  }
}
