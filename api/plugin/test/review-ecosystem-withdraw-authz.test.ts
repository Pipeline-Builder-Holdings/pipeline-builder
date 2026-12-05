// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A publisher withdraws only the requests IT submitted. The platform files
 * requests against a publisher too — the private advisory drafts the CVE
 * rescan, a security review report or a moderator opens on its listings, and
 * the system org's two-person `moderation` actions — and those carry the
 * publisher's id. Owning the publisher id used to be enough to withdraw them,
 * so a publisher could discard a security advisory about its own plugin before
 * the system org ever published it.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

import { DIGEST_A, SYSTEM_ORG, moderator, pluginRow, seedPublishers, setupEcosystemHarness, tenant, wireEcosystemHarness } from './helpers/ecosystem-harness.js';

const h = setupEcosystemHarness();
const advisories = await import('../src/services/ecosystem/advisories.js');
const requestsSvc = await import('../src/services/ecosystem/requests.js');
await wireEcosystemHarness(h);

const { db } = h;

beforeEach(() => {
  db.reset();
});

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (err) {
    return (err as { code?: string }).code;
  }
}

function seedLint() {
  const { acme } = seedPublishers(db);
  const listing = db.seed('plugin_listings', { publisherId: acme.id, name: 'lint', summary: 'Lints', latestVersion: '1.1.0' });
  const versions = ['1.0.0', '1.1.0'].map((version) => db.seed('plugin_listing_versions', {
    listingId: listing.id, version, imageDigest: DIGEST_A, imageRepository: 'public/acme/lint', publishedBy: 'system', vulnCritical: 0, vulnHigh: 0, scannedAt: new Date(),
  }));
  return { acme, listing, versions };
}

const ADVISORY = { affectedRange: '>=1.0.0 <1.2.0', severity: 'high', summary: 'Token exfiltration' };

describe('withdraw: only what the publisher submitted', () => {
  it('refuses a CVE-rescan advisory draft on the publisher\'s own listing; the draft stays a draft', async () => {
    const { versions } = seedLint();
    const draft = await advisories.openRescanDraft({ listingVersion: versions[1] as any, findings: [{ id: 'CVE-2026-1', severity: 'critical', packageName: 'openssl', packageVersion: '3.0.0' }] });
    const req = db.tables.plugin_publish_requests!.find((r) => r.kind === 'advisory')!;
    expect(await code(requestsSvc.withdraw(tenant() as any, req.id as string))).toBe('INSUFFICIENT_PERMISSIONS');
    expect(req.status).toBe('pending');
    expect(db.tables.plugin_advisories!.find((a) => a.id === draft!.id)).toMatchObject({ state: 'draft' });
  });

  it('refuses a moderator\'s advisory draft', async () => {
    const { listing } = seedLint();
    const out = await advisories.createModeratorDraft(moderator() as any, { listingId: listing.id, affectedRange: '1.0.0', severity: 'medium', summary: 'Weak default' });
    expect(await code(requestsSvc.withdraw(tenant() as any, out.request.id))).toBe('INSUFFICIENT_PERMISSIONS');
    expect(db.tables.plugin_advisories![0]).toMatchObject({ state: 'draft' });
  });

  it('refuses a system-org moderation action filed against the publisher', async () => {
    const { acme } = seedLint();
    const req = db.seed('plugin_publish_requests', {
      publisherId: acme.id,
      kind: 'moderation',
      status: 'pending_second_approval',
      firstApprovedBy: 'u-mod',
      submittedBy: 'u-mod',
      submittedOrgId: SYSTEM_ORG,
      payload: { name: `unsuspend_publisher:${acme.id}`, action: 'unsuspend_publisher', submitter: { principalType: 'user' } },
    });
    expect(await code(requestsSvc.withdraw(tenant() as any, req.id as string))).toBe('INSUFFICIENT_PERMISSIONS');
    expect(req.status).toBe('pending_second_approval');
  });

  it('still lets the publisher withdraw its own advisory draft', async () => {
    const { listing } = seedLint();
    const out = await requestsSvc.submit(tenant() as any, { kind: 'advisory', listingId: listing.id, advisory: ADVISORY });
    const w = await requestsSvc.withdraw(tenant() as any, out.request.id);
    expect(w.status).toBe('withdrawn');
    expect(db.tables.plugin_advisories![0]).toMatchObject({ state: 'withdrawn' });
  });
});

describe('securityFixAdvisoryId on a new listing', () => {
  it('is refused: a new listing has no advisory, so another listing\'s advisory cannot buy the security lane', async () => {
    const { acme, listing } = seedLint();
    const other = db.seed('plugin_advisories', { listingId: listing.id, publisherId: acme.id, state: 'published' });
    const fresh = db.seed('plugins', pluginRow({ name: 'fresh', version: '1.0.0' }));
    expect(await code(requestsSvc.submit(tenant() as any, { kind: 'new_listing', pluginId: fresh.id, securityFixAdvisoryId: other.id }))).toBe('VALIDATION_ERROR');
    expect((db.tables.plugin_publish_requests ?? []).filter((r) => r.kind === 'new_listing')).toHaveLength(0);
  });
});
