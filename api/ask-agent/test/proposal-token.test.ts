// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What ask-agent signs into a proposal token, per kind: the routes the draft
 * commits through (the draft's own `commit`, org settings' per-surface
 * requests, or the kind's one create route), the entity for an `:id` route, and
 * the draft id. A draft whose target is not in api-core's commit table gets no
 * token: the route would refuse it anyway, and a token naming a route the table
 * does not know is a bug to surface, not to sign.
 */

import { describe, it, expect } from '@jest/globals';
import { ASK_PROPOSAL_COMMIT_ROUTES, askProposalRouteKey, verifyAskProposalToken } from '@pipeline-builder/api-core';
import { proposalTokenFor } from '../src/services/proposal-token.js';
import { commitTargetFor } from '../src/services/proposals.js';

const PIPELINE_EDIT = commitTargetFor('pipeline-edit', 'PUT', 'pipelines:write');
const WHO = { orgId: 'org-1', userId: 'u-1', draftId: 'd-1' };
/** The token's payload, decoded without verifying (the verify cases call the real verifier). */
const claims = (token: string | undefined): Record<string, unknown> | null =>
  (token ? JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown> : null);

describe('proposalTokenFor', () => {
  it('signs an edit for its own commit route and entity, verifiable for exactly that request', () => {
    const token = proposalTokenFor({ kind: 'pipeline-edit', id: 'p-1', commit: PIPELINE_EDIT }, WHO);
    expect(claims(token)).toMatchObject({ kind: 'pipeline-edit', org: 'org-1', uid: 'u-1', routes: ['PUT /pipelines/:id'], entityId: 'p-1', draftId: 'd-1' });
    expect(verifyAskProposalToken(token!, { method: 'PUT', route: '/pipelines/:id', org: 'org-1', uid: 'u-1', params: { id: 'p-1' } }).ok).toBe(true);
  });

  it('signs a create for the kind\'s one create route, with no entity', () => {
    for (const kind of ['pipeline', 'plugin', 'template', 'report'] as const) {
      const route = ASK_PROPOSAL_COMMIT_ROUTES[kind][0]!;
      expect(claims(proposalTokenFor({ kind }, WHO))).toMatchObject({ kind, routes: [askProposalRouteKey(route.method, route.route)] });
      expect(claims(proposalTokenFor({ kind }, WHO))).not.toHaveProperty('entityId');
    }
  });

  it('binds an install change to the ONE route its draft names (filed or applied)', () => {
    const patch = proposalTokenFor({ kind: 'install-change-request', id: 'i-1', commit: { service: 'plugin', method: 'PATCH', path: '/plugins/installs/:id', permission: 'plugins:install' } }, WHO);
    expect(claims(patch)).toMatchObject({ routes: ['PATCH /plugins/installs/:id'], entityId: 'i-1' });
  });

  it('never falls back to a kind\'s whole table when it has more than one route: an install change naming no commit gets no token', () => {
    // Signing both the queue POST and the direct PATCH would let a draft meant for the
    // approval queue be applied directly under Ask provenance.
    expect(proposalTokenFor({ kind: 'install-change-request', id: 'i-1' }, WHO)).toBeUndefined();
  });

  it('covers every surface an org-settings draft writes, with one token', () => {
    const token = proposalTokenFor({
      kind: 'org-settings-edit',
      id: 'org-1',
      requests: [
        { surface: 'reporting', method: 'PUT', path: '/reports/settings/incidents', permission: 'org_settings:write', body: {} },
        { surface: 'complianceNotifications', method: 'PUT', path: '/compliance/notification-preferences', permission: 'compliance:write', body: {} },
      ],
    }, WHO);
    expect(claims(token)).toMatchObject({ routes: ['PUT /reports/settings/incidents', 'PUT /compliance/notification-preferences'] });
    expect(claims(token)).not.toHaveProperty('entityId');
  });

  it('mints nothing for a target outside the commit table, an entity route without an id, or an unknown kind', () => {
    expect(proposalTokenFor({ kind: 'pipeline-edit', id: 'p-1', commit: { service: 'pipeline', method: 'POST', path: '/pipelines/bulk/create', permission: 'pipelines:write' } }, WHO)).toBeUndefined();
    expect(proposalTokenFor({ kind: 'pipeline-edit', commit: PIPELINE_EDIT }, WHO)).toBeUndefined();
    expect(proposalTokenFor({ kind: 'org-settings-edit', requests: [] }, WHO)).toBeUndefined();
    expect(proposalTokenFor({ kind: 'nope' }, WHO)).toBeUndefined();
    expect(proposalTokenFor(undefined, WHO)).toBeUndefined();
  });
});
