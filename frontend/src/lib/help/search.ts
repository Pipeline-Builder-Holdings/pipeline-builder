// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Search over the help corpus.
 *
 * A flat "does this topic match" filter is too coarse to be useful: several
 * topics are thousands of lines (deployment, env-variables, api-reference), so
 * it would leave the reader to find the hit inside a collapsed accordion. Matching at SECTION level and
 * returning a snippet is what makes the result actionable.
 *
 * Pure and dependency-free so it can be unit-tested without rendering.
 */

import type { HelpTopic, HelpSection, ContentBlock } from './types';

/** Where a match was found, best-first. Drives both ranking and the UI label. */
export type MatchField = 'title' | 'description' | 'section' | 'body';

interface SectionMatch {
  section: HelpSection;
  /** A short excerpt of the section text centred on the first hit. */
  snippet: string;
  where: Extract<MatchField, 'section' | 'body'>;
}

export interface HelpSearchResult {
  topic: HelpTopic;
  /** Higher sorts first. */
  score: number;
  /** Strongest field that matched, for the "matched in …" hint. */
  where: MatchField;
  /** Sections that matched, best-first. Empty when only topic metadata matched. */
  sections: SectionMatch[];
  /** Total number of matching sections (sections[] is capped for display). */
  sectionCount: number;
}

/** Max sections surfaced per topic — enough to orient, not a wall of text. */
const MAX_SECTIONS_PER_TOPIC = 4;
/** Characters of context either side of a hit. */
const SNIPPET_PAD = 70;

/** Flatten a content block to plain searchable text. */
export function blockText(block: ContentBlock): string {
  switch (block.type) {
    case 'text':
    case 'code':
    case 'note':
    case 'warning':
      return block.content;
    case 'list':
      return block.items.join(' ');
    case 'table':
      return [block.headers.join(' '), ...block.rows.map((r) => r.join(' '))].join(' ');
  }
}

/** All text in a section, including its title. */
export function sectionText(section: HelpSection): string {
  return [section.title, ...section.blocks.map(blockText)].join(' ');
}

/**
 * Fold a string to the form matching compares on: lowercase, with every run of
 * non-alphanumerics becoming a single space, padded with a space each side so
 * `includes(' ' + term)` is a word-START test.
 *
 * The agent grounds with BM25 over tokens while this once searched for one
 * exact substring, so the two surfaces disagreed about the same corpus:
 * `sign-in` did not match "sign in", and `ci` matched every topic through
 * "specific". Folding punctuation, matching at word starts and folding word
 * endings brings the two closer without making results unpredictable.
 */
function normalizeText(s: string): string {
  return ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

/**
 * Words that carry no meaning in a help query. Without dropping them, a
 * question typed the way people ask it ("How do I generate a pipeline from a
 * Git URL?") required "how", "do" and "i" to appear too, and found nothing.
 */
const FILLER = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'from', 'with', 'into', 'about',
  'how', 'what', 'which', 'where', 'when', 'why', 'who', 'do', 'does', 'did', 'can', 'could', 'should', 'would',
  'is', 'are', 'was', 'be', 'it', 'its', 'this', 'that', 'there', 'i', 'me', 'my', 'we', 'our', 'you', 'your',
  'get', 'set', 'up', 'use', 'using', 'want', 'need',
]);

/** A term this long or shorter matches whole words only ("ci", "ses", "aws"). */
const WHOLE_WORD_MAX = 3;

/**
 * Fold common English endings so "variables", "configured" and "deploying"
 * meet "variable", "configuration" and "deploy". The stem is then matched as
 * a word PREFIX, so it only needs to be a prefix of the forms in the corpus.
 * A stem never drops below four letters, which keeps "string" and "region"
 * intact.
 */
function stem(term: string): string {
  let t = term;
  for (const suffix of ['ing', 'ion', 'es', 'ed', 's']) {
    if (t.endsWith(suffix) && !t.endsWith('ss') && t.length - suffix.length >= 4) {
      t = t.slice(0, -suffix.length);
      break;
    }
  }
  if (t.endsWith('e') && t.length > 4) t = t.slice(0, -1);
  return t;
}

/** A query term as matched: the needle to look for in normalized text. */
interface Term {
  /** ` stem` for prefix matching, or ` word ` for a short whole-word term. */
  needle: string;
  /** The bare stem, used to centre snippets. */
  text: string;
}

/** The query as distinct terms, filler removed. An empty query yields no terms. */
function queryTerms(query: string): Term[] {
  const words = normalizeText(query).trim().split(' ').filter(Boolean);
  const meaningful = words.filter((w) => !FILLER.has(w));
  // A query made only of filler ("how to") still searches for what was typed.
  const chosen = meaningful.length > 0 ? meaningful : words;
  const seen = new Set<string>();
  const terms: Term[] = [];
  for (const w of chosen) {
    const t = w.length <= WHOLE_WORD_MAX ? { needle: ` ${w} `, text: w } : { needle: ` ${stem(w)}`, text: stem(w) };
    if (seen.has(t.needle)) continue;
    seen.add(t.needle);
    terms.push(t);
  }
  return terms;
}

/** The terms that occur in normalized `text`. */
function matched(normalized: string, terms: readonly Term[]): Set<Term> {
  return new Set(terms.filter((t) => normalized.includes(t.needle)));
}

/**
 * Build an excerpt centred on the first occurrence of `q`, with ellipses where
 * text was trimmed. Whitespace is collapsed first so multi-line code blocks and
 * markdown tables don't produce a ragged snippet.
 */
export function snippetAround(text: string, q: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  // Prefer a hit at a word start, the way matching works; fall back to any.
  const lower = flat.toLowerCase();
  const wordStart = new RegExp(`(?:^|[^a-z0-9])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).exec(lower);
  const at = wordStart ? wordStart.index + (wordStart[0].length - q.length) : lower.indexOf(q);
  if (at < 0) return flat.slice(0, SNIPPET_PAD * 2).trim();
  const start = Math.max(0, at - SNIPPET_PAD);
  const end = Math.min(flat.length, at + q.length + SNIPPET_PAD);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}

/** A topic folded once for matching. */
interface IndexedTopic {
  title: string;
  description: string;
  sections: { section: HelpSection; heading: string; body: string; rawBody: string }[];
}

/**
 * The corpus is megabytes of text and searched on every keystroke, so each
 * topic is normalized once and the result kept for as long as the topic
 * object lives.
 */
const INDEX = new WeakMap<HelpTopic, IndexedTopic>();

function indexed(topic: HelpTopic): IndexedTopic {
  let entry = INDEX.get(topic);
  if (!entry) {
    entry = {
      title: normalizeText(topic.title),
      description: normalizeText(topic.description),
      sections: topic.sections.map((section) => {
        const rawBody = section.blocks.map(blockText).join(' ');
        return { section, heading: normalizeText(section.title), body: normalizeText(rawBody), rawBody };
      }),
    };
    INDEX.set(topic, entry);
  }
  return entry;
}

/** Field weights: a term in the title says more than the same term in a body. */
const WEIGHT = { title: 1000, description: 500, section: 250, body: 100 } as const;
/**
 * Score per distinct term a topic holds. Larger than every field weight and
 * the section bonus together, so holding one more term always ranks higher.
 */
const ALL_TERMS_STEP = 10_000;

/**
 * Rank one topic against the query's terms. Returns null when no term matches.
 *
 * The topic's primary key is how many distinct terms it holds anywhere, so in
 * the fallback (no topic has every term) the closest topics come first. Within
 * that, each field scores by the SHARE of terms it covers, weighted
 * title > description > heading > body, so a title holding the whole query
 * beats a title holding half of it.
 */
function scoreTopic(topic: HelpTopic, terms: readonly Term[]): HelpSearchResult | null {
  const idx = indexed(topic);
  const n = terms.length;
  const inTitle = matched(idx.title, terms);
  const inDescription = matched(idx.description, terms);
  const inTopic = new Set([...inTitle, ...inDescription]);

  const sections: (SectionMatch & { coverage: number })[] = [];
  let bestHeading = 0;
  let bestBody = 0;
  for (const s of idx.sections) {
    const inHeading = matched(s.heading, terms);
    const inBody = matched(s.body, terms);
    if (inHeading.size === 0 && inBody.size === 0) continue;
    for (const t of inHeading) inTopic.add(t);
    for (const t of inBody) inTopic.add(t);
    bestHeading = Math.max(bestHeading, inHeading.size);
    bestBody = Math.max(bestBody, inBody.size);
    const firstHit = terms.find((t) => inHeading.has(t) || inBody.has(t))!;
    sections.push({
      section: s.section,
      where: inHeading.size > 0 ? 'section' : 'body',
      snippet: snippetAround(inHeading.size > 0 ? sectionText(s.section) : s.rawBody, firstHit.text),
      // Heading terms count double, so a section named for the query leads.
      coverage: inHeading.size * 2 + inBody.size,
    });
  }
  if (inTopic.size === 0) return null;

  // Most-covering sections first; ties keep document order (sort is stable).
  sections.sort((a, b) => b.coverage - a.coverage || (a.where === b.where ? 0 : a.where === 'section' ? -1 : 1));

  const where: MatchField = inTitle.size > 0 ? 'title' : inDescription.size > 0 ? 'description' : sections[0]!.where;
  const score = inTopic.size * ALL_TERMS_STEP
    + (WEIGHT.title * inTitle.size
      + WEIGHT.description * inDescription.size
      + WEIGHT.section * bestHeading
      + WEIGHT.body * bestBody) / n
    + Math.min(sections.length, 50);
  return {
    topic,
    where,
    score,
    sections: sections.slice(0, MAX_SECTIONS_PER_TOPIC).map(({ coverage: _c, ...m }) => m),
    sectionCount: sections.length,
  };
}

/**
 * Search the corpus. An empty/whitespace query returns [] — the caller is
 * expected to show the browse view instead, not "every topic as a result".
 *
 * Topics holding EVERY term are returned when there are any. Only when none
 * does the search fall back to topics holding some of them, ranked by how
 * many — so a long natural-language question still lands somewhere useful.
 */
export function searchHelp(topics: readonly HelpTopic[], query: string): HelpSearchResult[] {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const scored = topics
    .map((t) => scoreTopic(t, terms))
    .filter((r): r is HelpSearchResult => r !== null)
    .sort((a, b) => b.score - a.score);
  const all = scored.filter((r) => r.score >= terms.length * ALL_TERMS_STEP);
  return all.length > 0 ? all : scored;
}

/** Human label for where a hit was found, used in the result row. */
export const MATCH_LABEL: Record<MatchField, string> = {
  title: 'in title',
  description: 'in summary',
  section: 'in section heading',
  body: 'in content',
};
