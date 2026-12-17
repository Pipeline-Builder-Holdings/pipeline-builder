// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The signed Ask proposal token: ask-agent signs who, what kind, which route and
 * entity, and when, with its OWN service key; every proposable route verifies it
 * before the write and records the draft id it names.
 *
 * Each refusal is asserted on its own (forged, expired, another user, another
 * org, another route, another entity, no token), because each is a different way
 * to claim an AI drafted a change it did not. The token must also be useless as
 * a credential (401 as a bearer), and a refusal must never move the
 * service-token verify counter the critical cross-service-forgery alert reads.
 */

import type { AddressInfo } from 'net';
import { jest, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import jwt from 'jsonwebtoken';
import { ASK_PROVENANCE_REFUSED_COUNTER, proposable, withProposalProvenance } from '../src/middleware/ask-provenance.js';
import { requireAuth } from '../src/middleware/auth.js';
import { verifyServicePrincipal } from '../src/middleware/service-tokens.js';
import {
  ASK_PROPOSAL_SIGNER,
  ASK_PROPOSAL_TTL_MS,
  signAskProposalToken,
  verifyAskProposalToken,
  type AskProposalGrant,
} from '../src/services/ask-proposal-token.js';
import { installTestServiceKeys, type TestServiceKeysHandle } from '../src/testing/service-tokens.js';
import { AI_DRAFT_ID_TTL_MS } from '../src/types/ai-catalog.js';
import {
  ASK_AGENT_PROPOSER,
  ASK_PROPOSAL_COMMIT_ROUTES,
  ASK_PROPOSAL_TOKEN_HEADER,
  ASK_PROPOSED_BY_HEADER,
  ORG_SETTING_PROPOSAL_ALLOWLIST,
  askProposalRouteKey,
  type AskProposalKind,
} from '../src/types/ask-proposals.js';
import { resetCounterEmitter, setCounterEmitter } from '../src/utils/metric-emitter.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

let keys: TestServiceKeysHandle;
const counted: Array<{ name: string; labels: Record<string, string> }> = [];

beforeAll(() => { keys = installTestServiceKeys(['ask-agent', 'billing']); });
afterAll(() => { keys.uninstall(); });
beforeEach(() => {
  counted.length = 0;
  setCounterEmitter((name, labels = {}) => { counted.push({ name, labels }); });
});
afterEach(() => { resetCounterEmitter(); });

const EDIT: AskProposalGrant = {
  kind: 'pipeline-edit', org: 'org-1', uid: 'u-1', routes: ['PUT /pipelines/:id'], entityId: 'p-1', draftId: 'd-1',
};
const AS_EDIT = { method: 'PUT', route: '/pipelines/:id', org: 'org-1', uid: 'u-1', params: { id: 'p-1' } };

/** Sign as ask-agent would (the process must BE ask-agent to hold its key). */
function mint(grant: AskProposalGrant = EDIT): string {
  keys.becomeService('ask-agent');
  return signAskProposalToken(grant);
}

/** A token minted just past its lifetime ago: expired now. */
function mintExpired(grant: AskProposalGrant = EDIT): string {
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() - ASK_PROPOSAL_TTL_MS - 60_000);
  try { return mint(grant); } finally { now.mockRestore(); }
}

describe('the kind → route table', () => {
  const kinds = Object.keys(ASK_PROPOSAL_COMMIT_ROUTES) as AskProposalKind[];

  it('names at least one route for every kind, in the four services that commit proposals', () => {
    for (const kind of kinds) expect([kind, ASK_PROPOSAL_COMMIT_ROUTES[kind].length > 0]).toEqual([kind, true]);
    const services = new Set(kinds.flatMap((k) => ASK_PROPOSAL_COMMIT_ROUTES[k].map((r) => r.service)));
    expect([...services].sort()).toEqual(['compliance', 'pipeline', 'plugin', 'reporting']);
  });

  it('declares the entity parameter exactly where the route has one', () => {
    for (const row of kinds.flatMap((k) => ASK_PROPOSAL_COMMIT_ROUTES[k])) {
      expect([row.route, row.entityParam]).toEqual([row.route, row.route.includes('/:id') ? 'id' : undefined]);
    }
  });

  it('commits org settings to exactly the routes the allowlist names', () => {
    const fromAllowlist = new Set(ORG_SETTING_PROPOSAL_ALLOWLIST.map((s) => askProposalRouteKey(s.api.method, s.api.path)));
    const fromTable = new Set(ASK_PROPOSAL_COMMIT_ROUTES['org-settings-edit'].map((r) => askProposalRouteKey(r.method, r.route)));
    expect([...fromTable].sort()).toEqual([...fromAllowlist].sort());
  });

  it('lists 14 routes (the 13 that mounted the gate, less bulk create, plus the install PATCH and the report edit), each once', () => {
    const all = kinds.flatMap((k) => ASK_PROPOSAL_COMMIT_ROUTES[k].map((r) => askProposalRouteKey(r.method, r.route)));
    expect(all).toHaveLength(14);
    expect(new Set(all).size).toBe(14);
  });
});

describe('signAskProposalToken', () => {
  it('lives as long as the draft id it carries, and is signed as ask-agent', () => {
    expect(ASK_PROPOSAL_TTL_MS).toBe(AI_DRAFT_ID_TTL_MS);
    const claims = jwt.decode(mint()) as Record<string, unknown>;
    expect(claims).toMatchObject({ type: 'ask_proposal', kind: 'pipeline-edit', org: 'org-1', uid: 'u-1', entityId: 'p-1', draftId: 'd-1', sub: `service:${ASK_PROPOSAL_SIGNER}` });
    expect((claims.exp as number) - (claims.iat as number)).toBe(ASK_PROPOSAL_TTL_MS / 1000);
    // Not an identity: nothing a bearer chain could mistake for a principal.
    expect(claims).not.toHaveProperty('principalType');
    expect(claims).not.toHaveProperty('token_use');
  });

  it('refuses to sign from any process but ask-agent', () => {
    keys.becomeService('billing');
    expect(() => signAskProposalToken(EDIT)).toThrow(/cannot mint a token for 'ask-agent'/);
  });
});

describe('verifyAskProposalToken', () => {
  const verify = (token: string, over: Partial<typeof AS_EDIT> = {}) => verifyAskProposalToken(token, { ...AS_EDIT, ...over });
  const reason = (v: ReturnType<typeof verifyAskProposalToken>) => (v.ok ? 'ok' : v.reason);

  it('accepts the token for its own user, org, route and entity', () => {
    const v = verify(mint());
    expect(v).toEqual({ ok: true, grant: EDIT });
  });

  it('is reusable within its lifetime (org settings apply up to three surfaces, and retries)', () => {
    const token = mint();
    expect(reason(verify(token))).toBe('ok');
    expect(reason(verify(token))).toBe('ok');
  });

  it('refuses a FORGED token: another service\'s key, or a tampered signature', () => {
    const otherSigner = keys.signAs('billing', ASK_PROPOSAL_SIGNER, { ...EDIT, type: 'ask_proposal', principalType: undefined, token_use: undefined });
    expect(reason(verify(otherSigner))).toBe('wrong_signer');
    const token = mint();
    const tampered = `${token.slice(0, token.lastIndexOf('.'))}.${'A'.repeat(86)}`;
    expect(reason(verify(tampered))).toBe('bad_signature');
    // Claims rewritten under the original signature.
    const [h, , s] = token.split('.');
    const body = Buffer.from(JSON.stringify({ ...jwt.decode(token) as object, uid: 'u-2' })).toString('base64url');
    expect(reason(verify(`${h}.${body}.${s}`, { uid: 'u-2' }))).toBe('bad_signature');
  });

  it('refuses an EXPIRED token', () => {
    expect(reason(verify(mintExpired()))).toBe('expired');
  });

  it('refuses it for ANOTHER user, ANOTHER org, ANOTHER route and ANOTHER entity', () => {
    const token = mint();
    expect(reason(verify(token, { uid: 'u-2' }))).toBe('mismatch');
    expect(reason(verify(token, { org: 'org-2' }))).toBe('mismatch');
    expect(reason(verify(token, { route: '/plugins/:id' }))).toBe('mismatch');
    expect(reason(verify(token, { method: 'POST', route: '/pipelines' }))).toBe('mismatch');
    expect(reason(verify(token, { params: { id: 'p-2' } }))).toBe('mismatch');
  });

  it('refuses a route its kind does not commit to, even when the token names it', () => {
    const token = mint({ ...EDIT, routes: ['PUT /plugins/:id'] });
    expect(reason(verify(token, { route: '/plugins/:id' }))).toBe('mismatch');
  });

  it('refuses garbage and an ordinary service token', () => {
    expect(reason(verify('not-a-token'))).toBe('malformed');
    expect(reason(verify(keys.sign('ask-agent', { organizationId: 'org-1' })))).toBe('malformed');
  });

  it('never touches service_token_verify_total, so the forgery alert cannot fire on a stale draft', () => {
    verify(mint());
    verify(keys.signAs('billing', ASK_PROPOSAL_SIGNER, { ...EDIT, type: 'ask_proposal' }));
    verify('x.y.z');
    verify(mintExpired());
    verify(mint(), { uid: 'u-2' });
    expect(counted.filter((c) => c.name === 'service_token_verify_total')).toEqual([]);
  });
});

describe('a proposal token is not a credential', () => {
  let server: import('http').Server;
  let base: string;

  beforeAll(async () => {
    const app = express();
    app.get('/plain', requireAuth, (_req, res) => { res.json({ ok: true }); });
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

  it('answers 401 when presented as a bearer token', async () => {
    const token = mint();
    keys.becomeService('billing');
    const res = await fetch(`${base}/plain`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
  });

  it('is not a service principal to the pre-auth check', () => {
    const token = mint();
    keys.becomeService('billing');
    expect(verifyServicePrincipal({ headers: { authorization: `Bearer ${token}` } } as Request)).toBe(false);
  });
});

describe('proposable, on a real route', () => {
  let server: import('http').Server;
  let base: string;
  let recorded: Record<string, unknown> | undefined;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    // Stands in for requireAuth: the verified user the gate binds the token to.
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.user = { sub: String(req.headers['x-test-user'] ?? 'u-1'), organizationId: 'Org-1', principalType: 'user' } as any;
      next();
    });
    const router = Router();
    router.put('/:id', proposable, (req, res) => {
      recorded = withProposalProvenance(req.headers, { fields: ['name'] });
      res.json({ ok: true });
    });
    router.post('/', proposable, (req, res) => {
      recorded = withProposalProvenance(req.headers, {});
      res.json({ ok: true });
    });
    app.use('/pipelines', router);
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });
  beforeEach(() => { recorded = undefined; });

  async function send(path: string, method: string, headers: Record<string, string>): Promise<{ status: number; body: any }> {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
    return { status: res.status, body: await res.json() };
  }
  const agent = (token?: string): Record<string, string> => ({
    [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER,
    ...(token ? { [ASK_PROPOSAL_TOKEN_HEADER]: token } : {}),
  });

  it('records proposedBy AND the proposal id (the draft id) on a verified apply', async () => {
    const out = await send('/pipelines/p-1', 'PUT', agent(mint()));
    expect(out.status).toBe(200);
    expect(recorded).toEqual({ fields: ['name'], proposedBy: 'ask-agent', proposalId: 'd-1' });
  });

  it('binds the org the handler uses (normalized) and the route pattern Express matched', async () => {
    const create = mint({ kind: 'pipeline', org: 'org-1', uid: 'u-1', routes: ['POST /pipelines'], draftId: 'd-2' });
    expect((await send('/pipelines', 'POST', agent(create))).status).toBe(200);
    expect(recorded).toEqual({ proposedBy: 'ask-agent', proposalId: 'd-2' });
  });

  it('an ordinary request records no proposer at all', async () => {
    expect((await send('/pipelines/p-1', 'PUT', {})).status).toBe(200);
    expect(recorded).toEqual({ fields: ['name'] });
  });

  it('the header WITHOUT a token is 400 PROPOSAL_UNVERIFIED, before the handler', async () => {
    const out = await send('/pipelines/p-1', 'PUT', agent());
    expect([out.status, out.body.code]).toEqual([400, 'PROPOSAL_UNVERIFIED']);
    expect(recorded).toBeUndefined();
    expect(counted).toContainEqual({ name: ASK_PROVENANCE_REFUSED_COUNTER, labels: { method: 'PUT', reason: 'missing' } });
  });

  it('a token WITHOUT the header is refused too: it asserts nothing on its own', async () => {
    const out = await send('/pipelines/p-1', 'PUT', { [ASK_PROPOSAL_TOKEN_HEADER]: mint() });
    expect([out.status, out.body.code]).toEqual([400, 'PROPOSAL_UNVERIFIED']);
    expect(recorded).toBeUndefined();
  });

  it('another user, another entity and a forged token are each 400 PROPOSAL_UNVERIFIED', async () => {
    const token = mint();
    for (const [path, headers] of [
      ['/pipelines/p-1', { ...agent(token), 'x-test-user': 'u-2' }],
      ['/pipelines/p-2', agent(token)],
      ['/pipelines/p-1', agent(keys.signAs('billing', ASK_PROPOSAL_SIGNER, { ...EDIT, type: 'ask_proposal' }))],
    ] as Array<[string, Record<string, string>]>) {
      const out = await send(path, 'PUT', headers);
      expect([path, out.status, out.body.code]).toEqual([path, 400, 'PROPOSAL_UNVERIFIED']);
    }
    expect(recorded).toBeUndefined();
    expect(counted.filter((c) => c.name === ASK_PROVENANCE_REFUSED_COUNTER).map((c) => c.labels.reason))
      .toEqual(['mismatch', 'mismatch', 'wrong_signer']);
  });

  it('an expired draft is 400 PROPOSAL_EXPIRED, so the card can say so', async () => {
    const out = await send('/pipelines/p-1', 'PUT', agent(mintExpired()));
    expect([out.status, out.body.code, out.body.message]).toEqual([400, 'PROPOSAL_EXPIRED', 'This draft expired; ask again.']);
    expect(counted).toContainEqual({ name: ASK_PROVENANCE_REFUSED_COUNTER, labels: { method: 'PUT', reason: 'expired' } });
  });

  it('counts every refusal on one label set, the foreign proposer included', async () => {
    await send('/pipelines/p-1', 'PUT', { [ASK_PROPOSED_BY_HEADER]: 'the-admin' });
    await send('/pipelines/p-1', 'PUT', agent());
    const keySets = counted.filter((c) => c.name === ASK_PROVENANCE_REFUSED_COUNTER).map((c) => Object.keys(c.labels).sort().join(','));
    expect(new Set(keySets)).toEqual(new Set(['method,reason']));
    expect(counted).toContainEqual({ name: ASK_PROVENANCE_REFUSED_COUNTER, labels: { method: 'PUT', reason: 'foreign_proposer' } });
  });
});

/**
 * Every row of the commit table, mounted the way the services mount it (a prefix
 * router plus the route's own path): the draft's own token passes, and a token
 * for another kind, entity, org or user is refused. Each service's
 * route-coverage test proves its real mounts ARE these rows.
 */
describe.each(
  (Object.entries(ASK_PROPOSAL_COMMIT_ROUTES) as Array<[AskProposalKind, ReadonlyArray<{ method: string; route: string; entityParam?: 'id' }>]>)
    .flatMap(([kind, rows]) => rows.map((row) => ({ kind, ...row }))),
)('$method $route ($kind)', ({ kind, method, route, entityParam }) => {
  let server: import('http').Server;
  let base: string;
  const prefix = `/${route.split('/')[1]}`;
  const own = (over: Partial<AskProposalGrant> = {}): AskProposalGrant => ({
    kind, org: 'org-1', uid: 'u-1', routes: [askProposalRouteKey(method, route)], ...(entityParam ? { entityId: 'e-1' } : {}), draftId: 'd-9', ...over,
  });
  const otherKind = (Object.keys(ASK_PROPOSAL_COMMIT_ROUTES) as AskProposalKind[]).find((k) => k !== kind)!;
  const url = route.replace(':id', 'e-1');

  beforeAll(async () => {
    const app = express();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.user = { sub: 'u-1', organizationId: 'org-1', principalType: 'user' } as any;
      next();
    });
    const router = Router();
    (router as any)[method.toLowerCase()](route.slice(prefix.length) || '/', proposable, (req: Request, res: Response) => {
      res.json(withProposalProvenance(req.headers));
    });
    app.use(prefix, router);
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

  const apply = async (grant: AskProposalGrant, path = url) => {
    const res = await fetch(`${base}${path}`, { method, headers: { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: mint(grant) } });
    return { status: res.status, body: await res.json() as any };
  };

  it('accepts the draft\'s own token and records its proposal id', async () => {
    expect(await apply(own())).toEqual({ status: 200, body: { proposedBy: 'ask-agent', proposalId: 'd-9' } });
  });

  it('refuses a token for another kind, org or user', async () => {
    for (const grant of [own({ kind: otherKind }), own({ org: 'org-2' }), own({ uid: 'u-2' })]) {
      expect((await apply(grant)).body.code).toBe('PROPOSAL_UNVERIFIED');
    }
  });

  it('refuses a token for another entity', async () => {
    if (entityParam) {
      expect((await apply(own({ entityId: 'e-2' }))).body.code).toBe('PROPOSAL_UNVERIFIED');
    } else {
      expect((await apply(own({ entityId: 'e-1' }))).body.code).toBe('PROPOSAL_UNVERIFIED');
    }
  });
});
