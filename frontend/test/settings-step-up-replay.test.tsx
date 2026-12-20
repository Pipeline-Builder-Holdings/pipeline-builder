// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A step-up-gated settings write whose token raced its expiry: the server
 * refuses it again, and the GLOBAL step-up dialog takes the refusal over and
 * replays the request. The write then HAPPENED, so every card must finish as a
 * direct save does (say so, re-read) and must not show the refusal as its own
 * error underneath that dialog.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { ReactElement } from 'react';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { StepUpRequiredError } from '../src/lib/api/errors';
import { clearQueryCache } from '../src/lib/query-cache';

const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { id: 'u1', organizationId: 'org-1' }, refreshUser: async () => undefined })));
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  // Like the real dialog: hands the token over, then closes itself.
  StepUpModal: ({ onConfirmed, onClose }: { onConfirmed: (t: string) => Promise<void> | void; onClose: () => void }) => (
    <button type="button" onClick={async () => { await onConfirmed('tok'); onClose(); }}>Confirm step-up</button>
  ),
}));
jest.mock('@/lib/passkeys', () => ({ __esModule: true, browserSupportsWebAuthn: () => true, cancelPasskeyCeremony: async () => undefined }));

let api: Record<string, jest.Mock<AnyFn>> = {};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api[k] ? api[k](...a) : Promise.resolve({ success: true, data: {} })) }),
  ApiError: class ApiError extends Error { statusCode = 0; },
}));

import { PasswordPolicySettings } from '../src/components/settings/PasswordPolicySettings';
import { MfaPolicySettings } from '../src/components/settings/MfaPolicySettings';
import { ImpersonationPolicySettings } from '../src/components/settings/ImpersonationPolicySettings';
import { SsoDisconnect } from '../src/components/settings/SsoDisconnect';
import { SessionsSection } from '../src/components/settings/SessionsSection';
import { AIProviderConfig } from '../src/components/settings/AIProviderConfig';
import { PipelineToolchainSettings } from '../src/components/settings/PipelineToolchainSettings';
import { ServiceAccountsSection } from '../src/components/settings/ServiceAccountsSection';
import { ScimProvisioning } from '../src/components/settings/ScimProvisioning';
import { TotpSection } from '../src/components/settings/TotpSection';
import { PasskeySection } from '../src/components/settings/PasskeySection';

const ok = (data: unknown, message?: string) => ({ success: true, data, ...(message ? { message } : {}) });

/** What the api client throws once the global dialog has taken a refusal over. */
const handedOver = (replay: Promise<unknown>) => {
  const err = new StepUpRequiredError('Confirm it is you', 'STEP_UP_REQUIRED');
  err.attachResume(replay);
  return err;
};

const click = async (name: string | RegExp, role = 'button') => {
  const target = (await screen.findAllByRole(role, { name }))[0]!;
  await act(async () => { fireEvent.click(target); });
};

const onDisconnected = jest.fn<AnyFn>();

interface Case {
  name: string;
  ui: ReactElement;
  /** The read the card shows its state from, and what it answers. */
  read: string;
  reads: unknown;
  extra?: Record<string, unknown>;
  /** The gated write, and what the REPLAYED request answers. */
  write: string;
  replay: unknown;
  /** Edit, then open the confirmation. */
  start: () => Promise<void>;
  said?: string | RegExp;
}

const org = { orgId: 'org-1', readOnly: false };
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();

const account = {
  id: 'sa-1', organizationId: 'org-1', name: 'ci-deploy', description: null, roles: [], permissions: [], tokenBudget: -1,
  usage: { exchanges: 0, resetAt: inDays(1) }, disabled: false, createdBy: null, createdByEmail: null, createdAt: inDays(-1),
  lastUsedAt: null, keys: [], seatsConsumed: 0,
};

const CASES: Case[] = [
  {
    name: 'password policy',
    ui: <PasswordPolicySettings {...org} />,
    read: 'getPasswordPolicy',
    reads: ok({ minLength: 8, own: null, platformMinLength: 8, maxLength: 128 }),
    write: 'updatePasswordPolicy',
    replay: ok({ minLength: 14, own: 14, platformMinLength: 8, maxLength: 128 }, 'Password policy saved'),
    start: async () => {
      fireEvent.change(await screen.findByLabelText('Minimum length (characters)'), { target: { value: '14' } });
      await click('Save');
    },
    said: 'Password policy saved',
  },
  {
    name: 'two-factor policy',
    ui: <MfaPolicySettings {...org} />,
    read: 'getMfaPolicy',
    reads: ok({ requireMfa: false, own: { requireMfa: false, requiredFrom: null }, requiredFrom: null, enforced: false, enrolment: { enrolled: 1, total: 1, declined: 0 } }),
    write: 'updateMfaPolicy',
    replay: ok({ requireMfa: true }, 'Two-factor policy saved'),
    start: async () => {
      fireEvent.click((await screen.findAllByRole('switch'))[0]!);
      await click('Save');
    },
    said: 'Two-factor policy saved',
  },
  {
    name: 'impersonation policy',
    ui: <ImpersonationPolicySettings {...org} />,
    read: 'getImpersonationPolicy',
    reads: ok({ policy: 'consent', allowSelfApproval: true, own: { policy: 'consent', allowSelfApproval: true }, resolved: true }),
    write: 'updateImpersonationPolicy',
    replay: ok({ policy: 'open', allowSelfApproval: true, own: { policy: 'open', allowSelfApproval: true }, resolved: true }),
    start: async () => { await click(/^open/i, 'radio'); await click('Save'); },
  },
  {
    name: 'SSO disconnect',
    ui: <SsoDisconnect {...org} config={{ protocol: 'oidc', provider: 'google', enabled: true } as never} onDisconnected={onDisconnected} />,
    read: 'none',
    reads: ok({}),
    write: 'deleteOwnOrgIdpConfig',
    replay: ok({}),
    start: () => click(/disconnect/i),
    said: 'SSO disconnected',
  },
  {
    name: 'sign out one device',
    ui: <SessionsSection readOnly={false} />,
    read: 'listSessions',
    reads: ok({
      sessions: [],
      machineSessions: [{
        id: 's1', kind: 'machine', createdAt: inDays(-2), lastUsedAt: inDays(-1), signedInAt: inDays(-2), userAgent: 'CLI', lastIp: null, scope: null, amr: ['pwd'], current: false,
      }],
    }),
    write: 'revokeSession',
    replay: ok({ revoked: true }),
    start: () => click('Stop renewal'),
    said: 'Credential will no longer renew',
  },
  {
    name: 'organization AI switch',
    ui: <AIProviderConfig canEdit />,
    read: 'getOrgAIConfig',
    reads: ok({ providers: {}, aiEnabled: true }),
    write: 'updateOrgAIConfig',
    replay: ok({ providers: {}, aiEnabled: false }),
    start: () => click(/ai features/i, 'switch'),
  },
  {
    name: 'toolchain default',
    ui: <PipelineToolchainSettings canEdit readOnly={false} />,
    read: 'getToolchainOrgDefault',
    reads: ok({
      effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.4.1', setAt: inDays(-1), setBy: null, reason: null },
      inheritedFrom: null, canary: { member: false, releaseVersion: null, effective: false }, platformDefault: '1.4.2',
      counts: { pipelines: 1, pinned: 0, behind: 0 }, pinnedReleases: [],
    }),
    extra: { getToolchainEligible: ok({ releases: [], retiredInUse: [] }), getToolchainOrgDefaultHistory: ok({ history: [] }) },
    write: 'clearToolchainOrgDefault',
    replay: ok({}),
    start: async () => { await click(/follow platform default/i, 'radio'); await click(/^save/i); },
    said: 'Now following the platform default',
  },
  {
    name: 'service account disable',
    ui: <ServiceAccountsSection {...org} />,
    read: 'listServiceAccounts',
    reads: ok({ serviceAccounts: [account], billing: null }),
    extra: { getOrganizationRoles: ok({ roles: [] }) },
    write: 'updateServiceAccount',
    replay: ok({ serviceAccount: { ...account, disabled: true } }),
    start: () => click(/^disable/i),
    said: 'Service account disabled',
  },
  {
    name: 'two-factor off',
    ui: <TotpSection readOnly={false} />,
    read: 'getTotpStatus',
    reads: ok({ totp: { enabled: true, pending: false, activatedAt: inDays(-1), lastUsedAt: null, recoveryCodesRemaining: 10, recoveryCodesTotal: 10, recoveryGeneratedAt: null, lockedUntil: null } }),
    write: 'disableTotp',
    replay: ok({}),
    start: () => click(/turn off/i),
    said: 'Two-factor authentication is off',
  },
  {
    name: 'passkey removal',
    ui: <PasskeySection readOnly={false} />,
    read: 'listPasskeys',
    reads: ok({ passkeys: [{ id: 'pk1', name: 'MacBook Touch ID', createdAt: inDays(-1), lastUsedAt: null, backedUp: true, transports: ['internal'] }] }),
    write: 'deletePasskey',
    replay: ok({}),
    start: () => click(/remove/i),
    said: 'Passkey removed',
  },
];

beforeEach(() => {
  jest.clearAllMocks();
  clearQueryCache();
  api = {};
});

const arrange = (c: Case, replay: Promise<unknown>) => {
  api = { [c.read]: jest.fn<AnyFn>().mockResolvedValue(c.reads), [c.write]: jest.fn<AnyFn>().mockRejectedValue(handedOver(replay)) };
  for (const [k, v] of Object.entries(c.extra ?? {})) api[k] = jest.fn<AnyFn>().mockResolvedValue(v);
};

describe('a settings write the global step-up dialog replayed', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s: finishes like a direct save', async (_name, c) => {
    let land!: (v: unknown) => void;
    arrange(c, new Promise((resolve) => { land = resolve; }));
    await act(async () => { render(c.ui); });
    await c.start();
    await click('Confirm step-up');
    expect(api[c.write]).toHaveBeenCalled();

    // The global dialog is up: the refusal is its business, not this card's.
    expect(screen.queryByText('Confirm it is you')).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    const readsBefore = api[c.read]!.mock.calls.length;

    await act(async () => { land(c.replay); });
    if (c.write === 'deleteOwnOrgIdpConfig') {
      expect(onDisconnected).toHaveBeenCalledTimes(1);
    } else if (c.write === 'updateOrgAIConfig') {
      expect(screen.getByRole('switch', { name: /ai features/i })).toHaveAttribute('aria-checked', 'false');
    } else if (c.write === 'updateImpersonationPolicy') {
      expect(toast.success).toHaveBeenCalledTimes(1);
    } else {
      await waitFor(() => expect(api[c.read]!.mock.calls.length).toBeGreaterThan(readsBefore));
    }
    if (c.said) expect(toast.success).toHaveBeenCalledWith(c.said);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a policy save says it did not happen when that dialog is dismissed', async () => {
    const c = CASES[0]!;
    let refuse!: (e: unknown) => void;
    arrange(c, new Promise((_resolve, reject) => { refuse = reject; }));
    await act(async () => { render(c.ui); });
    await c.start();
    await click('Confirm step-up');
    expect(screen.queryByText('Confirm it is you')).not.toBeInTheDocument();
    await act(async () => { refuse(new StepUpRequiredError('Confirm it is you', 'STEP_UP_REQUIRED')); });
    expect(await screen.findByText('Confirm it is you')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('SCIM: the replayed account creation carries on to the key, with its own confirmation', async () => {
    api = {
      listServiceAccounts: jest.fn<AnyFn>().mockResolvedValue(ok({ serviceAccounts: [], billing: null })),
      createServiceAccount: jest.fn<AnyFn>().mockRejectedValue(handedOver(Promise.resolve(ok({ serviceAccount: { ...account, id: 'sa-scim', name: 'scim-provisioning' } })))),
      createServiceAccountKey: jest.fn<AnyFn>().mockResolvedValue(ok({ key: ['pb', 'sa', 'x'].join('_') })),
    };
    await act(async () => { render(<ScimProvisioning {...org} />); });
    await click(/issue a scim key/i);
    await click('Confirm step-up');
    await click('Confirm step-up');
    expect(api.createServiceAccountKey).toHaveBeenCalledWith('org-1', 'sa-scim', expect.objectContaining({ scope: 'scim' }), 'tok');
    expect(toast.error).not.toHaveBeenCalled();
  });
});
