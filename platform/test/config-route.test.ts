// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * GET /config — the public client-bootstrap payload. Asserts: it reports the
 * service feature flags + deployTarget (default 'local'); it exposes the effective
 * per-tier quota presets (pkg#9 — sourced from api-core PLAN_TIERS so env
 * overrides are honored, four displayed dims only); and it leaks no secret config
 * (SMTP creds, KMS ARNs, OAuth client secrets, AWS keys).
 */

import { jest, describe, it, expect } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

// A known PLAN_TIERS shape so we can assert tierPresets echoes the displayed dims
// (and nothing else) per tier. It carries EVERY tier of the real ladder, `business`
// included: the route echoes one preset per tier, so a fixture short of a sellable
// tier is a tier whose preset nothing here ever looked at.
const PLAN_TIERS = {
  developer: { label: 'Developer', limits: { plugins: 25, pipelines: 2, apiCalls: 25000, automationCalls: 20000, aiCalls: 25, seats: 1, storageBytes: 1, dashboards: -1, alertRules: -1, alertDestinations: -1, idpConfigs: 1, eventRetentionDays: 30, doraRetentionDays: 180 } },
  pro: { label: 'Pro', limits: { plugins: 50, pipelines: 5, apiCalls: 250000, automationCalls: 50000, aiCalls: 1000, seats: 1, storageBytes: 1, dashboards: -1, alertRules: -1, alertDestinations: -1, idpConfigs: 5, eventRetentionDays: 30, doraRetentionDays: 180 } },
  team: { label: 'Team', limits: { plugins: 75, pipelines: 6, apiCalls: 500000, automationCalls: 100000, aiCalls: 2500, seats: 3, storageBytes: 1, dashboards: -1, alertRules: -1, alertDestinations: -1, idpConfigs: 5, eventRetentionDays: 30, doraRetentionDays: 180 } },
  business: { label: 'Business', limits: { plugins: 100, pipelines: 20, apiCalls: 700000, automationCalls: 200000, aiCalls: 5000, seats: 8, storageBytes: 1, dashboards: -1, alertRules: -1, alertDestinations: -1, idpConfigs: 5, eventRetentionDays: 30, doraRetentionDays: 180 } },
  enterprise: { label: 'Enterprise', limits: { plugins: 150, pipelines: 30, apiCalls: 900000, automationCalls: 300000, aiCalls: 9000, seats: 15, storageBytes: 1, dashboards: -1, alertRules: -1, alertDestinations: -1, idpConfigs: -1, eventRetentionDays: 30, doraRetentionDays: 180 } },
  unlimited: { label: 'Unlimited', limits: { plugins: -1, pipelines: -1, apiCalls: -1, automationCalls: -1, aiCalls: -1, seats: -1, storageBytes: -1, dashboards: -1, alertRules: -1, alertDestinations: -1, idpConfigs: -1, eventRetentionDays: -1, doraRetentionDays: -1 } },
};

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendSuccess: (res: any, status: number, data: unknown) => res.status(status).json({ success: true, statusCode: status, data }),
  getPrimarySupportAlias: () => 'support@pb.example',
  getAllSupportAliases: () => ['support@pb.example', 'help@pb.example'],
  PLAN_TIERS,
  VALID_TIERS: ['developer', 'pro', 'team', 'business', 'enterprise', 'unlimited'],
}));

const configOverrides: Record<string, unknown> = {
  billing: { enabled: true },
  compliance: { enabled: false },
  email: { enabled: false, provider: 'ses', ses: { secretAccessKey: 'SUPER_SECRET' }, smtp: { pass: 'smtp-password' } },
  // Social sign-in is on when ANY provider is configured — here GitHub alone.
  oauth: {
    google: { enabled: false, clientSecret: 'oauth-client-secret' },
    github: { enabled: true },
    facebook: { enabled: false },
    microsoft: { enabled: false },
    gitlab: { enabled: false },
    linkedin: { enabled: false },
  },
  deployTarget: 'local',
  adminConsolesEnabled: true,
  // ASK_AGENT_ENABLED=false: help topics only. Off here so the test proves the
  // value travels from config rather than defaulting.
  askAgentEnabled: false,
  kms: { keyArn: 'arn:aws:kms:us-east-1:123:key/abc' },
  cli: { npmPackage: '@acme/pb-cli', npmUrl: 'https://registry.acme.test/pb-cli' },
  // The passkey autofill kill switch, turned OFF here so the test proves the
  // value travels from config rather than defaulting.
  auth: { webauthn: { autofillEnabled: false, rpID: 'secret-rp-detail.example' } },
};
jest.unstable_mockModule('../src/config/index.js', () => mockConfig(configOverrides));

const { default: configRouter } = await import('../src/routes/config.js');

// Pull the `GET /` handler out of the router (supertest isn't a platform dep) and
// drive it with a minimal req/res. `sendSuccess` (mocked) → res.status().json().
type Handler = (req: unknown, res: unknown) => void;
const handler = (configRouter as any).stack[0].route.stack[0].handle as Handler;

function invoke(): { status: number; body: any } {
  const captured: { status: number; body: any } = { status: 0, body: undefined };
  const res: any = {
    set: () => res,
    status: (code: number) => { captured.status = code; return res; },
    json: (obj: unknown) => { captured.body = obj; return res; },
  };
  handler({}, res);
  return captured;
}

describe('GET /config', () => {
  it('reports service feature flags and the deployTarget default', () => {
    const res = invoke();
    expect(res.status).toBe(200);
    // No `compliance`: the compliance service always runs, and platform's
    // COMPLIANCE_ENABLED only gates its own registration-time check.
    expect(res.body.data.serviceFeatures).toEqual({ billing: true, email: false, oauth: true });
    expect(res.body.data.deployTarget).toBe('local');
    expect(res.body.data.supportAlias).toBe('support@pb.example');
    expect(res.body.data.supportAliases).toEqual(['support@pb.example', 'help@pb.example']);
  });

  // The dashboard's Operator consoles card hides itself when this is false,
  // rather than offering five tiles that each hit the gateway's 404 stub. It has
  // to travel through /config because one prebuilt frontend image serves every
  // deploy, so the client cannot read the env var itself.
  it('reports whether the operator consoles are served at all', () => {
    expect(invoke().body.data.adminConsolesEnabled).toBe(true);
  });

  // ASK_AGENT_ENABLED=false: the dashboard offers help topics only (no question
  // box, no model calls). Runtime through /config for the same one-image reason.
  it('reports askAgentEnabled=false as a boolean, for a help topics only deployment', () => {
    const data = invoke().body.data;
    expect(data.askAgentEnabled).toBe(false);
  });

  // Ask answers only with the Platform model, so a deployment without one is a
  // help-topics-only deployment: the box is not offered, rather than offered and
  // refused on every question (no Platform model is the same as Ask turned
  // off).
  describe('askAgentEnabled needs BOTH Ask and the Platform model on', () => {
    it.each([
      [true, true, true],
      [true, false, false],
      [false, true, false],
      [false, false, false],
    ])('ASK_AGENT_ENABLED=%s, PLATFORM_MODEL_ENABLED=%s -> askAgentEnabled=%s', (ask, platformModel, offered) => {
      const before = { ask: configOverrides.askAgentEnabled, pm: configOverrides.platformModelEnabled };
      configOverrides.askAgentEnabled = ask;
      configOverrides.platformModelEnabled = platformModel;
      try {
        expect(invoke().body.data.askAgentEnabled).toBe(offered);
      } finally {
        configOverrides.askAgentEnabled = before.ask;
        configOverrides.platformModelEnabled = before.pm;
      }
    });

    it('does not serve the Platform model switch itself', () => {
      expect(invoke().body.data).not.toHaveProperty('platformModelEnabled');
    });
  });

  it('exposes effective per-tier presets with only the four displayed dimensions (pkg#9)', () => {
    const presets = invoke().body.data.tierPresets;
    expect(Object.keys(presets).sort()).toEqual(['business', 'developer', 'enterprise', 'pro', 'team', 'unlimited']);
    // Values come straight from PLAN_TIERS (env-override-aware source).
    expect(presets.pro).toEqual({ plugins: 50, pipelines: 5, apiCalls: 250000, automationCalls: 50000, aiCalls: 1000 });
    expect(presets.enterprise).toEqual({ plugins: 150, pipelines: 30, apiCalls: 900000, automationCalls: 300000, aiCalls: 9000 });
    // Non-displayed dims (seats/storage/retention) are NOT exposed here.
    expect(presets.pro).not.toHaveProperty('seats');
    expect(presets.pro).not.toHaveProperty('eventRetentionDays');
  });

  it('serves the CLI pointers so the onboarding step can follow a republished CLI', () => {
    // The frontend is ONE prebuilt image across every target, so these cannot be
    // build-time inlines — the step's install command and npm link come from here.
    expect(invoke().body.data.cli)
      .toEqual({ npmPackage: '@acme/pb-cli', npmUrl: 'https://registry.acme.test/pb-cli' });
  });

  // WEBAUTHN_AUTOFILL_ENABLED: the sign-in page arms its conditional-UI
  // (autofill) passkey request only when this is true. Runtime, so an operator
  // can turn it off for a broken browser release without a rebuild.
  it('reports whether the sign-in page may arm passkey autofill — and nothing else of the WebAuthn config', () => {
    const data = invoke().body.data;
    expect(data.passkeyAutofill).toBe(false);
    expect(JSON.stringify(data)).not.toContain('secret-rp-detail');
  });

  it('leaks no secret configuration', () => {
    const body = JSON.stringify(invoke().body);
    expect(body).not.toContain('SUPER_SECRET');
    expect(body).not.toContain('smtp-password');
    expect(body).not.toContain('oauth-client-secret');
    expect(body).not.toContain('arn:aws:kms');
  });
});
