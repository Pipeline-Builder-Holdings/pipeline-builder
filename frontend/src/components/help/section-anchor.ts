// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Element ids of Help sections. A section's anchor is written onto it by
 * `generate-help`, which runs the Ask chunker (ai-core `chunkMarkdown`), so the
 * anchor a citation names and the section's id are one string and the Help
 * page scrolls by id. test/ask-help-section-ids.test.tsx keeps them equal.
 */

/** The element id of a section: the citation hash without its `#`. */
export function sectionElementId(topicId: string, anchor: string): string {
  return `topic-${topicId}/${anchor}`;
}
