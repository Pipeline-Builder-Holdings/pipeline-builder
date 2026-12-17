// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

// Grounding / retrieval for the "Ask" agent's how-to answers.
//
// A dependency-free BM25 index over documentation chunks. The service layer loads
// `docs/*.md`, splits each file into heading-scoped chunks via `chunkMarkdown`, and
// builds an index with `buildGroundingIndex`; `answer-how-to` retrieves the top
// chunks to ground the model. Kept pure (no fs / no network) so it is unit-testable
// and reusable across the service and tests.

/** A retrievable documentation chunk. */
export interface GroundingDoc {
  /** Stable identifier, e.g. `deployment.md#in-cluster-alertmanager`. */
  id: string;
  /** The chunk text (heading + body) that gets searched and shown to the model. */
  text: string;
  /** Human-readable section title, for source attribution. */
  title?: string;
  /** Deep-link base the answer can cite: the PAGE's docs URL, without an anchor. */
  url?: string;
  /** The file the chunk came from, relative to `docs/` (e.g. `plugins/README.md`). */
  doc?: string;
  /** The section's page anchor (GitHub-style). Absent for an intro chunk, which links to the page itself. */
  anchor?: string;
  /**
   * `DocTitle > parent > heading` — where the chunk sits. The first line of
   * `text`, and indexed a second time so a section ABOUT a term outranks one that
   * merely mentions it.
   */
  breadcrumb?: string;
}

/** A scored retrieval result. */
export interface GroundingHit {
  doc: GroundingDoc;
  score: number;
}

/** Narrows one search. */
export interface GroundingSearchOptions {
  /**
   * Doc files (`GroundingDoc.doc`, e.g. `environment-variables.md`) whose chunks
   * are never returned: they are skipped before scoring, so the score floor and
   * the top-k are taken over what is left.
   */
  excludeDocs?: ReadonlySet<string>;
}

/** A built, queryable index. */
export interface GroundingIndex {
  search(query: string, k?: number, options?: GroundingSearchOptions): GroundingHit[];
  readonly size: number;
}

// A small English stopword set — dropping these sharpens BM25 on short how-to
// queries ("how do I ...") without needing a full NLP dependency.
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'of', 'to', 'in', 'on',
  'for', 'with', 'as', 'by', 'at', 'from', 'is', 'are', 'be', 'do', 'does', 'did',
  'how', 'what', 'when', 'where', 'which', 'who', 'why', 'can', 'i', 'you', 'my', 'me',
  'it', 'this', 'that', 'these', 'those', 'we', 'our', 'us', 'so', 'up', 'out',
  // Question filler: how people phrase a how-to, not what it is about.
  'use', 'using', 'want', 'need', 'get', 'any', 'some', 'there', 'have', 'has', 'should', 'would', 'could', 'will',
]);

/**
 * Fold a plain English plural onto its singular (`exemptions` → `exemption`,
 * `policies` → `policy`, `processes` → `process`, `indexes` → `index`,
 * `branches` → `branch`, `statuses` → `status`, `aliases` → `alias`). Applied
 * to the corpus AND the query, so an odd stem (`series` → `sery`, `cache` →
 * `cach`) is harmless: both sides land on the same token. That is why a
 * trailing `-che` folds to `-ch` too: `cache` and `caches` agree with each
 * other as `match` and `matches` do. Words whose trailing `s` is not a plural
 * (`status`, `alias`, `access`, `analysis`, `aws`) are left alone.
 */
function singular(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && /(ss|sh|ch|x|tus|ias)es$/.test(token)) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('che')) return token.slice(0, -1);
  if (token.length > 3 && token.endsWith('s') && !/(ss|us|is|ias)$/.test(token)) return token.slice(0, -1);
  return token;
}

/**
 * Lowercase, split on non-alphanumerics, drop 1-char tokens, fold plurals, then
 * drop stopwords (after the fold, so "needs" is filler as "need" is). A `snake_case` identifier (`NOT_FOUND`, `ASK_TOP_K`) is ALSO kept
 * whole beside its parts: its parts are common words, so without the whole
 * token a chunk naming the code ranked no higher than one saying "not found".
 *
 * `extraStopwords` drops more words on top of the built-in set (a caller
 * matching short topics has its own filler, e.g. "feature"); the folding is the
 * same, so a word tokenizes identically for the caller and the docs index.
 */
export function tokenize(text: string, extraStopwords?: ReadonlySet<string>): string[] {
  const lower = text.toLowerCase();
  const tokens = (lower.match(/[a-z0-9]+/g) ?? [])
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(singular)
    .filter((t) => !STOPWORDS.has(t) && !extraStopwords?.has(t));
  for (const ident of lower.match(/[a-z0-9]+(?:_[a-z0-9]+)+/g) ?? []) tokens.push(ident);
  return tokens;
}

/**
 * Curated query expansion, kept to vocabulary this product's docs actually
 * split: the retrieval eval (`api/ask-agent/test/ask-retrieval-eval.test.ts`,
 * real questions over the real docs) is what an entry is added against.
 * Written as plain words; {@link tokenize} normalizes both sides at build time.
 *
 * `SYNONYM_PAIRS` mean the same thing both ways; `SYNONYM_HINTS` only widen
 * the word people type toward the docs' word (a "greyed" control is a
 * permission; a permission is not "greyed").
 */
const SYNONYM_PAIRS: ReadonlyArray<readonly [string, string]> = [
  // Compliance: people ask for a waiver; the docs say exemption.
  ['waiver', 'exemption'],
  // Plugins: people install; the ecosystem docs subscribe.
  ['install', 'subscription'],
  // Pipelines: a run is an execution in the reporting docs.
  ['run', 'execution'],
  // Plans: a plan is a tier.
  ['plan', 'tier'],
];

const SYNONYM_HINTS: Readonly<Record<string, readonly string[]>> = {
  install: ['subscribe'],
  publish: ['publishing', 'publisher', 'listing'],
  // A control greyed out or disabled is almost always a missing permission.
  greyed: ['permission', 'role'],
  grayed: ['permission', 'role'],
  disabled: ['permission'],
  // "How many can I…" is a limit.
  many: ['limit', 'quota'],
};

/** How much an expanded synonym weighs against a word the user typed. */
export const SYNONYM_WEIGHT = 0.5;

/** A curated word's one normalized token; a word that is not exactly one token fails the module load. */
function curatedToken(word: string): string {
  const tokens = tokenize(word);
  if (tokens.length !== 1) throw new Error(`grounding synonym "${word}" must be one search token, got [${tokens.join(', ')}]`);
  return tokens[0];
}

/** Typed term → its synonyms, normalized: each pair both ways, then the hints. */
const SYNONYMS: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, Set<string>>();
  const add = (from: string, to: string) => {
    const [f, t] = [curatedToken(from), curatedToken(to)];
    if (f !== t) map.set(f, (map.get(f) ?? new Set<string>()).add(t));
  };
  for (const [a, b] of SYNONYM_PAIRS) { add(a, b); add(b, a); }
  for (const [word, alts] of Object.entries(SYNONYM_HINTS)) for (const alt of alts) add(word, alt);
  return new Map([...map].map(([k, v]) => [k, [...v]]));
})();

/**
 * A query's weighted terms: every distinct typed term at weight 1, then each
 * curated synonym of one (not itself typed) at {@link SYNONYM_WEIGHT}.
 */
export function expandQuery(query: string): Map<string, number> {
  const terms = new Map<string, number>();
  for (const t of tokenize(query)) terms.set(t, 1);
  for (const t of [...terms.keys()]) {
    for (const alt of SYNONYMS.get(t) ?? []) if (!terms.has(alt)) terms.set(alt, SYNONYM_WEIGHT);
  }
  return terms;
}

/** Slugify a heading for use in a chunk id / anchor. */
function slugify(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Target size of one chunk's BODY, in characters. A section longer than this is
 * split (see {@link splitSection}) so one huge reference table cannot take a
 * whole retrieval slot — or a small context window — on its own.
 */
export const CHUNK_TARGET_CHARS = 1500;

/** A table row: a line that starts (after indentation) with `|`. */
const isTableRow = (line: string): boolean => /^\s*\|/.test(line);
/** A table's delimiter row: `| --- | :-: |`. */
const isTableDelimiter = (line: string): boolean => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);

/**
 * Split one section body into units that may be cut BETWEEN: paragraphs
 * (blank-line separated, a fenced block kept whole) and, inside a table, single
 * rows. A table row unit carries its table's header (`head`) so a part that
 * starts mid-table can repeat it.
 */
function sectionUnits(lines: string[]): Array<{ text: string; head?: string }> {
  const units: Array<{ text: string; head?: string }> = [];
  let para: string[] = [];
  let fence: string | undefined;
  let head: string | undefined;
  const flushPara = () => {
    const text = para.join('\n').trim();
    para = [];
    if (text) units.push({ text });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (!fence || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence ? undefined : marker;
      para.push(line);
      continue;
    }
    if (fence) { para.push(line); continue; }
    if (isTableRow(line)) {
      // A header row + delimiter starts a table: it is the head every later row carries.
      if (head === undefined && i + 1 < lines.length && isTableDelimiter(lines[i + 1])) {
        flushPara();
        head = `${line}\n${lines[i + 1]}`;
        i++;
        continue;
      }
      if (head !== undefined) {
        units.push({ text: line, head });
        continue;
      }
    } else {
      head = undefined;
    }
    if (line.trim() === '') flushPara();
    else para.push(line);
  }
  flushPara();
  return units;
}

/**
 * Pack a section's units into parts of at most {@link CHUNK_TARGET_CHARS}
 * characters. A unit is never cut: one larger than the target (a long code
 * block) becomes a part of its own. A part that starts inside a table repeats
 * the table's header row.
 */
function splitSection(body: string): string[] {
  if (body.length <= CHUNK_TARGET_CHARS) return [body];
  const parts: string[] = [];
  let cur = '';
  let curHead: string | undefined;
  for (const unit of sectionUnits(body.split('\n'))) {
    const sep = unit.head !== undefined && unit.head === curHead ? '\n' : '\n\n';
    const lead = unit.head !== undefined && unit.head !== curHead ? `${unit.head}\n` : '';
    if (cur && cur.length + sep.length + lead.length + unit.text.length > CHUNK_TARGET_CHARS) {
      parts.push(cur);
      cur = '';
      curHead = undefined;
    }
    if (!cur) {
      cur = unit.head !== undefined ? `${unit.head}\n${unit.text}` : unit.text;
    } else {
      cur += unit.head !== undefined && unit.head === curHead ? `\n${unit.text}` : `\n\n${lead}${unit.text}`;
    }
    curHead = unit.head;
  }
  if (cur) parts.push(cur);
  return parts;
}

/**
 * Split a Markdown document into heading-scoped chunks. Content before the first
 * heading becomes an intro chunk; each subsequent chunk spans a heading and its body
 * up to the next heading of any level. Front-matter (`--- ... ---`) is stripped.
 *
 * Every chunk's text starts with its breadcrumb — `DocTitle > parent > heading`,
 * the document title being its first H1 (else the file id) — and a section longer
 * than {@link CHUNK_TARGET_CHARS} is split on paragraph or table-row boundaries,
 * each part repeating the breadcrumb. Parts share their section's `anchor` (the
 * page link) and get unique ids (`#anchor-part-2`, …).
 *
 * @param markdown - Raw Markdown source
 * @param meta - `id` prefix (e.g. the file's base name) and optional base `url`
 * @returns One or more GroundingDocs per section (empty sections skipped)
 */
export function chunkMarkdown(markdown: string, meta: { id: string; url?: string }): GroundingDoc[] {
  // Normalize CRLF, then strip YAML front-matter if present.
  const body = markdown.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
  const lines = body.split('\n');

  const chunks: GroundingDoc[] = [];
  const usedAnchors = new Set<string>();
  const usedIds = new Set<string>();
  let docTitle: string | undefined;
  // The open headings, outermost first, below the document's H1.
  const stack: Array<{ level: number; text: string }> = [];
  let heading = '';
  let buf: string[] = [];

  const flush = () => {
    const text = buf.join('\n').trim();
    buf = [];
    if (!text) return;
    // A heading with no ASCII alphanumerics (CJK, emoji) slugifies to '' —
    // fall back to a positional anchor so such chunks never share an id.
    const base = (heading && slugify(heading)) || `${heading ? 'section' : 'intro'}-${chunks.length}`;
    // A heading repeated in one file ("Signing in" under two parents) slugifies
    // to the same anchor; suffix repeats (`-1`, `-2`, GitHub-style) so every
    // chunk id is unique — the Ask sources list keys on it and the model cites it.
    let anchor = base;
    for (let n = 1; usedAnchors.has(anchor); n++) anchor = `${base}-${n}`;
    usedAnchors.add(anchor);
    const title = docTitle ?? meta.id;
    const trail = [title, ...stack.map((h) => h.text)];
    // The H1 itself is the document title: never repeated in its own breadcrumb.
    if (heading && trail[trail.length - 1] !== heading) trail.push(heading);
    const breadcrumb = trail.join(' > ');
    splitSection(text).forEach((part, i) => {
      let id = i === 0 ? `${meta.id}#${anchor}` : `${meta.id}#${anchor}-part-${i + 1}`;
      for (let n = 1; usedIds.has(id); n++) id = `${meta.id}#${anchor}-part-${i + 1}-${n}`;
      usedIds.add(id);
      chunks.push({
        id,
        text: `${breadcrumb}\n${part}`,
        title: heading || meta.id,
        url: meta.url,
        doc: meta.id,
        ...(heading ? { anchor } : {}),
        breadcrumb,
      });
    });
  };

  // Track fenced code blocks (``` or ~~~) so shell/YAML comment lines starting with
  // `#` inside a fence are NOT mistaken for Markdown headings (which would split a
  // runnable example across chunks and fabricate bogus section titles).
  // A fence closes only on its own marker character with at least the opening
  // length (CommonMark), so a `~~~` line inside a ``` block stays code.
  let fence: string | undefined;
  for (const line of lines) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (!fence || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence ? undefined : marker;
      buf.push(line);
      continue;
    }
    const m = fence ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (m) {
      flush();
      const level = m[1].length;
      heading = m[2].trim();
      if (level === 1 && docTitle === undefined) {
        docTitle = heading;
        stack.length = 0;
      } else {
        while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
        // The open headings, this one included (flush reads the trail from here).
        stack.push({ level, text: heading });
      }
    } else {
      buf.push(line);
    }
  }
  flush();
  return chunks;
}

/** A source documentation file to be chunked and indexed. */
export interface DocFile {
  /** Id prefix for the file's chunks, e.g. `deployment.md`. */
  id: string;
  /** Raw Markdown contents. */
  content: string;
  /** Optional base deep-link the chunks can cite. */
  url?: string;
}

/**
 * Convenience: chunk a set of Markdown files and build one combined index. The HTTP
 * service reads `docs/*.md` from disk and passes the contents here — the fs access
 * stays in the service so this module remains pure and testable.
 *
 * @param files - Markdown files to index
 * @returns A queryable index over every file's chunks
 */
export function buildDocsIndexFromFiles(files: DocFile[]): GroundingIndex {
  const chunks = files.flatMap((f) => chunkMarkdown(f.content, { id: f.id, url: f.url }));
  return buildGroundingIndex(chunks);
}

/**
 * A hit scoring below this share of the TOP hit is dropped: BM25 always ranks
 * something, and a chunk matching one common word of a long question is noise
 * that crowds the context window and the citation list.
 */
const RELATIVE_SCORE_FLOOR = 0.35;

/**
 * Build a BM25 index over the given chunks. BM25 params are the standard
 * k1=1.5, b=0.75. Search is case-insensitive and stopword-filtered; repeated
 * query terms count once; the query is widened with the curated synonyms
 * ({@link expandQuery}) at a lower weight; a chunk's breadcrumb is indexed twice (it is already
 * the first line of its text), so a section whose heading names a term outranks
 * one whose body mentions it; and hits below {@link RELATIVE_SCORE_FLOOR} of the
 * top score are dropped.
 *
 * @param docs - Chunks to index
 * @returns A queryable {@link GroundingIndex}
 */
export function buildGroundingIndex(docs: GroundingDoc[]): GroundingIndex {
  const k1 = 1.5;
  const b = 0.75;

  const postings = docs.map((doc) => {
    const terms = doc.breadcrumb ? [...tokenize(doc.text), ...tokenize(doc.breadcrumb)] : tokenize(doc.text);
    const freq = new Map<string, number>();
    for (const t of terms) freq.set(t, (freq.get(t) ?? 0) + 1);
    return { doc, freq, length: terms.length };
  });

  // Document frequency per term.
  const df = new Map<string, number>();
  for (const p of postings) {
    for (const term of p.freq.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  }

  const N = postings.length;
  const avgdl = N > 0 ? postings.reduce((s, p) => s + p.length, 0) / N : 0;

  const idf = (term: string): number => {
    const n = df.get(term) ?? 0;
    if (n === 0) return 0;
    // BM25 idf with +1 to keep it non-negative.
    return Math.log(1 + (N - n + 0.5) / (n + 0.5));
  };

  return {
    size: N,
    search(query: string, k = 5, options: GroundingSearchOptions = {}): GroundingHit[] {
      const { excludeDocs } = options;
      const qterms = expandQuery(query);
      if (qterms.size === 0 || N === 0) return [];
      // Compute idf once per distinct query term (not once per posting), scaled by the term's weight.
      const qidf = new Map<string, number>();
      for (const [term, weight] of qterms) qidf.set(term, idf(term) * weight);
      const hits: GroundingHit[] = [];
      for (const p of postings) {
        if (excludeDocs && p.doc.doc !== undefined && excludeDocs.has(p.doc.doc)) continue;
        let score = 0;
        for (const [term, w] of qidf) {
          const f = p.freq.get(term);
          if (!f) continue;
          const denom = f + k1 * (1 - b + (b * p.length) / (avgdl || 1));
          score += w * ((f * (k1 + 1)) / denom);
        }
        if (score > 0) hits.push({ doc: p.doc, score });
      }
      hits.sort((a, b2) => b2.score - a.score);
      const floor = (hits[0]?.score ?? 0) * RELATIVE_SCORE_FLOOR;
      return hits.filter((h) => h.score >= floor).slice(0, k);
    },
  };
}
