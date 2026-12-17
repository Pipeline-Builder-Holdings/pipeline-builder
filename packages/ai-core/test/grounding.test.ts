// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';

import {
  tokenize, chunkMarkdown, buildGroundingIndex, buildDocsIndexFromFiles, expandQuery,
  CHUNK_TARGET_CHARS, SYNONYM_WEIGHT,
} from '../src/grounding.js';

describe('tokenize', () => {
  it('lowercases, splits on non-alphanumerics, drops stopwords and 1-char tokens', () => {
    expect(tokenize('How do I configure Alertmanager?')).toEqual(['configure', 'alertmanager']);
  });

  it('splits identifiers on underscores/symbols and keeps the parts', () => {
    const t = tokenize('Set AI_BEDROCK_PROFILES to http://x');
    expect(t).toEqual(expect.arrayContaining(['set', 'ai', 'bedrock', 'profile', 'http']));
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

  it('splits a section over CHUNK_TARGET_CHARS on PARAGRAPH boundaries, repeating the heading in every part', () => {
    const md = ['# Guide', '## Setting up SSO', para('alpha'), '', para('bravo'), '', para('charlie'), '', para('delta')].join('\n');
    const chunks = chunkMarkdown(md, { id: 'auth.md' }).filter((c) => c.anchor === 'setting-up-sso');
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.text.startsWith('Guide > Setting up SSO\n')).toBe(true);
      expect(c.text.length).toBeLessThanOrEqual(CHUNK_TARGET_CHARS + 'Guide > Setting up SSO\n'.length);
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

describe('tokenize — identifiers and plurals', () => {
  it('keeps a snake_case identifier whole beside its parts, so an error code or env var matches exactly', () => {
    const t = tokenize('Answered 404 `NOT_FOUND`; set ASK_TOP_K');
    expect(t).toEqual(expect.arrayContaining(['not_found', 'not', 'found', 'ask_top_k', 'ask', 'top']));
  });

  it('folds a plain plural onto its singular, the same way for the corpus and the query', () => {
    expect(tokenize('exemptions policies keys')).toEqual(['exemption', 'policy', 'key']);
    // Words whose trailing s is not a plural stay as written.
    expect(tokenize('status access aws')).toEqual(['status', 'access', 'aws']);
  });

  it('folds an -es plural after ss, sh, x or ch onto the word it pluralizes', () => {
    expect(tokenize('processes addresses hashes indexes')).toEqual(tokenize('process address hash index'));
    expect(tokenize('matches patches searches branches')).toEqual(tokenize('match patch search branch'));
    // A word ending -che lands where its plural does: cache, caches and cach agree.
    expect(tokenize('caches')).toEqual(tokenize('cache'));
  });

  it('folds -tuses and -iases onto status and alias, which keep their own trailing s', () => {
    expect(tokenize('statuses aliases matches')).toEqual(tokenize('status alias match'));
    expect(tokenize('alias bias status')).toEqual(['alias', 'bias', 'status']);
  });

  it('drops a plural whose singular is a stopword ("needs", "uses" are filler like "need", "use")', () => {
    expect(tokenize('it needs uses wants gets')).toEqual([]);
    expect(tokenize('what a build needs')).toEqual(tokenize('what a build need'));
    // A caller's extra stopwords are dropped in their plural too.
    expect(tokenize('SSO features', new Set(['feature']))).toEqual(['sso']);
  });
});

describe('buildGroundingIndex — exact identifiers', () => {
  it('ranks the chunk naming an error code above chunks that only share its words', () => {
    const docs = [
      { id: 'noise-1', text: 'The page was not found because the route is not found in the table. Not found, again not found.' },
      { id: 'noise-2', text: 'Search results not found are shown as empty.' },
      { id: 'codes', text: '| `NOT_FOUND` | 404 | The resource does not exist |' },
    ];
    expect(buildGroundingIndex(docs).search('NOT_FOUND')[0].doc.id).toBe('codes');
  });
});

describe('buildGroundingIndex — synonym expansion', () => {
  const index = buildGroundingIndex([
    { id: 'exemptions', text: 'Compliance exemptions: request an exemption from a blocking rule; an approver decides.' },
    { id: 'installs', text: 'Plugin subscriptions: an org subscribes to a catalog listing and pins a version.' },
    { id: 'history', text: 'Execution history: every pipeline execution with its stages and duration.' },
    { id: 'perms', text: 'Permissions: a role grants a permission; a control you lack the permission for stays visible but inert.' },
    { id: 'other', text: 'Billing invoices and payment methods.' },
  ]);

  it.each([
    ['how do I get a waiver', 'exemptions'],
    ['how do I install it', 'installs'],
    ['see my last runs', 'history'],
    ['why is the button greyed out', 'perms'],
    ['the deploy button is disabled', 'perms'],
  ])('%s → %s', (query, id) => {
    expect(index.search(query)[0]?.doc.id).toBe(id);
  });

  it('expands each curated pair both ways, and a one-way hint only one way, at SYNONYM_WEIGHT', () => {
    for (const [a, b] of [['waiver', 'exemption'], ['install', 'subscription'], ['run', 'execution'], ['plan', 'tier']]) {
      expect(expandQuery(a).get(b)).toBe(SYNONYM_WEIGHT);
      expect(expandQuery(b).get(a)).toBe(SYNONYM_WEIGHT);
    }
    expect(expandQuery('greyed').get('permission')).toBe(SYNONYM_WEIGHT);
    expect(expandQuery('permission').has('greyed')).toBe(false);
    // A synonym the user also typed keeps its full weight.
    expect(expandQuery('waiver exemption').get('exemption')).toBe(1);
  });

  it('weights a synonym below the word the user typed', () => {
    const both = buildGroundingIndex([
      { id: 'waiver', text: 'Waiver policy for the rule.' },
      { id: 'exemption', text: 'Exemption policy for the rule.' },
    ]);
    expect(both.search('waiver').map((h) => h.doc.id)).toEqual(['waiver', 'exemption']);
    expect(both.search('exemption').map((h) => h.doc.id)).toEqual(['exemption', 'waiver']);
  });

  it('a synonym alone never outranks a chunk matching the typed words', () => {
    const idx = buildGroundingIndex([
      { id: 'typed', text: 'Run the pipeline manually from the dashboard.' },
      { id: 'syn', text: 'Execution execution execution records.' },
    ]);
    expect(idx.search('run pipeline')[0].doc.id).toBe('typed');
  });
});

describe('buildGroundingIndex — excluded docs', () => {
  it('never returns a chunk of an excluded doc, and floors and cuts the rest as if it were absent', () => {
    const index = buildDocsIndexFromFiles([
      { id: 'operator.md', content: '# Invoices\nStripe invoices for operators: invoices, invoices, invoices.' },
      { id: 'tenant.md', content: '# Billing\nDownload your invoices from the Billing tab.' },
    ]);
    expect(index.search('invoices', 5).map((h) => h.doc.doc)).toEqual(['operator.md', 'tenant.md']);
    // Without the exclusion the tenant chunk sat below the operator's; it is the top hit (not floored away) once that is gone.
    expect(index.search('invoices', 5, { excludeDocs: new Set(['operator.md']) }).map((h) => h.doc.doc)).toEqual(['tenant.md']);
  });
});
