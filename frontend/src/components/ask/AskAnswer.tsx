// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';
import { HelpCodeBlock } from '@/components/help/HelpCodeBlock';
import { DOCS_SITE_URL } from '@/lib/public-directory/links';
import { docsSiteHref } from './AskSources';

/**
 * A settled Ask answer, rendered from the small Markdown subset models answer
 * how-to questions in: fenced code blocks (with a copy button), inline code,
 * bold, `-`/`1.` lists, `#` headings (shown as bold lines) and links.
 *
 * React nodes only — never `dangerouslySetInnerHTML` — so nothing the model
 * writes can become markup. A link is kept only when it points into the
 * dashboard (`/dashboard/…`) or at the published docs site (a `docs/…` path
 * goes through the same {@link docsSiteHref} the sources use); any other
 * target (`javascript:`, another site) is shown as its plain text label.
 */
export function AskAnswer({ content }: { content: string }) {
  return (
    <div className="space-y-2 break-words">
      {parseBlocks(content).map((b, i) => <BlockView key={i} block={b} />)}
    </div>
  );
}

type Block =
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'heading'; text: string }
  | { kind: 'para'; lines: string[] };

const FENCE = /^\s*```\s*([\w+#.-]*)\s*$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

/** Split an answer into blocks. An unclosed fence runs to the end of the text. */
function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flushPara = () => {
    if (para.length > 0) blocks.push({ kind: 'para', lines: para });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const fence = FENCE.exec(line);
    if (fence) {
      flushPara();
      const code: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i] ?? '')) code.push(lines[i++] ?? '');
      blocks.push({ kind: 'code', lang: fence[1] ?? '', code: code.join('\n') });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      flushPara();
      const ordered = !!numbered;
      const pattern = ordered ? NUMBERED : BULLET;
      const items = [(bullet ?? numbered)?.[1] ?? ''];
      while (i + 1 < lines.length && pattern.test(lines[i + 1] ?? '')) items.push(pattern.exec(lines[++i] ?? '')?.[1] ?? '');
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushPara();
      blocks.push({ kind: 'heading', text: heading[1] ?? '' });
      continue;
    }
    if (line.trim() === '') flushPara();
    else para.push(line);
  }
  flushPara();
  return blocks;
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case 'code':
      return <HelpCodeBlock content={block.code} language={block.lang || undefined} />;
    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul';
      return (
        <ListTag className={`${block.ordered ? 'list-decimal' : 'list-disc'} pl-5 space-y-1`}>
          {block.items.map((item, i) => <li key={i}>{renderInline(item)}</li>)}
        </ListTag>
      );
    }
    case 'heading':
      return <p className="font-semibold">{renderInline(block.text)}</p>;
    case 'para':
      return (
        <p>
          {block.lines.map((l, i) => (
            <Fragment key={i}>{i > 0 && <br />}{renderInline(l)}</Fragment>
          ))}
        </p>
      );
  }
}

/** Inline code, bold, and links, left to right. Everything else is text. */
const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*)|(\[([^\]\n]+)\]\(([^)\s]+)\))/g;

function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    if (m[1]) {
      out.push(<code key={key++} className="font-mono text-xs rounded bg-surface px-1 py-0.5">{m[1].slice(1, -1)}</code>);
    } else if (m[2]) {
      out.push(<strong key={key++}>{renderInline(m[2].slice(2, -2))}</strong>);
    } else {
      const label = m[4] ?? '';
      const target = safeHref(m[5] ?? '');
      if (!target) out.push(label);
      else if (target.internal) out.push(<Link key={key++} href={target.href} className="text-link">{label}</Link>);
      else out.push(<a key={key++} href={target.href} target="_blank" rel="noopener noreferrer" className="text-link">{label}</a>);
    }
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const DOCS_ORIGIN = new URL(DOCS_SITE_URL).origin;

/**
 * Where a model-written link may go, or null to show its label as text:
 * the dashboard, the docs site, or a `docs/…` path (sent to the docs site).
 */
function safeHref(href: string): { href: string; internal: boolean } | null {
  if (/^\/dashboard(?:[/?#][^\s\\]*)?$/.test(href) && !href.startsWith('//') && !href.includes('..')) {
    return { href, internal: true };
  }
  if (/^docs\/[\w./-]*(?:#[\w-]+)?$/.test(href) && !href.includes('..')) {
    return { href: docsSiteHref(href.replace(/\.md(?=#|$)/, '')), internal: false };
  }
  try {
    const url = new URL(href);
    if (url.protocol === 'https:' && url.origin === DOCS_ORIGIN) return { href: url.toString(), internal: false };
  } catch {
    // Not an absolute URL: refused below.
  }
  return null;
}
