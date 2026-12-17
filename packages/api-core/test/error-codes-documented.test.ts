// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * docs/error-handling.md is the reference a client (and Ask's `explain_error`
 * tool) reads to learn what a `code` means. Every `ErrorCode` must have a row
 * there — a `| \`CODE\` | Status | When |` row whose first cell names it — and the
 * status that row states must be the one `getStatusForErrorCode` answers, so a
 * code added to the enum without a docs entry, or a status moved in code but not
 * in the docs, fails here instead of in front of a user.
 *
 * A row whose first cell qualifies the code (`` `INTERNAL_ERROR` (provider
 * 401/403) ``) describes a situational answer and is exempt from the status
 * check; it does not count as the code's entry either.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from '@jest/globals';
import { ErrorCode, getStatusForErrorCode } from '../src/types/error-codes.js';

const DOC = join(import.meta.dirname, '..', '..', '..', 'docs', 'error-handling.md');

/**
 * A first cell that is only backticked codes, separated by commas, `/` or "or".
 * Ask's `explain_error` (api/ask-agent/src/services/tools/knowledge.ts,
 * `PLAIN_CODES_CELL`) takes a code's entry by the same rule.
 */
const PLAIN_CODES_CELL = /^(`[A-Z][A-Z0-9_]{3,}`)(\s*(,|\/|or)\s*`[A-Z][A-Z0-9_]{3,}`)*$/;

/** Every plain table row: the codes its first cell names and the status its second states. */
function plainRows(): Array<{ line: number; codes: string[]; status: number | null }> {
  const rows: Array<{ line: number; codes: string[]; status: number | null }> = [];
  readFileSync(DOC, 'utf-8').split('\n').forEach((text, i) => {
    if (!text.startsWith('| `')) return;
    const cells = text.slice(1).split('|').map((c) => c.trim());
    if (!PLAIN_CODES_CELL.test(cells[0] ?? '')) return;
    const status = /^(\d{3})\b/.exec(cells[1] ?? '')?.[1];
    rows.push({ line: i + 1, codes: [...cells[0]!.matchAll(/`([A-Z0-9_]+)`/g)].map((m) => m[1]!), status: status ? Number(status) : null });
  });
  return rows;
}

describe('docs/error-handling.md documents every ErrorCode', () => {
  const rows = plainRows();
  const documented = new Set(rows.flatMap((r) => r.codes));

  it('has a table row for every code', () => {
    expect(Object.values(ErrorCode).filter((code) => !documented.has(code))).toEqual([]);
  });

  it('states the status the code answers with', () => {
    const wrong = rows.flatMap((r) => r.codes
      .filter((code): code is ErrorCode => (Object.values(ErrorCode) as string[]).includes(code))
      .filter((code) => r.status !== getStatusForErrorCode(code))
      .map((code) => ({ line: r.line, code, documented: r.status, actual: getStatusForErrorCode(code) })));
    expect(wrong).toEqual([]);
  });
});

// explain_error cites the section that holds a code's row, so a billing code
// documented under another heading is attributed to the wrong subsystem.
describe('docs/error-handling.md files billing codes under "## Billing codes"', () => {
  it('every billing-service code sits in that section', () => {
    const lines = readFileSync(DOC, 'utf-8').split('\n');
    const start = lines.indexOf('## Billing codes') + 1;
    const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
    const billing = Object.values(ErrorCode).filter((c) => /^(BILLING_|ADDONS?_|PAYMENT_|DISCOUNT_|PLAN_OVER)/.test(c));
    expect(billing).toContain('BILLING_DISABLED');
    const misplaced = plainRows()
      .filter((r) => r.codes.some((c) => (billing as string[]).includes(c)))
      .filter((r) => start === 0 || r.line - 1 < start || r.line - 1 >= end)
      .map((r) => ({ line: r.line, codes: r.codes }));
    expect(misplaced).toEqual([]);
  });
});
