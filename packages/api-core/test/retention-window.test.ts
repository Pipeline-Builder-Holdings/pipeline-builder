// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The per-org retention window reporting and pipeline's scorecard both read:
 * a `[from,to]` width cap, and an earliest `from` (0 = no floor).
 */
import { describe, expect, it } from '@jest/globals';
import { orgRetentionWindowFromSettings, retentionOrgIdFor } from '../src/utils/retention.js';

const DAY_MS = 86_400_000;
const NOW = Date.parse('2026-08-20T00:00:00Z');
const DEFAULTS = { defaultEventRetentionDays: 30, defaultDoraRetentionDays: 180 };

describe('orgRetentionWindowFromSettings — width cap', () => {
  it('a default org caps dora at 180 days and events at 30 days', () => {
    const s = { eventRetentionDays: null, doraRetentionDays: null, ...DEFAULTS };
    expect(orgRetentionWindowFromSettings(s, 'dora', NOW).maxRangeMs).toBe(180 * DAY_MS);
    expect(orgRetentionWindowFromSettings(s, 'event', NOW).maxRangeMs).toBe(30 * DAY_MS);
  });

  it('a `-1` (unlimited) override clamps the width to the 730-day ceiling, never infinity', () => {
    const s = { eventRetentionDays: -1, doraRetentionDays: -1, ...DEFAULTS };
    expect(orgRetentionWindowFromSettings(s, 'dora', NOW).maxRangeMs).toBe(730 * DAY_MS);
    expect(orgRetentionWindowFromSettings(s, 'event', NOW).maxRangeMs).toBe(730 * DAY_MS);
  });

  it('a bundle-extended override widens the width to that value; an over-ceiling one clamps to 730', () => {
    expect(orgRetentionWindowFromSettings({ eventRetentionDays: null, doraRetentionDays: 545, ...DEFAULTS }, 'dora', NOW).maxRangeMs).toBe(545 * DAY_MS);
    expect(orgRetentionWindowFromSettings({ eventRetentionDays: 900, doraRetentionDays: null, ...DEFAULTS }, 'event', NOW).maxRangeMs).toBe(730 * DAY_MS);
  });

  it('the override wins over the default when both are present', () => {
    const s = { eventRetentionDays: 90, doraRetentionDays: 365, ...DEFAULTS };
    expect(orgRetentionWindowFromSettings(s, 'event', NOW).maxRangeMs).toBe(90 * DAY_MS);
    expect(orgRetentionWindowFromSettings(s, 'dora', NOW).maxRangeMs).toBe(365 * DAY_MS);
  });
});

describe('orgRetentionWindowFromSettings — from floor (minFromMs)', () => {
  it('floors at now − effectiveRetentionDays for a bounded retention', () => {
    const s = { eventRetentionDays: null, doraRetentionDays: null, ...DEFAULTS };
    expect(orgRetentionWindowFromSettings(s, 'dora', NOW).minFromMs).toBe(NOW - 180 * DAY_MS);
    expect(orgRetentionWindowFromSettings(s, 'event', NOW).minFromMs).toBe(NOW - 30 * DAY_MS);
  });

  it('a `-1` (unlimited) override drops the floor entirely (minFromMs = 0)', () => {
    const s = { eventRetentionDays: -1, doraRetentionDays: -1, ...DEFAULTS };
    expect(orgRetentionWindowFromSettings(s, 'dora', NOW).minFromMs).toBe(0);
    expect(orgRetentionWindowFromSettings(s, 'event', NOW).minFromMs).toBe(0);
  });

  it('an override floor wins over the default', () => {
    const s = { eventRetentionDays: 90, doraRetentionDays: null, ...DEFAULTS };
    expect(orgRetentionWindowFromSettings(s, 'event', NOW).minFromMs).toBe(NOW - 90 * DAY_MS);
  });
});

describe('retentionOrgIdFor (a team reads its ROOT\'s retention)', () => {
  it('returns the JWT root for a team caller', () => {
    expect(retentionOrgIdFor({ user: { organizationId: 'team-1', rootOrganizationId: 'root-1' } }, 'team-1')).toBe('root-1');
  });
  it('a flat org is its own root', () => {
    expect(retentionOrgIdFor({ user: { organizationId: 'acme' } }, 'acme')).toBe('acme');
  });
  it('a sysadmin header override reads the TARGET org (claims describe the admin\'s own org)', () => {
    expect(retentionOrgIdFor({ user: { isSuperAdmin: true, organizationId: 'team-1', rootOrganizationId: 'system' } }, 'team-1')).toBe('team-1');
  });
});
