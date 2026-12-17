// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every internal contract's CALLERS can reach it through the mesh.
 *
 * An api-core internal contract (packages/api-core/src/contracts) names the
 * service that serves it and the `callers` its `requireInternalService` gate
 * admits. On the three Istio targets the same call must also clear the mesh,
 * and nothing tied the two together: drop a principal from `<svc>-allow` in
 * istio.yaml, or narrow a `notPrincipals` list in istio-internal-routes.yaml,
 * and the app-side gate still says "allowed" while ztunnel RESETS the
 * connection — a failure no unit test sees and compose never reproduces.
 *
 * For every (target, contract, caller) this suite evaluates the target's
 * AuthorizationPolicies the way Istio does — DENY first, then "some ALLOW
 * matches" whenever an ALLOW selects the workload — on the request the caller
 * really sends (its SPIFFE principal, the contract's method, the contract's
 * path with each `:param` filled in, the Service's targetPort):
 *
 *  - WORKLOAD layer (ztunnel, `selector` policies): the caller's own principal
 *    must be admitted. That is what a non-waypoint Service enforces, and what a
 *    waypoint-attached one falls back to on the documented rollback (remove its
 *    `istio.io/use-waypoint` label).
 *  - For a waypoint-attached Service, additionally: the WAYPOINT layer
 *    (`targetRefs` policies on that Service) must admit the caller, and the
 *    workload layer must admit `sa/pb-waypoint`, the identity the waypoint
 *    re-originates the connection as.
 *
 * Contracts are read from SOURCE (this project depends on `yaml` and the test
 * tooling only), like the sibling suites; the parse is checked for coverage.
 */

import { readdirSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';
import { K8S_TARGETS, read, REPO_ROOT } from '../src/index.js';
import {
  concretePath, evaluate, istioMatch, meshGaps as meshGapsOf, NS, policiesOf, principalOf, topology, waypointPolicies,
  type Doc, type MeshRequest, type Topology,
} from '../src/mesh.js';

/**
 * Callers that are NOT a mesh workload (a bootstrap script, a lambda, a
 * CronJob outside the mesh), with the reason they are exempt. Every contract
 * caller today is a long-running Deployment with its own ServiceAccount, so
 * the list is empty — a new non-mesh caller must be added here deliberately.
 */
const NON_MESH_CALLERS: Readonly<Record<string, string>> = {};

interface Contract { id: string; service: string; method: string; path: string; callers: string[]; file: string }

/** Every `defineInternalEndpoint({ … })` in the api-core contract sources. */
function contracts(): Contract[] {
  const dir = 'packages/api-core/src/contracts';
  const out: Contract[] = [];
  for (const file of readdirSync(join(REPO_ROOT, dir)).filter((f) => f.endsWith('.ts'))) {
    const src = read(`${dir}/${file}`);
    for (const block of src.split(/defineInternalEndpoint\(\{/).slice(1)) {
      const field = (name: string): string => {
        const m = new RegExp(`^\\s+${name}: '([^']+)',$`, 'm').exec(block);
        if (!m) throw new Error(`${file}: a contract has no literal ${name}`);
        return m[1]!;
      };
      const callers = /^\s+callers: \[([^\]]*)\],$/m.exec(block);
      if (!callers) throw new Error(`${file}: contract ${field('id')} has no literal callers list`);
      out.push({
        id: field('id'),
        service: field('service'),
        method: field('method'),
        path: field('path'),
        file,
        callers: [...callers[1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!),
      });
    }
  }
  return out;
}

/** Every way the mesh refuses `caller` on `contract` in this topology ([] = reachable). */
function meshGaps(topo: Topology, contract: Contract, caller: string): string[] {
  return meshGapsOf(topo, { ...contract, label: contract.id }, caller, ' (add it to NON_MESH_CALLERS with a reason if it is not a mesh workload)');
}

function allGaps(target: string, topo = topology(target)): string[] {
  return contracts().flatMap((c) => c.callers
    .filter((caller) => !(caller in NON_MESH_CALLERS))
    .flatMap((caller) => meshGaps(topo, c, caller)));
}

// -- the suite ---------------------------------------------------------------

describe('internal contract callers are admitted by the mesh', () => {
  it('reads every contract from source (guards a vacuous pass)', () => {
    const all = contracts();
    const declared = readdirSync(join(REPO_ROOT, 'packages/api-core/src/contracts')).filter((f) => f.endsWith('.ts'))
      .reduce((n, f) => n + (read(`packages/api-core/src/contracts/${f}`).match(/defineInternalEndpoint\(\{/g)?.length ?? 0), 0);
    expect(all.length).toBe(declared);
    expect(all.length).toBeGreaterThan(40);
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    for (const c of all) expect([c.id, c.callers.length > 0]).toEqual([c.id, true]);
  });

  it('every area file is registered in INTERNAL_CONTRACTS', () => {
    const index = read('packages/api-core/src/contracts/index.ts');
    const registry = /export const INTERNAL_CONTRACTS[^=]*=\s*\[([\s\S]*?)\]/.exec(index)?.[1] ?? '';
    for (const file of new Set(contracts().map((c) => c.file))) {
      const area = new RegExp(`import \\{[^}]*\\b(\\w+_INTERNAL)\\b[^}]*\\} from '\\./${file.replace('.ts', '')}\\.js'`).exec(index)?.[1];
      expect([file, area && registry.includes(area)]).toEqual([file, true]);
    }
  });

  it('NON_MESH_CALLERS names only real contract callers, each with a reason', () => {
    const callers = new Set(contracts().flatMap((c) => c.callers));
    for (const [caller, reason] of Object.entries(NON_MESH_CALLERS)) {
      expect([caller, callers.has(caller), reason.length > 10]).toEqual([caller, true, true]);
    }
  });

  it.each(K8S_TARGETS)('%s: every caller reaches every contract it is named on', (target) => {
    expect(allGaps(target)).toEqual([]);
  });

  it.each(K8S_TARGETS)('%s: every caller and serving service runs under its own ServiceAccount', (target) => {
    const topo = topology(target);
    const names = new Set(contracts().flatMap((c) => [c.service, ...c.callers.filter((x) => !(x in NON_MESH_CALLERS))]));
    for (const name of names) expect([name, topo.serviceAccountOf.get(name)]).toEqual([name, name]);
  });
});

describe('the org\'s AI provider list and DECRYPTED key are admitted to their contract callers only', () => {
  // A grant a service has no use for is a grant a compromise of it can spend:
  // the key read returns every tenant's BYOK key, and the access read which
  // providers each tenant holds keys for, so the mesh must refuse every
  // workload the contract does not name, not merely admit those it does.
  // ask-agent and message honour the org's AI switch and need nothing else:
  // they read the switch alone.
  it.each(K8S_TARGETS)('%s: the waypoint refuses every non-caller; ask-agent and message read the switch only', (target) => {
    const topo = topology(target);
    const byId = (id: string) => contracts().find((c) => c.id === id)!;
    const port = String(topo.serviceOf.get('platform')!.spec.ports[0].targetPort ?? topo.serviceOf.get('platform')!.spec.ports[0].port);
    const req = (c: Contract, sa: string): MeshRequest => ({ namespace: NS, method: c.method, path: concretePath(c.path), port, principal: principalOf(sa) });
    const admitted = (c: Contract) => [...topo.serviceAccountOf.entries()]
      .filter(([, sa]) => evaluate(waypointPolicies(topo, 'platform'), req(c, sa), 'waypoint').allowed)
      .map(([name]) => name)
      .sort();
    for (const id of ['platform.orgAIKey', 'platform.orgAIAccess', 'platform.orgAISwitch']) {
      expect([id, admitted(byId(id))]).toEqual([id, [...byId(id).callers].sort()]);
    }
    for (const reader of ['ask-agent', 'message']) {
      expect(byId('platform.orgAIKey').callers).not.toContain(reader);
      expect(byId('platform.orgAIAccess').callers).not.toContain(reader);
      expect(byId('platform.orgAISwitch').callers).toContain(reader);
    }
  });
});

describe('the evaluator catches what it is meant to (self-check against mutated policies)', () => {
  const target = 'deploy/local/minikube';
  /** The gaps the mutation ADDS (the real tree's own gaps are the suite above's business). */
  const newGaps = (policies: Doc[]): string[] => {
    const before = new Set(allGaps(target));
    return allGaps(target, topology(target, policies)).filter((g) => !before.has(g));
  };

  it('dropping sa/message from billing-allow is reported as message -> billing', () => {
    const policies = structuredClone(policiesOf(target));
    const allow = policies.find((p) => p.metadata.name === 'billing-allow')!;
    for (const r of allow.spec.rules) {
      for (const f of r.from) f.source.principals = f.source.principals.filter((p: string) => p !== principalOf('message'));
    }
    const gaps = newGaps(policies);
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((g) => g.startsWith('message -> billing'))).toBe(true);
    expect(gaps.join('\n')).toContain('billing.consumeSupportIncident');
  });

  it('dropping a caller from a waypoint DENY notPrincipals list is reported', () => {
    const policies = structuredClone(policiesOf(target));
    const deny = policies.find((p) => p.metadata.name === 'platform-internal-offers')!;
    for (const r of deny.spec.rules) {
      for (const f of r.from) f.source.notPrincipals = f.source.notPrincipals.filter((p: string) => p !== principalOf('billing'));
    }
    const gaps = newGaps(policies);
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((g) => g.startsWith('billing -> platform') && g.includes('DENY platform-internal-offers'))).toBe(true);
  });

  // ztunnel cannot see HTTP (istio.io ambient l4-policy): it SKIPS an ALLOW
  // rule naming a method or path (so it admits nobody), skips a DENY entry
  // that is L7 only, and enforces only the L4 half of a mixed DENY entry.
  describe('a selector (ztunnel) policy is judged at L4 only', () => {
    const base: MeshRequest = { namespace: NS, method: 'GET', path: '/reports/x', port: '3000', principal: principalOf('ask-agent') };
    const policy = (action: string, operation: Doc): Doc => ({
      metadata: { name: `t-${action}`, namespace: NS },
      spec: { selector: { matchLabels: { app: 'reporting' } }, action, rules: [{ from: [{ source: { principals: [principalOf('ask-agent')] } }], to: [{ operation }] }] },
    });

    it('an ALLOW rule naming a path admits nobody at the workload, everyone it names at the waypoint', () => {
      const allow = policy('ALLOW', { ports: ['3000'], paths: ['/reports/*'] });
      expect(evaluate([allow], base, 'workload').allowed).toBe(false);
      expect(evaluate([allow], base, 'waypoint').allowed).toBe(true);
    });

    it('a DENY entry that is L7 only denies nothing at the workload', () => {
      const deny = policy('DENY', { methods: ['POST'] });
      expect(evaluate([deny], { ...base, method: 'POST' }, 'workload').allowed).toBe(true);
      expect(evaluate([deny], { ...base, method: 'POST' }, 'waypoint').allowed).toBe(false);
    });

    it('a DENY entry mixing L4 and L7 denies on its L4 half alone at the workload', () => {
      const deny = policy('DENY', { ports: ['3000'], paths: ['/never-called'] });
      expect(evaluate([deny], base, 'workload').allowed).toBe(false);
      expect(evaluate([deny], base, 'waypoint').allowed).toBe(true);
    });
  });

  it('judges a Service by the workload it selects, not by a Deployment that shares its name', () => {
    // rustfs-console fronts the rustfs pods: rustfs's ALLOW decides who reaches
    // it. Looking up a Deployment named `rustfs-console` finds none, and with no
    // labels no selector policy applies, so a vacuous "no ALLOW selects it" admits all.
    const topo = topology(target);
    const call = { service: 'rustfs-console', method: 'GET', path: '/', label: 't' };
    expect(meshGapsOf(topo, call, 'plugin-quarantine-builder').join('\n')).toContain('workload layer refuses sa/plugin-quarantine-builder');
    expect(meshGapsOf(topo, { ...call, service: 'no-such' }, 'plugin')).toEqual(['plugin -> no-such (t: GET /): no Service named \'no-such\'']);
  });

  it('refuses a policy action it does not model, rather than ignoring it', () => {
    const custom: Doc = { metadata: { name: 't-custom', namespace: NS }, spec: { action: 'CUSTOM', provider: { name: 'x' }, rules: [{}] } };
    const req: MeshRequest = { namespace: NS, method: 'GET', path: '/', port: '3000', principal: principalOf('ask-agent') };
    expect(() => evaluate([custom], req, 'workload')).toThrow(/CUSTOM/);
  });

  it('matches Istio paths: exact, prefix, suffix, and nothing in the middle', () => {
    expect(istioMatch('/internal/ops/*', '/internal/ops/org-account-root/p4r4m')).toBe(true);
    expect(istioMatch('*/increment', '/quotas/p4r4m/increment')).toBe(true);
    expect(istioMatch('/audit/events', '/audit/events')).toBe(true);
    expect(istioMatch('/audit/events', '/audit/events/x')).toBe(false);
    expect(istioMatch('/quotas/*/increment', '/quotas/p4r4m/increment')).toBe(false);
  });
});
