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
 *    the mesh, which still holds when a Service leaves it) AND the mesh's
 *    workload layer each admit ask-agent to exactly those peers among the API
 *    services, on the API port, each through its own `<svc>-allow-ask-agent`;
 *  - on docker compose, that the ask-agent service is given the target
 *    service's `<NAME>_SERVICE_HOST` / `_PORT` naming a compose service on its
 *    network (the k8s targets get them from app-env, i.e. the target's
 *    .env.example, which every ask-agent pod reads, and the host must be the
 *    peer's Service);
 *  - on every target, that .env.example documents each peer host as read by
 *    ask-agent, in the target's own words (K8s vs Docker service name).
 */

import { describe, expect, it } from '@jest/globals';
import { parseDocument } from 'yaml';
import { ALL_TARGETS, K8S_TARGETS, read } from '../src/index.js';
import {
  evaluate, k8sDocs, meshGaps, netpolAdmits, NS, policiesOf, principalOf, topology, workloadPolicies, type Doc, type Topology,
} from '../src/mesh.js';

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

/** The peers Ask's tools read (the fixture's services), sorted. */
const PEERS = [...new Set(ROUTES.map((r) => r.service))].sort();

/** The API Services of a target: those whose pods listen on the API port. */
const apiServices = (topo: Topology): string[] => [...topo.serviceOf.values()]
  .filter((svc) => Number(svc.spec.ports[0].targetPort ?? svc.spec.ports[0].port) === API_PORT)
  .map((svc) => svc.metadata.name as string)
  .filter((service) => service !== CALLER && topo.podLabelsOf.has(service));

/** Does ztunnel (the workload layer, DENY first) admit sa/ask-agent to `service` on the API port? */
function workloadAdmitsAsk(topo: Topology, service: string): boolean {
  const sa = topo.serviceAccountOf.get(CALLER)!;
  return evaluate(workloadPolicies(topo.policies, topo.podLabelsOf.get(service)!),
    { principal: principalOf(sa), namespace: NS, method: 'GET', path: '/', port: String(API_PORT) }, 'workload').allowed;
}

/** `KEY=value` lines of a dotenv file (the last assignment wins, as dotenv reads it). */
function dotenv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/^([A-Z0-9_]+)=(.*)$/gm)) out.set(m[1], m[2].trim());
  return out;
}

/**
 * The comment that documents `KEY=` in a .env.example: the comment and blank
 * lines straight above it, up to the section's `# ====` banner or the previous
 * assignment.
 */
function commentAbove(text: string, key: string): string {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (at < 0) return '';
  const out: string[] = [];
  for (let i = at - 1; i >= 0; i--) {
    const l = lines[i];
    if (l.startsWith('# ====') || (l.trim() !== '' && !l.startsWith('#'))) break;
    out.unshift(l);
  }
  return out.join('\n');
}

/** Compose `${VAR:-default}` → `default`; a literal value is itself. */
const composeDefault = (value: string): string => /^\$\{[A-Z0-9_]+:-([^}]*)\}$/.exec(value)?.[1] ?? value;

const COMPOSE = (): Doc => parseDocument(read('deploy/local/docker/docker-compose.yml'), { merge: true }).toJSON() as Doc;

/**
 * Every peer whose app-env host is not that peer's Service, or whose port is
 * not the Service's port. A typo (`reportng`) or a stale name would pass a
 * "non-empty" check while every read of that peer reports `unreachable`.
 */
function k8sEnvGaps(topo: Topology, env: Map<string, string>): string[] {
  return PEERS.flatMap((service) => {
    const host = env.get(`${envPrefix(service)}_SERVICE_HOST`) ?? '';
    const svc = topo.serviceOf.get(host);
    if (host !== service || !svc) return [`${service}: host '${host}' is not the ${service} Service`];
    const port = env.get(`${envPrefix(service)}_SERVICE_PORT`);
    return Number(port) === Number(svc.spec.ports[0].port) ? [] : [`${service}: port '${port}' is not the Service's ${svc.spec.ports[0].port}`];
  });
}

/**
 * Every peer whose compose host (the `${VAR:-default}` default, and the value
 * .env — copied from .env.example — overrides it with) names no compose
 * service sharing a network with ask-agent, or that has no host / port at all.
 */
function composeEnvGaps(compose: Doc, dotEnv: Map<string, string>): string[] {
  const env = compose.services[CALLER].environment as Record<string, unknown>;
  const askNetworks = new Set(compose.services[CALLER].networks as string[]);
  return PEERS.flatMap((service) => {
    const keys = [`${envPrefix(service)}_SERVICE_HOST`, `${envPrefix(service)}_SERVICE_PORT`];
    const missing = keys.filter((k) => !(typeof env[k] === 'string' && (env[k] as string).length > 0));
    if (missing.length) return missing.map((k) => `${k}: not given to ask-agent`);
    return [composeDefault(env[keys[0]] as string), dotEnv.get(keys[0])].filter((h): h is string => h !== undefined)
      .filter((host) => !((compose.services[host]?.networks ?? []) as string[]).some((n) => askNetworks.has(n)))
      .map((host) => `${keys[0]}: '${host}' is no compose service on ask-agent's network`);
  });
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
    const admitted = apiServices(topo)
      .filter((service) => netpolAdmits(docs, topo.podLabelsOf.get(service)!, src, API_PORT));
    expect([target, admitted.sort()]).toEqual([target, PEERS]);
  });

  it.each(K8S_TARGETS)('%s: the mesh workload layer admits sa/ask-agent to exactly the API services it reads', (target) => {
    // The "nothing more" half of the mesh check: an ALLOW that also handed
    // sa/ask-agent message or image-registry would pass the per-route check.
    const topo = topology(target);
    const admitted = apiServices(topo).filter((service) => workloadAdmitsAsk(topo, service));
    expect([target, admitted.sort()]).toEqual([target, PEERS]);
  });

  it.each(K8S_TARGETS)('%s: sa/ask-agent is admitted only by one dedicated `<svc>-allow-ask-agent` per peer', (target) => {
    // One shape for every peer, so auditing or removing Ask's reach is one
    // policy per service and no shared caller list mixes Ask in.
    const ask = principalOf(topology(target).serviceAccountOf.get(CALLER)!);
    const naming = policiesOf(target)
      .filter((p) => (p.spec?.action ?? 'ALLOW') === 'ALLOW' && !p.spec?.targetRefs)
      .filter((p) => (p.spec.rules ?? []).some((r: Doc) => (r.from ?? []).some((f: Doc) => (f.source?.principals ?? []).includes(ask))))
      .filter((p) => PEERS.includes(p.spec.selector?.matchLabels?.app))
      .map((p) => `${p.spec.selector.matchLabels.app}: ${p.metadata.name}`)
      .sort();
    expect([target, naming]).toEqual([target, PEERS.map((s) => `${s}: ${s}-allow-ask-agent`)]);
    for (const service of PEERS) {
      const own = policiesOf(target).find((p) => p.metadata.name === `${service}-allow-ask-agent`)!;
      expect([target, service, own.spec.rules.flatMap((r: Doc) => r.from.flatMap((f: Doc) => f.source.principals))])
        .toEqual([target, service, [ask]]);
    }
  });

  it.each(K8S_TARGETS)('%s: the ask-agent pod reads app-env, and app-env names every peer\'s real Service and port', (target) => {
    const deploy = k8sDocs(target).find((d) => d.kind === 'Deployment' && d.metadata.name === CALLER) as Doc;
    const envFrom = (deploy.spec.template.spec.containers[0].envFrom ?? []) as Doc[];
    expect(envFrom.some((e) => e.configMapRef?.name === 'app-env')).toBe(true);
    expect(k8sEnvGaps(topology(target), dotenv(read(`${target}/.env.example`)))).toEqual([]);
  });

  it('docker compose: the ask-agent service is given every peer\'s host and port, naming a service on its network', () => {
    expect(composeEnvGaps(COMPOSE(), dotenv(read('deploy/local/docker/.env.example')))).toEqual([]);
  });

  it.each(ALL_TARGETS)('%s: .env.example documents each peer host as read by ask-agent, with the target\'s own service kind', (target) => {
    const text = read(`${target}/.env.example`);
    const kind = target === 'deploy/local/docker' ? 'Docker' : 'K8s';
    const other = kind === 'Docker' ? 'K8s' : 'Docker';
    expect([target, text.includes(`(${other} service name)`)]).toEqual([target, false]);
    for (const service of PEERS) {
      const key = `${envPrefix(service)}_SERVICE_HOST`;
      expect([target, key, /ask-agent/.test(commentAbove(text, key))]).toEqual([target, key, true]);
    }
  });
});

describe('the reachability check catches what it is meant to (self-check against mutated policies)', () => {
  const target = 'deploy/local/minikube';
  const newGaps = (policies: Doc[]): string[] => {
    const before = new Set(reachabilityGaps(target));
    return reachabilityGaps(target, topology(target, policies)).filter((g) => !before.has(g));
  };

  it('dropping billing-allow-ask-agent is reported as ask-agent -> billing', () => {
    const policies = structuredClone(policiesOf(target)).filter((p) => p.metadata.name !== 'billing-allow-ask-agent');
    const gaps = newGaps(policies);
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((g) => g.startsWith('ask-agent -> billing'))).toBe(true);
  });

  it('a mistyped or stale peer host is reported, on k8s and on compose', () => {
    const env = dotenv(read(`${target}/.env.example`));
    expect(k8sEnvGaps(topology(target), env)).toEqual([]);
    env.set('REPORTING_SERVICE_HOST', 'reportng');
    expect(k8sEnvGaps(topology(target), env)).toEqual(['reporting: host \'reportng\' is not the reporting Service']);

    const compose = COMPOSE();
    const dotEnv = dotenv(read('deploy/local/docker/.env.example'));
    expect(composeEnvGaps(compose, dotEnv)).toEqual([]);
    compose.services[CALLER].environment.REPORTING_SERVICE_HOST = '${REPORTING_SERVICE_HOST:-reporting-svc}';
    dotEnv.set('QUOTA_SERVICE_HOST', 'quotas');
    expect(composeEnvGaps(compose, dotEnv).sort()).toEqual([
      'QUOTA_SERVICE_HOST: \'quotas\' is no compose service on ask-agent\'s network',
      'REPORTING_SERVICE_HOST: \'reporting-svc\' is no compose service on ask-agent\'s network',
    ]);
  });

  it('an extra ALLOW handing sa/ask-agent a service it does not read widens the admitted set', () => {
    const topo = topology(target);
    const extra = topology(target, [...structuredClone(policiesOf(target)), {
      apiVersion: 'security.istio.io/v1',
      kind: 'AuthorizationPolicy',
      metadata: { name: 'message-allow-ask-agent', namespace: NS },
      spec: {
        selector: { matchLabels: { app: 'message' } },
        action: 'ALLOW',
        rules: [{ from: [{ source: { principals: [principalOf(CALLER)] } }], to: [{ operation: { ports: [String(API_PORT)] } }] }],
      },
    }]);
    expect(apiServices(topo).filter((s) => workloadAdmitsAsk(topo, s))).not.toContain('message');
    expect(apiServices(extra).filter((s) => workloadAdmitsAsk(extra, s))).toContain('message');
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
