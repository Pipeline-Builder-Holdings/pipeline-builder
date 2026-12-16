// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * services/model-window: ONE precedence for the availability probe and the
 * question routes (ASK-PLAT-3) — the deployment (Ask off, no Platform model),
 * then the org's AI switch, then the joined window — and the Platform model is
 * resolved WITHOUT the org-key resolver (no provider is ever named).
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const OPEN = { state: 'open', closesAt: '2026-12-16T22:00:00.000Z' };
const ASK_CLOSED = { state: 'closed', closed: 'ask', message: 'Ask runs 08:00-17:00 EST and is off right now; back at 10:00 EST', resumesAt: '2026-12-16T15:00:00.000Z' };
const PM_CLOSED = { state: 'closed', closed: 'platform-model', message: 'The platform model runs 10:00-18:00 EST and is off right now; back at 10:00', resumesAt: '2026-12-16T15:00:00.000Z' };
const PM_DISABLED = { state: 'platform-model-disabled' };
const SELECTED = { model: { id: 'm' }, provider: 'platform-bedrock', modelId: 'us.anthropic.claude-sonnet-5-5', keySource: 'platform' };

const mockAnswerWindow = jest.fn<AnyFn>(() => OPEN);
const mockResolveModelSelection = jest.fn<AnyFn>(() => SELECTED);
const mockResolveOrgModelSelection = jest.fn<AnyFn>(async () => SELECTED);
jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  askAnswerWindow: (...a: unknown[]) => mockAnswerWindow(...a),
  resolveModelSelection: (...a: unknown[]) => mockResolveModelSelection(...a),
  resolveOrgModelSelection: (...a: unknown[]) => mockResolveOrgModelSelection(...a),
}));

const mockFetchOrgAIAccess = jest.fn<AnyFn>(async () => ({ aiEnabled: true, providers: ['openai'] }));
const actual = jest.requireActual('@pipeline-builder/api-core') as { AIDisabledError: new () => Error };
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  // The switch-only reads ask-agent uses; the access mock's `aiEnabled` drives them.
  fetchOrgAISwitch: async (orgId: string) => (await mockFetchOrgAIAccess(orgId) as { aiEnabled: boolean }).aiEnabled,
  assertOrgAISwitchOn: async (orgId: string) => {
    const access = await mockFetchOrgAIAccess(orgId) as { aiEnabled: boolean };
    if (!access.aiEnabled) throw new actual.AIDisabledError();
  },
}));

const { askModelAvailability, resolveAskModel, failureOutcome } = await import('../src/services/model-window.js');

const NOW = new Date('2026-12-16T12:00:00Z');

beforeEach(() => {
  jest.clearAllMocks();
  mockAnswerWindow.mockReturnValue(OPEN);
  mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: true, providers: ['openai'] });
});
afterEach(() => { delete process.env.ASK_AGENT_ENABLED; });

/** Every combination: deployment switch × Platform model × org switch × joined window. */
const CASES: Array<[deploymentOn: boolean, window: Record<string, unknown>, orgOn: boolean, reason: string | null, status: number | null, code: string | null]> = [];
for (const deploymentOn of [true, false]) {
  for (const window of [OPEN, ASK_CLOSED, PM_CLOSED, PM_DISABLED]) {
    for (const orgOn of [true, false]) {
      let reason: string | null = null;
      let status: number | null = null;
      let code: string | null = null;
      if (!deploymentOn) { reason = 'disabled-by-deployment'; status = 503; code = 'ASK_DISABLED'; } else if (window === PM_DISABLED) { reason = 'platform-model-disabled'; status = 503; code = 'ASK_DISABLED'; } else if (!orgOn) { reason = 'disabled'; status = 403; code = 'AI_DISABLED'; } else if (window === ASK_CLOSED) { reason = 'ask-scheduled-off'; status = 503; code = 'ASK_SCHEDULED_OFF'; } else if (window === PM_CLOSED) { reason = 'scheduled-off'; status = 503; code = 'ASK_SCHEDULED_OFF'; }
      CASES.push([deploymentOn, window, orgOn, reason, status, code]);
    }
  }
}

function arrange(deploymentOn: boolean, window: Record<string, unknown>, orgOn: boolean): void {
  if (!deploymentOn) process.env.ASK_AGENT_ENABLED = 'false';
  mockAnswerWindow.mockReturnValue(window);
  mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: orgOn, providers: [] });
}

describe('askModelAvailability and resolveAskModel agree on every combination', () => {
  it.each(CASES)('deployment on=%s, window=%j, org on=%s → %s', async (deploymentOn, window, orgOn, reason, status, code) => {
    arrange(deploymentOn, window, orgOn);
    const availability = await askModelAvailability('org-1', NOW);
    if (reason === null) {
      expect(availability).toEqual({ available: true, closesAt: OPEN.closesAt });
      await expect(resolveAskModel('org-1', NOW)).resolves.toBe(SELECTED);
      return;
    }
    expect(availability).toMatchObject({ available: false, reason });
    await expect(resolveAskModel('org-1', NOW)).rejects.toMatchObject({ statusCode: status, code });
    expect(mockResolveModelSelection).not.toHaveBeenCalled();
  });
});

describe('resolveAskModel', () => {
  it('resolves the Platform model with NO provider, never through the org-key resolver', async () => {
    await resolveAskModel('org-1', NOW);
    expect(mockResolveModelSelection).toHaveBeenCalledWith({}, NOW);
    expect(mockResolveOrgModelSelection).not.toHaveBeenCalled();
  });

  it('reads the windows and resolves at the SAME instant', async () => {
    await resolveAskModel('org-1', NOW);
    expect(mockAnswerWindow).toHaveBeenCalledWith(NOW);
  });

  it('a closed window carries the JOINT resumesAt on the 503', async () => {
    mockAnswerWindow.mockReturnValue(ASK_CLOSED);
    await expect(resolveAskModel('org-1', NOW)).rejects.toMatchObject({ code: 'ASK_SCHEDULED_OFF', details: { resumesAt: ASK_CLOSED.resumesAt } });
  });

  it('the org\'s settings unreadable: the refusal is platform\'s 503, not a prediction', async () => {
    mockFetchOrgAIAccess.mockRejectedValue(Object.assign(new Error('could not be read'), { statusCode: 503 }));
    await expect(resolveAskModel('org-1', NOW)).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe('askModelAvailability', () => {
  it('open with no edge: no closesAt', async () => {
    mockAnswerWindow.mockReturnValue({ state: 'open', closesAt: null });
    expect(await askModelAvailability('org-1', NOW)).toEqual({ available: true });
  });

  it('the Platform model closed: its sentence, said as Ask, with the joint resumesAt', async () => {
    mockAnswerWindow.mockReturnValue(PM_CLOSED);
    expect(await askModelAvailability('org-1', NOW)).toEqual({
      available: false,
      reason: 'scheduled-off',
      message: expect.stringMatching(/^The platform model runs 10:00-18:00 EST and is off right now; back at 10:00\. The assistant answers only with the platform model/),
      resumesAt: PM_CLOSED.resumesAt,
    });
  });

  it('windows that never overlap: no resumesAt (no clock)', async () => {
    mockAnswerWindow.mockReturnValue({ ...ASK_CLOSED, resumesAt: null });
    expect(await askModelAvailability('org-1', NOW)).not.toHaveProperty('resumesAt');
  });

  it('predicts "on" when platform cannot confirm the org\'s switch, and reads nothing but the switch', async () => {
    mockFetchOrgAIAccess.mockRejectedValue(new Error('platform down'));
    expect(await askModelAvailability('org-1', NOW)).toEqual({ available: true, closesAt: OPEN.closesAt });
  });

  it('never reads the org\'s switch while the deployment decides', async () => {
    mockAnswerWindow.mockReturnValue(PM_DISABLED);
    await askModelAvailability('org-1', NOW);
    expect(mockFetchOrgAIAccess).not.toHaveBeenCalled();
  });
});

describe('failureOutcome', () => {
  it('meters each deliberate setting apart from error', async () => {
    mockAnswerWindow.mockReturnValue(PM_DISABLED);
    expect(failureOutcome(await resolveAskModel('org-1', NOW).catch((e: unknown) => e))).toBe('ask_no_platform_model');
    process.env.ASK_AGENT_ENABLED = 'false';
    expect(failureOutcome(await resolveAskModel('org-1', NOW).catch((e: unknown) => e))).toBe('ask_disabled');
    delete process.env.ASK_AGENT_ENABLED;
    mockAnswerWindow.mockReturnValue(OPEN);
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: false, providers: [] });
    expect(failureOutcome(await resolveAskModel('org-1', NOW).catch((e: unknown) => e))).toBe('ai_disabled');
    expect(failureOutcome(new Error('boom'))).toBe('error');
  });
});
