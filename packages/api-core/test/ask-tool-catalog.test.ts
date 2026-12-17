// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ask catalogs ask-agent and the panel both read (`./ai-catalog`): the tool
 * registry and the page contexts. ask-agent's conformance suite holds ASK_TOOLS
 * equal to the tools it builds; this holds the catalog to its own rules.
 */

import { describe, it, expect } from '@jest/globals';

import { ASK_PAGE_CONTEXTS, ASK_PAGES, ASK_TOOLS, askTool, askToolActivity, isAskToolName } from '../src/types/ai-catalog.js';

describe('ASK_TOOLS', () => {
  it('a tool proposes exactly when its name says propose_ (the panel reads an unknown name by that prefix)', () => {
    for (const [name, spec] of Object.entries(ASK_TOOLS)) {
      expect([name, spec.role]).toEqual([name, name.startsWith('propose_') ? 'propose' : 'read']);
    }
  });

  it('only a read cites docs', () => {
    const citing = Object.entries(ASK_TOOLS).filter(([, s]) => 'emitsSources' in s && s.emitsSources).map(([n]) => n).sort();
    expect(citing).toEqual(['answer_how_to', 'explain_capability', 'explain_error']);
  });

  it('drafts a report and lists reports, each with its own line', () => {
    expect(askTool('propose_report')).toEqual({ role: 'propose', activity: 'Drafting a report for you to review…' });
    expect(askTool('list_reports')).toEqual({ role: 'read', activity: 'Looking at your reports…' });
  });

  it('explains a report run as a read, with its own line', () => {
    expect(askTool('explain_report_run')).toEqual({ role: 'read', activity: 'Reading the report run…' });
  });

  it('knows its own names only — never the prototype', () => {
    expect(isAskToolName('list_plugins')).toBe(true);
    expect(isAskToolName('constructor')).toBe(false);
    expect(askTool('toString')).toBeUndefined();
    expect(askTool('propose_pipeline')).toEqual({ role: 'propose', activity: 'Drafting a pipeline…' });
  });

  it('activity: the tool\'s own line, else its role\'s, else (an unknown name) its prefix\'s', () => {
    expect(askToolActivity('answer_how_to')).toBe('Searching the docs…');
    expect(askToolActivity('list_pipelines')).toBe('Looking into it…');
    expect(askToolActivity('propose_org_settings')).toBe('Drafting a change for you to review…');
    expect(askToolActivity('propose_something_new')).toBe('Drafting a change for you to review…');
    expect(askToolActivity('something_new')).toBe('Looking into it…');
    expect(askToolActivity('constructor')).toBe('Looking into it…');
  });
});

describe('ASK_PAGES', () => {
  it('ASK_PAGE_CONTEXTS is its keys, in order', () => {
    expect(ASK_PAGE_CONTEXTS).toEqual(Object.keys(ASK_PAGES));
    expect(ASK_PAGES['pipeline-run'].noun).toBe('pipeline run');
  });

  /** Tools that fit a question on any page, so no page lists them as its own. */
  const ANY_PAGE = ['answer_how_to', 'explain_capability', 'explain_error'];
  const pageTools = (page: keyof typeof ASK_PAGES): readonly string[] => ASK_PAGES[page].tools;

  it('every page lists at least one tool, each one a catalog tool, none twice', () => {
    const wrong = ASK_PAGE_CONTEXTS.flatMap((page) => {
      const tools = pageTools(page);
      return [
        ...(tools.length ? [] : [`${page} lists no tool`]),
        ...tools.filter((t) => !isAskToolName(t)).map((t) => `${page}: ${t} is not in ASK_TOOLS`),
        ...tools.filter((t, i) => tools.indexOf(t) !== i).map((t) => `${page}: ${t} twice`),
        ...tools.filter((t) => ANY_PAGE.includes(t)).map((t) => `${page}: ${t} fits every page`),
      ];
    });
    expect(wrong).toEqual([]);
  });

  it('every catalog tool is most relevant on some page, or fits every page', () => {
    const listed = new Set(ASK_PAGE_CONTEXTS.flatMap(pageTools));
    expect(Object.keys(ASK_TOOLS).filter((t) => !listed.has(t) && !ANY_PAGE.includes(t))).toEqual([]);
  });
});
