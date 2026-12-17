// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The docs that describe Ask, held to the code they describe: the page list,
 * the read tools and the unavailable kinds are each written out by hand in
 * docs/ai-generation.md, docs/api-reference.md and docs/environment-variables.md
 * (the metric's `kind` label), so adding a page, a tool or
 * a kind without the docs fails here instead of leaving them silently stale.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import { ASK_PAGE_CONTEXTS, ASK_PAGES, ASK_TOOLS } from '@pipeline-builder/api-core';

import { isUnavailableKind, type UnavailableKind } from '../src/services/tool-helpers.js';

const DOCS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'docs');
const read = (file: string): string => readFileSync(join(DOCS, file), 'utf8');

/** The text of one `###` section of a doc, up to the next heading of the same or a higher level. */
function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n### ${heading}\n`);
  if (start < 0) throw new Error(`no "### ${heading}" section`);
  const rest = markdown.slice(start + heading.length + 6);
  const end = rest.search(/\n#{2,3} /);
  return end < 0 ? rest : rest.slice(0, end);
}

/** The one paragraph that starts with `lead`. */
function paragraph(text: string, lead: string): string {
  const p = text.split('\n\n').find((x) => x.startsWith(lead));
  if (!p) throw new Error(`no paragraph starting "${lead}"`);
  return p;
}

/** Every kind, keyed: a kind added to `UnavailableKind` fails to compile until it is listed here. */
const KINDS: Record<UnavailableKind, true> = {
  forbidden: true,
  signed_out: true,
  plan: true,
  disabled: true,
  not_found: true,
  rate_limited: true,
  unreachable: true,
  error: true,
};

describe('docs/ai-generation.md "What Ask can read and explain"', () => {
  const askSection = section(read('ai-generation.md'), 'What Ask can read and explain');

  it('names every read tool Ask has', () => {
    const reads = (Object.keys(ASK_TOOLS) as Array<keyof typeof ASK_TOOLS>).filter((t) => ASK_TOOLS[t].role === 'read');
    expect(reads.filter((t) => !askSection.includes(`\`${t}\``))).toEqual([]);
  });

  it('names no tool Ask does not have', () => {
    const named = [...askSection.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]!);
    const tools = new Set<string>(Object.keys(ASK_TOOLS));
    // Tool-shaped: it starts as some tool's name does (`list_`, `explain_`, …), so a
    // renamed or removed tool still named here fails, and a feature key does not.
    const verbs = new Set([...tools].map((t) => t.split('_')[0]!));
    expect(named.filter((n) => verbs.has(n.split('_')[0]!) && !tools.has(n))).toEqual([]);
  });

  it('"Ask knows where you are" names every page Ask is told about', () => {
    const where = paragraph(askSection, '**Ask knows where you are.**');
    expect(ASK_PAGE_CONTEXTS.filter((p) => !where.includes(ASK_PAGES[p].noun))).toEqual([]);
  });
});

describe('docs/api-reference.md POST /ask-agent/agent/stream', () => {
  const row = read('api-reference.md').split('\n').find((l) => l.startsWith('| `POST` | `/ask-agent/agent/stream` |'));

  it('lists exactly the pages the body accepts', () => {
    const pages = /page: ((?:'[a-z-]+'(?: \\\| )?)+)/.exec(row ?? '')?.[1];
    expect(pages).toBeDefined();
    expect([...pages!.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).sort()).toEqual([...ASK_PAGE_CONTEXTS].sort());
  });

  it('lists exactly the kinds a tool answers unavailable with', () => {
    const kinds = /kind: ((?:'[a-z_]+'(?: \\\| )?)+)/.exec(row ?? '')?.[1];
    expect(kinds).toBeDefined();
    const documented = [...kinds!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect(documented.filter((k) => !isUnavailableKind(k))).toEqual([]);
    expect(documented.sort()).toEqual(Object.keys(KINDS).sort());
  });
});

describe('docs/environment-variables.md ask_tool_calls_total', () => {
  it('lists exactly the kinds the metric\'s kind label takes', () => {
    const line = read('environment-variables.md').split('\n').find((l) => l.includes('`ask_tool_calls_total{tool,outcome,kind}`'));
    const kinds = /`kind` is `none` unless the outcome is `unavailable`, else one of ((?:`[a-z_]+`(?:, )?)+)/.exec(line ?? '')?.[1];
    expect(kinds).toBeDefined();
    expect([...kinds!.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!).sort()).toEqual(Object.keys(KINDS).sort());
  });
});
