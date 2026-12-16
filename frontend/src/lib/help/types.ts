// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { LucideIcon } from 'lucide-react';

/** A block of content within a help section. */
export type ContentBlock =
  | { type: 'text'; content: string }
  | { type: 'code'; content: string; language?: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'list'; items: string[] }
  | { type: 'note'; content: string }
  | { type: 'warning'; content: string };

/** A titled section within a help topic. */
export interface HelpSection {
  id: string;
  title: string;
  /**
   * The anchor the Ask chunker (ai-core `chunkMarkdown`) gives this section's
   * heading — a citation links `#topic-<topic>/<anchor>`. Written by
   * `generate-help`, which runs the chunker itself; never recomputed here.
   */
  anchor: string;
  /** Anchors of the chunks inside this section (its `###` headings), so their citations land here too. */
  subAnchors?: string[];
  blocks: ContentBlock[];
}

/** A complete help topic with icon, description, and sections. */
export interface HelpTopic {
  id: string;
  title: string;
  description: string;
  icon: LucideIcon;
  sections: HelpSection[];
  /**
   * The `docs/*.md` file this topic is GENERATED from (single source of truth —
   * docs are what the Ask agent grounds on). Every topic has one. Regenerate
   * with `npm run generate:help` (frontend).
   */
  sourceDoc: string;
}
