// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';

import { tokenize, chunkMarkdown, buildGroundingIndex, buildDocsIndexFromFiles } from '../src/grounding.js';

describe('tokenize', () => {
  it('lowercases, splits on non-alphanumerics, drops stopwords and 1-char tokens', () => {
    expect(tokenize('How do I configure Alertmanager?')).toEqual(['configure', 'alertmanager']);
  });

  it('splits identifiers on underscores/symbols and keeps the parts', () => {
    const t = tokenize('Set OPENAI_COMPATIBLE_BASE_URL to http://x');
    expect(t).toEqual(expect.arrayContaining(['set', 'openai', 'compatible', 'base', 'url', 'http']));
    expect(t).not.toContain('to'); // stopword
    expect(t).not.toContain('x'); // 1-char
  });
});

describe('chunkMarkdown', () => {
  it('splits into heading-scoped chunks and strips front-matter', () => {
    const md = [
      '---',
      'title: Deploy',
      '---',
      'Intro line before any heading.',
      '',
      '# Setup',
      'Run the installer.',
      '',
      '## Alertmanager',
      'Point your tooling at the in-cluster Alertmanager.',
    ].join('\n');

    const chunks = chunkMarkdown(md, { id: 'deployment.md', url: '/docs/deployment' });

    // intro + Setup + Alertmanager
    expect(chunks).toHaveLength(3);
    const alert = chunks.find((c) => c.title === 'Alertmanager');
    expect(alert).toBeDefined();
    expect(alert!.id).toBe('deployment.md#alertmanager');
    expect(alert!.url).toBe('/docs/deployment');
    expect(alert!.text).toContain('in-cluster Alertmanager');
  });

  it('skips empty sections', () => {
    const chunks = chunkMarkdown('# Empty\n\n# Real\nbody', { id: 'x.md' });
    expect(chunks.map((c) => c.title)).toEqual(['Real']);
  });

  it('does NOT treat # comment lines inside a fenced code block as headings', () => {
    const md = [
      '# Deploy',
      'Run these steps:',
      '```bash',
      '# Step 1: generate',
      'pb generate',
      '# Step 2: deploy',
      'pb deploy',
      '```',
      'Done.',
    ].join('\n');
    const chunks = chunkMarkdown(md, { id: 'deploy.md' });
    // One "Deploy" chunk — the fenced `# Step` lines must NOT split it.
    expect(chunks.map((c) => c.title)).toEqual(['Deploy']);
    expect(chunks[0].text).toContain('# Step 1: generate');
    expect(chunks[0].text).toContain('pb deploy');
  });

  it('closes a fence only on the SAME marker, so a ~~~ line inside ``` does not reopen headings', () => {
    const md = [
      '# Shell',
      '```text',
      '~~~',
      '# still a comment',
      '```',
      'after',
    ].join('\n');
    const chunks = chunkMarkdown(md, { id: 'shell.md' });
    expect(chunks.map((c) => c.title)).toEqual(['Shell']);
    expect(chunks[0].text).toContain('# still a comment');
  });

  it('strips CRLF front-matter and does not keep a carriage return in titles', () => {
    const md = '---\r\ntitle: x\r\n---\r\n# Title\r\nbody\r\n';
    const chunks = chunkMarkdown(md, { id: 'crlf.md' });
    expect(chunks.map((c) => c.title)).toEqual(['Title']);
    expect(chunks[0].text).not.toContain('title: x');
    expect(chunks[0].text).not.toContain('\r');
  });

  it('gives non-Latin headings distinct positional anchors', () => {
    const md = '# デプロイ\nfirst\n\n# 設定\nsecond\n\n# 🚀\nthird\n\n# Real Heading\nfourth';
    const ids = chunkMarkdown(md, { id: 'ja.md' }).map((c) => c.id);
    expect(ids).toEqual(['ja.md#section-0', 'ja.md#section-1', 'ja.md#section-2', 'ja.md#real-heading']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('suffixes a heading repeated within one file so chunk ids stay unique', () => {
    // docs/authentication.md repeats "Signing in" / "How it works" under
    // different parents; both chunks got the same id, which the Ask sources
    // list uses as its React key and the model uses as its citation.
    const md = '# Passwords\n## Signing in\nwith a password\n# Passkeys\n## Signing in\nwith a passkey\n## Signing in 1\nliteral';
    const ids = chunkMarkdown(md, { id: 'auth.md' }).map((c) => c.id);
    expect(ids).toEqual(['auth.md#signing-in', 'auth.md#signing-in-1', 'auth.md#signing-in-1-1']);
  });
});

describe('buildGroundingIndex', () => {
  const docs = [
    { id: 'a', text: 'Alertmanager configuration for in-cluster incident routing and receivers.' },
    { id: 'b', text: 'Billing and Stripe subscription plans, add-ons, and marketplace metering.' },
    { id: 'c', text: 'Pipeline creation from a prompt using AI generation.' },
  ];

  it('ranks the most relevant chunk first', () => {
    const index = buildGroundingIndex(docs);
    const hits = index.search('how do I configure alertmanager receivers');
    expect(hits[0].doc.id).toBe('a');
    expect(hits[0].score).toBeGreaterThan(0);
  });

  it('respects the top-k limit', () => {
    const index = buildGroundingIndex(docs);
    expect(index.search('billing pipeline alertmanager', 2)).toHaveLength(2);
  });

  it('returns no hits for a query with only stopwords / unknown terms', () => {
    const index = buildGroundingIndex(docs);
    expect(index.search('how do I')).toEqual([]);
    expect(index.search('kubernetes helm istio')).toEqual([]);
  });

  it('reports its size and handles an empty corpus', () => {
    expect(buildGroundingIndex([]).size).toBe(0);
    expect(buildGroundingIndex([]).search('anything')).toEqual([]);
    expect(buildGroundingIndex(docs).size).toBe(3);
  });
});

describe('buildDocsIndexFromFiles', () => {
  it('chunks multiple markdown files into one searchable index', () => {
    const index = buildDocsIndexFromFiles([
      { id: 'deployment.md', content: '# Alertmanager\nRoute incidents to the in-cluster Alertmanager.', url: '/docs/deployment' },
      { id: 'billing.md', content: '# Stripe\nConfigure subscription plans and add-ons.' },
    ]);
    expect(index.size).toBe(2);
    const hits = index.search('alertmanager incidents');
    expect(hits[0].doc.id).toBe('deployment.md#alertmanager');
    expect(hits[0].doc.url).toBe('/docs/deployment');
  });
});

describe('chunkMarkdown — long sections and breadcrumbs', () => {
  const para = (word: string, n = 60) => Array.from({ length: n }, () => word).join(' ');

  it('splits a section over ~1500 chars on PARAGRAPH boundaries, repeating the heading in every part', () => {
    const md = ['# Guide', '## Setting up SSO', para('alpha'), '', para('bravo'), '', para('charlie'), '', para('delta')].join('\n');
    const chunks = chunkMarkdown(md, { id: 'auth.md' }).filter((c) => c.anchor === 'setting-up-sso');
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.text.startsWith('Guide > Setting up SSO\n')).toBe(true);
      expect(c.text.length).toBeLessThanOrEqual(1500 + 'Guide > Setting up SSO\n'.length);
      // A paragraph is never cut in half.
      for (const w of ['alpha', 'bravo', 'charlie', 'delta']) {
        if (c.text.includes(w)) expect(c.text).toContain(para(w));
      }
    }
    // Every part keeps a unique id, but they all point at the SAME page anchor.
    expect(new Set(chunks.map((c) => c.id)).size).toBe(chunks.length);
    expect(chunks[0].id).toBe('auth.md#setting-up-sso');
  });

  it('splits a long TABLE between rows, repeating its header row', () => {
    const rows = Array.from({ length: 60 }, (_, i) => `| VAR_${i} | ${para('value', 4)} |`);
    const md = ['## Variables', '| Name | Meaning |', '| --- | --- |', ...rows].join('\n');
    const chunks = chunkMarkdown(md, { id: 'env.md' });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.text).toContain('| Name | Meaning |\n| --- | --- |');
      expect(c.text.split('\n').every((l) => !l.startsWith('|') || l.endsWith('|'))).toBe(true);
    }
    const all = chunks.map((c) => c.text).join('\n');
    for (let i = 0; i < 60; i++) expect(all).toContain(`| VAR_${i} |`);
  });

  it('prefixes each chunk with a "DocTitle > parent > heading" breadcrumb and records its doc and anchor', () => {
    const md = '# Authentication\nintro\n## SSO\nsso body\n### Setting up\nsteps';
    const chunks = chunkMarkdown(md, { id: 'authentication.md', url: 'docs/authentication' });
    const deep = chunks.find((c) => c.title === 'Setting up')!;
    expect(deep.text.split('\n')[0]).toBe('Authentication > SSO > Setting up');
    expect(deep.breadcrumb).toBe('Authentication > SSO > Setting up');
    expect(deep.doc).toBe('authentication.md');
    expect(deep.anchor).toBe('setting-up');
    // A heading BEFORE any H1 falls back to the file id as the doc title.
    expect(chunkMarkdown('## Orphan\nbody', { id: 'x.md' })[0].breadcrumb).toBe('x.md > Orphan');
  });
});

describe('buildGroundingIndex — retrieval quality', () => {
  it('weights the breadcrumb x2, so a section ABOUT a term outranks one that mentions it', () => {
    const index = buildDocsIndexFromFiles([
      { id: 'a.md', content: '# Platform\n## Webhooks\nConfigure delivery retries and signing secrets here.' },
      { id: 'b.md', content: '# Platform\n## Billing\nInvoices are sent; webhooks can notify you of invoices.' },
    ]);
    expect(index.search('webhooks')[0].doc.id).toBe('a.md#webhooks');
  });

  it('dedupes query terms, so repeating a word does not inflate its weight', () => {
    const docs = [
      { id: 'a', text: 'alertmanager receivers' },
      { id: 'b', text: 'stripe billing plans' },
    ];
    const index = buildGroundingIndex(docs);
    const once = index.search('alertmanager stripe');
    const repeated = index.search('alertmanager alertmanager alertmanager stripe');
    expect(repeated.map((h) => [h.doc.id, h.score])).toEqual(once.map((h) => [h.doc.id, h.score]));
  });

  it('drops hits scoring below 0.35x the top hit', () => {
    const docs = [
      { id: 'strong', text: 'alertmanager receivers routing alertmanager receivers routing' },
      { id: 'weak', text: 'a long unrelated paragraph about billing plans invoices metering and one passing word routing among many many other words here' },
    ];
    const hits = buildGroundingIndex(docs).search('alertmanager receivers routing');
    expect(hits.map((h) => h.doc.id)).toEqual(['strong']);
  });
});
