// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * DB-free unit coverage for the Mongoose models: schema defaults, document
 * methods and validate/save hooks, exercised on in-memory documents.
 */
import { jest, describe, it, expect } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';

jest.unstable_mockModule('../src/config/index.js', () => mockConfig({
  auth: { passwordMinLength: 8, passwordSaltRounds: 4 },
  invitation: { expirationDays: 7 },
}));

const { DEFAULT_TIER, PLAN_TIERS } = await import('@pipeline-builder/api-core');
const { Types } = await import('mongoose');
const { default: Organization } = await import('../src/models/organization.js');
const { default: Invitation } = await import('../src/models/invitation.js');
const { generateInvitationToken, hashInvitationToken } = await import('../src/utils/invitation-token.js');
const { createHash } = await import('crypto');
const { default: User } = await import('../src/models/user.js');

type Hooked = { schema: { s: { hooks: { execPre: (name: string, ctx: unknown, args: unknown[]) => Promise<void> } } } };
const runPre = (model: unknown, hook: string, doc: unknown) =>
  (model as Hooked).schema.s.hooks.execPre(hook, doc, []);

/** Stub `Model.find(...).select(...).lean()` to resolve the given rows. */
function stubFind(rows: Array<{ slug: string }>) {
  const lean = jest.fn(async () => rows);
  const select = jest.fn(() => ({ lean }));
  return jest.spyOn(Organization, 'find').mockReturnValue({ select } as never);
}

describe('Organization model', () => {
  it('fills every quota limit and usage default from the default tier', () => {
    const org = new Organization({ name: 'Acme Corp' });
    const limits = PLAN_TIERS[DEFAULT_TIER].limits as unknown as Record<string, number>;
    const quotas = (org.toObject() as unknown as { quotas: Record<string, number> }).quotas;
    for (const key of Object.keys(quotas)) {
      if (key in limits) expect(quotas[key]).toBe(limits[key]);
    }
    const usage = (org.toObject() as unknown as { usage: Record<string, { used: number; resetAt: Date }> }).usage;
    for (const entry of Object.values(usage)) {
      expect(entry.used).toBe(0);
      expect(entry.resetAt).toBeInstanceOf(Date);
    }
    expect(org._id).toBeInstanceOf(Types.ObjectId);
  });

  it('derives a slug from the name on validate', async () => {
    const find = stubFind([]);
    const org = new Organization({ name: 'Acme Corp' });
    await org.validate().catch(() => undefined);
    expect(find).toHaveBeenCalled();
    expect(org.slug).toBe('acmecorp');
  });

  it('picks the next free slug when the base collides', async () => {
    stubFind([{ slug: 'acmecorp' }]);
    const org = new Organization({ name: 'Acme Corp' });
    await org.validate().catch(() => undefined);
    expect(org.slug).toBe('acmecorp2');
  });

  it('keeps an explicitly set slug', async () => {
    const find = stubFind([]);
    const org = new Organization({ name: 'Acme Corp', slug: 'custom' });
    await org.validate().catch(() => undefined);
    expect(find).not.toHaveBeenCalled();
    expect(org.slug).toBe('custom');
  });
});

describe('Invitation model', () => {
  const base = () => ({
    email: 'a@example.com',
    organizationId: new Types.ObjectId(),
    invitedBy: new Types.ObjectId(),
    role: 'member',
  });

  // The invitation token is a bearer credential: only its SHA-256 is stored,
  // and the plaintext exists only in the emailed link.
  it('stores only a token hash — the schema has no plaintext token path', () => {
    expect(Invitation.schema.path('tokenHash')).toBeDefined();
    expect(Invitation.schema.path('token')).toBeUndefined();
  });

  it('requires a token hash; validate defaults only the expiry', async () => {
    const inv = new Invitation(base());
    const err = await inv.validate().then(() => undefined, (e: any) => e);
    expect(err?.errors?.tokenHash).toBeDefined();
    const days = (inv.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
  });

  it('keeps a pre-set token hash and expiry', async () => {
    const expiresAt = new Date(Date.now() + 1000);
    const { tokenHash } = generateInvitationToken();
    const inv = new Invitation({ ...base(), tokenHash, expiresAt });
    await inv.validate();
    expect(inv.tokenHash).toBe(tokenHash);
    expect(inv.expiresAt).toEqual(expiresAt);
  });

  it('generateInvitationToken: a 64-hex token whose SHA-256 is the stored hash', () => {
    const { token, tokenHash } = generateInvitationToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hashInvitationToken(token)).toBe(tokenHash);
    expect(tokenHash).not.toBe(token);
  });

  it('isExpired / isValid track status and expiry', () => {
    const future = new Date(Date.now() + 60_000);
    const past = new Date(Date.now() - 60_000);
    expect(new Invitation({ ...base(), expiresAt: future }).isExpired()).toBe(false);
    expect(new Invitation({ ...base(), expiresAt: past }).isExpired()).toBe(true);
    expect(new Invitation({ ...base(), expiresAt: future }).isValid()).toBe(true);
    expect(new Invitation({ ...base(), expiresAt: past }).isValid()).toBe(false);
    expect(new Invitation({ ...base(), expiresAt: future, status: 'accepted' }).isValid()).toBe(false);
  });

  it('canAcceptViaOAuth honours type and provider allow-list', () => {
    const expiresAt = new Date(Date.now() + 60_000);
    expect(new Invitation({ ...base(), expiresAt }).canAcceptViaOAuth('github')).toBe(true);
    expect(new Invitation({ ...base(), expiresAt, invitationType: 'email' }).canAcceptViaOAuth('github')).toBe(false);
    const limited = new Invitation({ ...base(), expiresAt, invitationType: 'oauth', allowedOAuthProviders: ['google'] });
    expect(limited.canAcceptViaOAuth('google')).toBe(true);
    expect(limited.canAcceptViaOAuth('github')).toBe(false);
    expect(new Invitation({ ...base(), expiresAt: new Date(Date.now() - 1) }).canAcceptViaOAuth('github')).toBe(false);
  });

  it('canAcceptViaEmail refuses oauth-only and invalid invitations', () => {
    const expiresAt = new Date(Date.now() + 60_000);
    expect(new Invitation({ ...base(), expiresAt }).canAcceptViaEmail()).toBe(true);
    expect(new Invitation({ ...base(), expiresAt, invitationType: 'oauth' }).canAcceptViaEmail()).toBe(false);
    expect(new Invitation({ ...base(), expiresAt: new Date(Date.now() - 1) }).canAcceptViaEmail()).toBe(false);
  });
});

describe('User model', () => {
  it('hashes a strong password on save and compares it', async () => {
    const user = new User({ email: 'u@example.com', username: 'u1', password: 'Str0ng!Passw0rd' });
    await runPre(User, 'save', user);
    expect(user.password).not.toBe('Str0ng!Passw0rd');
    await expect(user.comparePassword('Str0ng!Passw0rd')).resolves.toBe(true);
    await expect(user.comparePassword('wrong')).resolves.toBe(false);
  });

  it('rejects a too-short password', async () => {
    const user = new User({ email: 'u@example.com', username: 'u1', password: 'Ab1!' });
    await expect(runPre(User, 'save', user)).rejects.toThrow(/at least 8/);
  });

  it('rejects a password that fails a strength rule', async () => {
    const user = new User({ email: 'u@example.com', username: 'u1', password: 'alllowercase' });
    await expect(runPre(User, 'save', user)).rejects.toThrow();
  });

  it('skips hashing when there is no password', async () => {
    const user = new User({ email: 'u@example.com', username: 'u1' });
    await runPre(User, 'save', user);
    expect(user.password).toBeUndefined();
    await expect(user.comparePassword('anything')).resolves.toBe(false);
  });
});

describe('User model — password ceiling', () => {
  it('refuses a password over PASSWORD_MAX_LENGTH, as the API schema does', async () => {
    const { PASSWORD_MAX_LENGTH } = await import('../src/constants/password.js');
    const user = new User({ email: 'u@example.com', username: 'u1', password: `Aa1${'x'.repeat(PASSWORD_MAX_LENGTH)}` });
    await expect(runPre(User, 'save', user)).rejects.toThrow(new RegExp(`at most ${PASSWORD_MAX_LENGTH}`));
  });
});

describe('Organization model — AI provider keys stay out of default projections', () => {
  type Projected = { _applyPaths: () => void; _fields?: Record<string, number> };
  const fieldsOf = (q: unknown) => { (q as Projected)._applyPaths(); return (q as Projected)._fields ?? {}; };

  it('excludes every aiProviderKeys slot from an unprojected read', () => {
    const fields = fieldsOf(Organization.find({}));
    for (const provider of ['anthropic', 'openai', 'google', 'xai', 'amazon-bedrock']) {
      expect(fields[`aiProviderKeys.${provider}`]).toBe(0);
    }
  });

  it('stores the Bedrock region in plaintext beside the keys, in the default projection', () => {
    const paths = (Organization as unknown as { schema: { path: (p: string) => unknown } }).schema;
    expect(paths.path('aiProviderRegions.amazon-bedrock')).toBeDefined();
    expect(fieldsOf(Organization.find({}))['aiProviderRegions.amazon-bedrock']).toBeUndefined();
  });

  it('still returns them to a reader that selects aiProviderKeys explicitly', () => {
    expect(fieldsOf(Organization.find({}).select('aiProviderKeys aiEnabled'))).toEqual({ aiProviderKeys: 1, aiEnabled: 1 });
  });
});

describe('Indexes for the queries the services run', () => {
  type IndexDef = [Record<string, unknown>, Record<string, unknown> | undefined];
  const indexesOf = (model: unknown) =>
    (model as { schema: { indexes: () => IndexDef[] } }).schema.indexes();
  const find = (model: unknown, key: Record<string, unknown>) =>
    indexesOf(model).find(([k]) => JSON.stringify(k) === JSON.stringify(key));

  it('Invitation: at most ONE pending invitation per (org, email)', () => {
    const idx = find(Invitation, { organizationId: 1, email: 1 });
    expect(idx?.[1]).toMatchObject({ unique: true, partialFilterExpression: { status: 'pending' } });
  });

  it('Invitation: the reaper scan (status + expiresAt) is one compound index', () => {
    expect(find(Invitation, { status: 1, expiresAt: 1 })).toBeDefined();
  });

  it('ImpersonationRequest: the reaper scan (status + expiresAt) is indexed', async () => {
    const { default: ImpersonationRequest } = await import('../src/models/impersonation-request.js');
    expect(find(ImpersonationRequest, { status: 1, expiresAt: 1 })).toBeDefined();
  });

  it('PersonalAccessToken: org-scoped reads (export, purge, reporting count) are indexed', async () => {
    const { default: PersonalAccessToken } = await import('../src/models/personal-access-token.js');
    expect(find(PersonalAccessToken, { organizationId: 1 })).toBeDefined();
  });

  it('UserOrganization: SCIM `userName eq` is indexed within the org', async () => {
    const { default: UserOrganization } = await import('../src/models/user-organization.js');
    expect(find(UserOrganization, { 'organizationId': 1, 'scim.userName': 1 })).toBeDefined();
  });
});
