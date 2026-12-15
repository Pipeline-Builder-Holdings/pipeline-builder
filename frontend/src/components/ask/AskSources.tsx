// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { BookOpen, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import type { AskSource } from '@/lib/api/domains/ask';
import { HELP_TOPIC_BY_DOC } from '@/lib/help/generated/doc-map';
import { DOCS_SITE_URL } from '@/lib/public-directory/links';

/** The anchor part of a chunk url (`docs/x#anchor` → `anchor`), or ''. */
function anchorOf(url: string): string {
  const i = url.indexOf('#');
  return i < 0 ? '' : url.slice(i + 1);
}

/**
 * The published docs-site URL for a source: Jekyll serves a page at
 * `<path>.html`, and a folder README at the folder itself (`docs/plugins/`),
 * which the server's url marks with a trailing `/` and must not get `.html`.
 */
export function docsSiteHref(url: string): string {
  const i = url.indexOf('#');
  const path = i < 0 ? url : url.slice(0, i);
  const anchor = i < 0 ? '' : url.slice(i);
  return `${DOCS_SITE_URL}/${path}${path.endsWith('/') ? '' : '.html'}${anchor}`;
}

/**
 * The in-app Help link for a topic: `#topic-<id>`, plus `/<section>` for the
 * cited section. The Help page scrolls to that section when the topic has it
 * and to the topic otherwise, so an anchor the topic does not carry costs
 * nothing.
 */
function helpTopicHref(topicId: string, anchor: string): string {
  return `/dashboard/help#topic-${topicId}${anchor ? `/${anchor}` : ''}`;
}

/**
 * One source per DOC, in the server's ranking order. The server sends one entry
 * per retrieved chunk, so a doc it drew three sections from would otherwise be
 * listed three times; the first (best-ranked) chunk supplies the anchor. Also
 * what feedback reports: the doc is the thing that gets fixed.
 */
export function sourcesByDoc(sources: readonly AskSource[]): AskSource[] {
  const seen = new Set<string>();
  const out: AskSource[] = [];
  for (const s of sources) {
    if (seen.has(s.doc)) continue;
    seen.add(s.doc);
    out.push(s);
  }
  return out;
}

/**
 * The documents an answer was grounded in, as links the reader can follow.
 *
 * Two destinations, in this order:
 *
 *   1. The IN-APP help topic generated from the same doc, when one exists —
 *      the reader stays in the dashboard. The join is `docs/<source.doc>` →
 *      {@link HELP_TOPIC_BY_DOC}, generated from the same manifest as the
 *      topics, so it cannot drift from them.
 *   2. The published docs site, for a doc with no topic (see {@link docsSiteHref}).
 *
 * `onNavigate` closes the drawer on an in-app hop: leaving it open would park a
 * modal over the page the reader just asked to see.
 */
export function AskSources({ sources, onNavigate }: { sources: AskSource[]; onNavigate: () => void }) {
  const docs = sourcesByDoc(sources);
  if (docs.length === 0) return null;
  const row = 'flex items-center gap-1.5 text-xs text-fg-muted hover:text-brand transition-colors';

  return (
    <div className="mt-2 pt-2 border-t border-default space-y-1">
      <p className="text-2xs uppercase tracking-wide text-fg-muted">Sources</p>
      {docs.map((s) => {
        const topic = HELP_TOPIC_BY_DOC[`docs/${s.doc}`];

        if (topic) {
          return (
            <Link key={s.doc} href={helpTopicHref(topic.id, anchorOf(s.url))} onClick={onNavigate} className={row}>
              <BookOpen className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{topic.title}</span>
            </Link>
          );
        }
        const label = s.title ?? s.doc;
        if (s.url) {
          return (
            <a key={s.doc} href={docsSiteHref(s.url)} target="_blank" rel="noopener noreferrer" className={row}>
              <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{label}</span>
              <span className="sr-only">(opens the documentation site in a new tab)</span>
            </a>
          );
        }
        return <div key={s.doc} className="text-xs text-fg-muted">{label}</div>;
      })}
    </div>
  );
}
