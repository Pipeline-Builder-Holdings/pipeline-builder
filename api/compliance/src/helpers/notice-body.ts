// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { NOTIFY_CONTENT_MAX } from '@pipeline-builder/api-core';

/** Room kept for the closing "…and N more." line. */
const MORE_LINE_ROOM = 40;

/** `lead` followed by as many of `lines` as fit, and a count of those left out.
 *  The message service refuses a longer body whole, so a list that grows with the
 *  org's data is cut to fit. */
export function noticeBody(lead: string, lines: readonly string[]): string {
  const whole = lead + lines.join('\n');
  if (whole.length <= NOTIFY_CONTENT_MAX) return whole;
  let body = lead;
  let listed = 0;
  for (const line of lines) {
    if (body.length + line.length + 1 > NOTIFY_CONTENT_MAX - MORE_LINE_ROOM) break;
    body += `${line}\n`;
    listed++;
  }
  return `${body}…and ${lines.length - listed} more.`;
}
