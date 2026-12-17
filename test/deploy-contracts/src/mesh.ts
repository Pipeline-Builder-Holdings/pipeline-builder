// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An Istio AuthorizationPolicy evaluator over a Kubernetes target's manifests,
 * shared by the suites that ask "does the mesh let X call Y?":
 * mesh-callers-contract (every internal contract's callers) and
 * ask-agent-reachability (every route an Ask tool forwards to).
 *
 * It evaluates the target's AuthorizationPolicies the way Istio does — DENY
 * first, then "some ALLOW matches" whenever an ALLOW selects the workload — on
 * the request the caller really sends (its SPIFFE principal, the method, the
 * path with each `:param` filled in, the Service's targetPort), at the WORKLOAD
 * layer (ztunnel, `selector` policies) and, for a waypoint-attached Service, at
 * the WAYPOINT layer (`targetRefs` policies) plus the waypoint's own hop.
 */

import { readdirSync } from 'fs';
import { join } from 'path';
import { REPO_ROOT, yamlDocs } from './index.js';

export type Doc = Record<string, any>;

export const NS = 'pipeline-builder';
export const principalOf = (sa: string): string => `cluster.local/ns/${NS}/sa/${sa}`;
export const WAYPOINT_LABEL = 'istio.io/use-waypoint';

/** Every YAML document in a target's k8s manifests. */
export function k8sDocs(target: string): Doc[] {
  const dir = `${target}/k8s`;
  return readdirSync(join(REPO_ROOT, dir)).filter((f) => f.endsWith('.yaml'))
    .flatMap((f) => yamlDocs<Doc>(`${dir}/${f}`));
}

/** The AuthorizationPolicies the mesh target applies. */
export function policiesOf(target: string): Doc[] {
  return ['istio.yaml', 'istio-internal-routes.yaml']
    .flatMap((f) => yamlDocs<Doc>(`${target}/k8s/${f}`))
    .filter((d) => d.kind === 'AuthorizationPolicy');
}

// -- Istio matching ----------------------------------------------------------

/** Istio string match: exact, `*`, prefix `x*`, suffix `*x`. */
export function istioMatch(pattern: string, value: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('*')) return value.startsWith(pattern.slice(0, -1));
  if (pattern.startsWith('*')) return value.endsWith(pattern.slice(1));
  return pattern === value;
}
export const anyMatch = (patterns: string[], value: string): boolean => patterns.some((p) => istioMatch(p, value));

export interface MeshRequest { principal: string; namespace: string; method: string; path: string; port: string }

const SOURCE_KEYS = new Set(['principals', 'notPrincipals', 'namespaces', 'notNamespaces']);
const OPERATION_KEYS = new Set(['ports', 'notPorts', 'methods', 'notMethods', 'paths', 'notPaths']);

function sourceMatches(src: Doc, req: MeshRequest): boolean {
  const unknown = Object.keys(src).filter((k) => !SOURCE_KEYS.has(k));
  if (unknown.length) throw new Error(`unsupported AuthorizationPolicy source field(s): ${unknown.join(', ')}`);
  if (src.principals && !anyMatch(src.principals, req.principal)) return false;
  if (src.notPrincipals && anyMatch(src.notPrincipals, req.principal)) return false;
  if (src.namespaces && !anyMatch(src.namespaces, req.namespace)) return false;
  if (src.notNamespaces && anyMatch(src.notNamespaces, req.namespace)) return false;
  return true;
}

function operationMatches(op: Doc, req: MeshRequest): boolean {
  const unknown = Object.keys(op).filter((k) => !OPERATION_KEYS.has(k));
  if (unknown.length) throw new Error(`unsupported AuthorizationPolicy operation field(s): ${unknown.join(', ')}`);
  const ports = (v: unknown[]): string[] => v.map(String);
  if (op.ports && !ports(op.ports).includes(req.port)) return false;
  if (op.notPorts && ports(op.notPorts).includes(req.port)) return false;
  if (op.methods && !anyMatch(op.methods, req.method)) return false;
  if (op.notMethods && anyMatch(op.notMethods, req.method)) return false;
  if (op.paths && !anyMatch(op.paths, req.path)) return false;
  if (op.notPaths && anyMatch(op.notPaths, req.path)) return false;
  return true;
}

function ruleMatches(rule: Doc, req: MeshRequest): boolean {
  if (rule.when) throw new Error('unsupported AuthorizationPolicy `when` condition');
  const fromOk = !rule.from || (rule.from as Doc[]).some((f) => sourceMatches(f.source ?? {}, req));
  const toOk = !rule.to || (rule.to as Doc[]).some((t) => operationMatches(t.operation ?? {}, req));
  return fromOk && toOk;
}

/** Istio's verdict for one request against the policies of one enforcement point. */
export function evaluate(policies: Doc[], req: MeshRequest): { allowed: boolean; why: string } {
  for (const p of policies.filter((x) => x.spec?.action === 'DENY')) {
    if ((p.spec.rules ?? []).some((r: Doc) => ruleMatches(r, req))) return { allowed: false, why: `DENY ${p.metadata.name}` };
  }
  const allows = policies.filter((x) => (x.spec?.action ?? 'ALLOW') === 'ALLOW');
  if (allows.length === 0) return { allowed: true, why: 'no ALLOW selects it' };
  const hit = allows.find((p) => (p.spec.rules ?? []).some((r: Doc) => ruleMatches(r, req)));
  return hit
    ? { allowed: true, why: `ALLOW ${hit.metadata.name}` }
    : { allowed: false, why: `no ALLOW admits it (${allows.map((p) => p.metadata.name).join(', ')})` };
}

// -- the target's topology ---------------------------------------------------

export interface Topology {
  /** Deployment name → its ServiceAccount. */
  serviceAccountOf: Map<string, string>;
  /** Deployment name → its pod template labels. */
  podLabelsOf: Map<string, Record<string, string>>;
  /** Service name → its manifest. */
  serviceOf: Map<string, Doc>;
  policies: Doc[];
}

export function topology(target: string, policies = policiesOf(target)): Topology {
  const docs = k8sDocs(target);
  const serviceAccountOf = new Map<string, string>();
  const podLabelsOf = new Map<string, Record<string, string>>();
  for (const d of docs.filter((x) => x.kind === 'Deployment' || x.kind === 'StatefulSet')) {
    serviceAccountOf.set(d.metadata.name, d.spec.template.spec.serviceAccountName ?? 'default');
    podLabelsOf.set(d.metadata.name, d.spec.template.metadata?.labels ?? {});
  }
  const serviceOf = new Map(docs.filter((x) => x.kind === 'Service').map((s) => [s.metadata.name as string, s]));
  return { serviceAccountOf, podLabelsOf, serviceOf, policies };
}

/** Policies ztunnel enforces on the workload (selector, or namespace-wide). */
export function workloadPolicies(topo: Topology, deployment: string): Doc[] {
  const labels = topo.podLabelsOf.get(deployment) ?? {};
  return topo.policies.filter((p) => {
    if (p.metadata.namespace !== NS || p.spec.targetRefs) return false;
    const sel: Record<string, string> = p.spec.selector?.matchLabels ?? {};
    return Object.entries(sel).every(([k, v]) => labels[k] === v);
  });
}

/** Policies the waypoint enforces for traffic addressed to the Service. */
export function waypointPolicies(topo: Topology, service: string): Doc[] {
  return topo.policies.filter((p) => p.metadata.namespace === NS
    && (p.spec.targetRefs as Doc[] | undefined)?.some((r) => r.kind === 'Service' && r.name === service));
}

/** A concrete request path: each `:param` replaced by a value. */
export const concretePath = (path: string): string => path.replace(/:[A-Za-z0-9_]+/g, 'p4r4m');

/** One call through the mesh: which Service, method and (route-pattern) path; `label` names it in a gap. */
export interface MeshCall { service: string; method: string; path: string; label: string }

/**
 * Every way the mesh refuses `caller` on `call` in this topology ([] = reachable).
 * `noCaller` is what to say when `caller` is no Deployment of the target.
 */
export function meshGaps(topo: Topology, contract: MeshCall, caller: string, noCaller = ''): string[] {
  const where = `${caller} -> ${contract.service} (${contract.label}: ${contract.method} ${contract.path})`;
  const sa = topo.serviceAccountOf.get(caller);
  if (!sa) return [`${where}: no Deployment named '${caller}'${noCaller}`];
  const svc = topo.serviceOf.get(contract.service);
  if (!svc) return [`${where}: no Service named '${contract.service}'`];
  const port = String(svc.spec.ports?.[0]?.targetPort ?? svc.spec.ports?.[0]?.port);
  const base = { namespace: NS, method: contract.method, path: concretePath(contract.path), port };
  const gaps: string[] = [];

  const workload = workloadPolicies(topo, contract.service);
  const direct = evaluate(workload, { ...base, principal: principalOf(sa) });
  if (!direct.allowed) gaps.push(`${where}: workload layer refuses sa/${sa} — ${direct.why}`);

  const waypoint = svc.metadata.labels?.[WAYPOINT_LABEL] as string | undefined;
  if (waypoint) {
    const wp = evaluate(waypointPolicies(topo, contract.service), { ...base, principal: principalOf(sa) });
    if (!wp.allowed) gaps.push(`${where}: waypoint refuses sa/${sa} — ${wp.why}`);
    const hop = evaluate(workload, { ...base, principal: principalOf(waypoint) });
    if (!hop.allowed) gaps.push(`${where}: workload layer refuses the waypoint sa/${waypoint} — ${hop.why}`);
  }
  return gaps;
}
