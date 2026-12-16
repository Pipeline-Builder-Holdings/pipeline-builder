// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Help sections carry a stable DOM id, `topic-<topic>/<anchor>`, where
 * `<anchor>` is the SAME slug the Ask backend gives the chunk cut from that
 * heading (packages/ai-core/src/grounding.ts `chunkMarkdown`). An Ask citation
 * links `#topic-<topic>/<anchor>`, so the hash and the element id are one
 * string and the Help page scrolls by id — no matching on heading text.
 */

import { describe, it, expect, beforeAll } from '@jest/globals';
import { render } from '@testing-library/react';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BookOpen } from 'lucide-react';
// The backend's own chunker is the reference, so the two slug algorithms
// cannot drift apart silently. Loaded from its SOURCE through jest's transform
// (grounding.ts imports nothing), untyped: an `import` would pull it into the
// frontend's typecheck (outside its rootDir, under different strictness flags).
// The package's ESM build output cannot be `require`d by jest.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { chunkMarkdown } = require('../../packages/ai-core/src/grounding.ts') as {
  chunkMarkdown: (markdown: string, meta: { id: string }) => Array<{ id: string; anchor?: string }>;
};
import { HelpAccordionTopic } from '../src/components/help/HelpAccordionTopic';
import { sectionElementId } from '../src/components/help/section-anchor';
import { loadHelpTopics, type HelpTopic } from '../src/lib/help';

const HEADINGS = [
  'Setting up SSO',
  'OAuth / social login (platform-wide)',
  'Passwords',
  "What's new in v1.2?",
  '  Trailing --- punctuation!  ',
  'Passwords',
];

/** The sections the help generator builds from `markdown` (its `--sections` mode). */
function generatedSections(markdown: string): Array<{ title: string; anchor: string; subAnchors?: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'help-sections-'));
  const file = join(dir, 'x.md');
  writeFileSync(file, markdown);
  const run = spawnSync(process.execPath, [join(__dirname, '..', 'scripts', 'generate-help.mjs'), '--sections', file], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`generate-help --sections failed: ${run.stderr || run.stdout}`);
  return JSON.parse(run.stdout) as Array<{ title: string; anchor: string; subAnchors?: string[] }>;
}

/** Every heading anchor the backend gives the chunks of `markdown`. */
const backendAnchors = (markdown: string): string[] =>
  [...new Set(chunkMarkdown(markdown, { id: 'x.md' }).map((c) => c.anchor).filter((a): a is string => !!a))];

describe('section anchors', () => {
  it('match the backend chunk anchors for the same headings, repeats included', () => {
    const md = HEADINGS.map((h) => `## ${h}\n\nBody of ${h}.\n`).join('\n');
    expect(generatedSections(md).map((s) => s.anchor)).toEqual(backendAnchors(md));
  });

  it('number a `##` repeated after an identical `###` the way the backend does', () => {
    // The backend counts repeats across EVERY heading level, so this `##` is
    // `passwords-1`; recomputing from the `##` titles alone said `passwords`.
    const md = '## Setup\n\nIntro.\n\n### Passwords\n\nRules.\n\n## Passwords\n\nMore.\n';
    expect(backendAnchors(md)).toEqual(['setup', 'passwords', 'passwords-1']);
    expect(generatedSections(md).map((s) => [s.anchor, s.subAnchors ?? []])).toEqual([
      ['setup', ['passwords']],
      ['passwords-1', []],
    ]);
  });

  it('use the backend positional anchor for a heading with no ASCII letters or digits', () => {
    // `section-<chunk count>`: the number is the chunk's position in the doc,
    // not the section's, so it cannot be recomputed from the `##` list.
    const md = '# Doc\n\nLead.\n\n## Setup\n\nA.\n\n### Detail\n\nB.\n\n## 日本語\n\nC.\n';
    const backend = backendAnchors(md);
    expect(backend.at(-1)).toMatch(/^section-\d+$/);
    expect(generatedSections(md).at(-1)?.anchor).toBe(backend.at(-1));
  });

  it('builds the element id the citation hash names', () => {
    expect(sectionElementId('authentication', 'passwords')).toBe('topic-authentication/passwords');
  });
});

describe('the generated corpus', () => {
  let topics: HelpTopic[];
  beforeAll(async () => { topics = await loadHelpTopics(); });

  it('gives every backend chunk anchor of a topic\'s doc a section, and each anchor once', () => {
    // A citation of ANY chunk (an `###` one, or a split part, which shares its
    // section's anchor) must land on the section holding it.
    const mismatched: string[] = [];
    for (const t of topics) {
      const md = readFileSync(join(__dirname, '..', '..', t.sourceDoc), 'utf8');
      const expected = backendAnchors(md).sort();
      const rendered = t.sections.flatMap((s) => [s.anchor, ...(s.subAnchors ?? [])]).filter((a) => a !== 'intro');
      if (new Set(rendered).size !== rendered.length || JSON.stringify([...rendered].sort()) !== JSON.stringify(expected)) {
        mismatched.push(t.id);
      }
    }
    expect(mismatched).toEqual([]);
  });
});

describe('HelpAccordionTopic', () => {
  it('renders each open section under its anchor id', () => {
    const topic = {
      id: 'authentication', title: 'Authentication', description: 'd', icon: BookOpen, sourceDoc: 'docs/authentication.md',
      sections: [
        { id: 'passwords', title: 'Passwords', anchor: 'passwords', blocks: [] },
        { id: 'oauth', title: 'OAuth / social login (platform-wide)', anchor: 'oauth-social-login-platform-wide', subAnchors: ['google'], blocks: [] },
      ],
    };
    const { container } = render(<HelpAccordionTopic topic={topic} defaultOpen />);
    expect(container.querySelector('[id="topic-authentication/passwords"]')).toHaveTextContent('Passwords');
    expect(container.querySelector('[id="topic-authentication/oauth-social-login-platform-wide"]')).not.toBeNull();
    // An `###` chunk's citation scrolls to the section that holds it.
    expect(container.querySelector('[id="topic-authentication/google"]')).not.toBeNull();
  });
});
