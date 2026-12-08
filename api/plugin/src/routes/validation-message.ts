// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ZodError } from 'zod';

/**
 * A refused body or filter as ONE line: its first issue, prefixed with the
 * field path when it has one (an unknown key on a `.strict()` object sits at
 * the root, so it is the message alone). Never zod's own `error.message`, which
 * is the whole issue list as a multi-line JSON dump.
 */
export function firstIssueMessage(error: ZodError | undefined): string {
  const issue = error?.issues[0];
  if (!issue) return 'Validation failed';
  return issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message;
}
