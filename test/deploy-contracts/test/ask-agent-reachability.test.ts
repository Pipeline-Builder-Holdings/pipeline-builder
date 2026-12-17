// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every route an Ask tool forwards to is REACHABLE from ask-agent on every
 * deploy target (Ask tool rule R1/G1).
 *
 * Ask's tools call the other services on the caller's own token
 * (api/ask-agent/src/services/internal-http.ts). A tool can be correct in every
 * unit test and still never work in a cluster: ztunnel RESETS a connection
 * whose principal no `<svc>-allow` admits, a waypoint DENY with a
 * `notPrincipals` list refuses it at L7, and under compose the service simply
 * has no host to dial. The tool then reports `unreachable` forever.
 *
 * The routes come from fixtures/ask-agent-forwarded-routes.json, which
 * api/ask-agent's forwarded-route-targets suite holds EQUAL to the set of
 * (service, method, route) its tools really call — every tool run with sample
 * inputs against recording clients. This suite checks that set:
 *  - on aws/eks, aws/ec2 and local/minikube, against the target's Istio
 *    policies (istio.yaml at L4, istio-internal-routes.yaml at the waypoint,
 *    DENY rules first) for sa/ask-agent — the same evaluator as
 *    mesh-callers-contract;
 *  - on the same targets, that the NetworkPolicy layer (the real-port mirror of
 *    the mesh, which still holds when a Service leaves it) admits ask-agent to
 *    exactly those peers among the API services, on the API port;
 *  - on docker compose, that the ask-agent service is given the target
 *    service's `<NAME>_SERVICE_HOST` / `_PORT` (the k8s targets get them from
 *    app-env, i.e. the target's .env.example, which every ask-agent pod reads).
 */

import { describe, expect, it } from '@jest/globals';
import { parseDocument } from 'yaml';
import { K8S_TARGETS, read } from '../src/index.js';
import { k8sDocs, meshGaps, netpolAdmits, policiesOf, principalOf, topology, type Doc } from '../src/mesh.js';

interface ForwardedRoute { service: string; method: string; path: string }

const ROUTES = JSON.parse(read('test/deploy-contracts/fixtures/ask-agent-forwarded-routes.json')) as ForwardedRoute[];
const CALLER = 'ask-agent';
/** The port every API service listens on (its Service targetPort). */
const API_PORT = 3000;

/** The discovery env var prefix of a peer service (api-core serviceEndpoint: `ops-center` → `OPS_CENTER`). */
const envPrefix = (service: string): string => service.toUpperCase().replace(/-/g, '_');

function reachabilityGaps(target: string, topo = topology(target)): string[] {
  return ROUTES.flatMap((r) => meshGaps(topo, { ...r, label: 'ask tool' }, CALLER));
}

describe('every route an Ask tool calls is reachable from ask-agent', () => {
  it('the manifest is real (guards a vacuous pass)', () => {
    expect(ROUTES.length).toBeGreaterThan(20);
    for (const r of ROUTES) {
      expect(['GET', 'POST']).toContain(r.method);
      expect(r.path.startsWith('/')).toBe(true);
    }
    // The peers Ask reads, including billing (usage_spend).
    expect(new Set(ROUTES.map((r) => r.service))).toEqual(new Set(['pipeline', 'plugin', 'platform', 'ops-center', 'compliance', 'reporting', 'quota', 'billing']));
  });

  it.each(K8S_TARGETS)('%s: the mesh admits sa/ask-agent on every route (L4 + waypoint L7)', (target) => {
    expect(reachabilityGaps(target)).toEqual([]);
  });

  it.each(K8S_TARGETS)('%s: the NetworkPolicy layer admits ask-agent to exactly the API services it reads', (target) => {
    const topo = topology(target);
    const docs = k8sDocs(target);
    const src = topo.podLabelsOf.get(CALLER)!;
    const admitted = [...topo.serviceOf.values()]
      .filter((svc) => Number(svc.spec.ports[0].targetPort ?? svc.spec.ports[0].port) === API_PORT)
      .map((svc) => svc.metadata.name as string)
      .filter((service) => service !== CALLER && topo.podLabelsOf.has(service)
        && netpolAdmits(docs, topo.podLabelsOf.get(service)!, src, API_PORT));
    expect([target, admitted.sort()]).toEqual([target, [...new Set(ROUTES.map((r) => r.service))].sort()]);
  });

  it.each(K8S_TARGETS)('%s: the ask-agent pod reads app-env, and app-env carries every peer\'s host and port', (target) => {
    const deploy = k8sDocs(target).find((d) => d.kind === 'Deployment' && d.metadata.name === CALLER) as Doc;
    const envFrom = (deploy.spec.template.spec.containers[0].envFrom ?? []) as Doc[];
    expect(envFrom.some((e) => e.configMapRef?.name === 'app-env')).toBe(true);
    const example = read(`${target}/.env.example`);
    for (const service of new Set(ROUTES.map((r) => r.service))) {
      for (const key of [`${envPrefix(service)}_SERVICE_HOST`, `${envPrefix(service)}_SERVICE_PORT`]) {
        expect([target, key, new RegExp(`^${key}=\\S+`, 'm').test(example)]).toEqual([target, key, true]);
      }
    }
  });

  it('docker compose: the ask-agent service is given every peer\'s host and port', () => {
    const compose = parseDocument(read('deploy/local/docker/docker-compose.yml'), { merge: true }).toJSON() as Doc;
    const env = compose.services[CALLER].environment as Record<string, unknown>;
    for (const service of new Set(ROUTES.map((r) => r.service))) {
      for (const key of [`${envPrefix(service)}_SERVICE_HOST`, `${envPrefix(service)}_SERVICE_PORT`]) {
        expect([key, typeof env[key] === 'string' && (env[key] as string).length > 0]).toEqual([key, true]);
      }
    }
  });
});

describe('the reachability check catches what it is meant to (self-check against mutated policies)', () => {
  const target = 'deploy/local/minikube';
  const newGaps = (policies: Doc[]): string[] => {
    const before = new Set(reachabilityGaps(target));
    return reachabilityGaps(target, topology(target, policies)).filter((g) => !before.has(g));
  };

  it('dropping sa/ask-agent from billing-allow is reported as ask-agent -> billing', () => {
    const policies = structuredClone(policiesOf(target));
    const allow = policies.find((p) => p.metadata.name === 'billing-allow')!;
    for (const r of allow.spec.rules) {
      for (const f of r.from) f.source.principals = f.source.principals.filter((p: string) => p !== principalOf(CALLER));
    }
    const gaps = newGaps(policies);
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((g) => g.startsWith('ask-agent -> billing'))).toBe(true);
  });

  it('a waypoint DENY on a route ask-agent calls is reported', () => {
    const policies = structuredClone(policiesOf(target));
    policies.push({
      apiVersion: 'security.istio.io/v1',
      kind: 'AuthorizationPolicy',
      metadata: { name: 'test-deny-audit', namespace: 'pipeline-builder' },
      spec: {
        targetRefs: [{ group: '', kind: 'Service', name: 'platform' }],
        action: 'DENY',
        rules: [{ from: [{ source: { notPrincipals: [principalOf('nginx')] } }], to: [{ operation: { methods: ['GET'], paths: ['/audit'] } }] }],
      },
    });
    const gaps = newGaps(policies);
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((g) => g.startsWith('ask-agent -> platform') && g.includes('DENY test-deny-audit'))).toBe(true);
  });
});
