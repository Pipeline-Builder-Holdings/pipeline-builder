// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import { notifyAlertEmailSchema, notifyReportEmailSchema } from '../src/contracts/platform.js';

/**
 * The alert and report legs promise ONE message to ONE address. A value the
 * mail transport would read as an address LIST (a comma or semicolon separator,
 * a display-name form) must be refused at the contract, or a single "address"
 * fans out to several recipients — and on the report leg discloses them to each
 * other.
 */
const alert = (to: string) => notifyAlertEmailSchema.safeParse({ alertEmail: true, orgId: 'o', to, subject: 's', text: 't' });
const report = (email: string) => notifyReportEmailSchema.safeParse({
  orgId: 'o', subject: 's', text: 't', reportRecipients: [{ email }],
});

const LISTS = [
  'a@example.com, b@example.com',
  'a@example.com,b@example.com',
  'a@example.com;b@example.com',
  'a@example.com,b',
  'Alice <a@example.com>',
  '"a,b"@example.com',
  'not-an-address',
];

describe('notify-email single-address fields', () => {
  it.each(LISTS)('refuses %j as an alert-leg `to`', (value) => {
    expect(alert(value).success).toBe(false);
  });

  it.each(LISTS)('refuses %j as a report recipient', (value) => {
    expect(report(value).success).toBe(false);
  });

  // The platform's relaxed address rule: a dotted TLD is NOT required, so an
  // intranet address (the shipped default `admin@internal`) stays valid.
  it.each(['user@example.com', 'first.last+tag@sub.example.co.uk', 'admin@internal'])('accepts %j on both legs', (value) => {
    expect(alert(value).success).toBe(true);
    expect(report(value).success).toBe(true);
  });
});
