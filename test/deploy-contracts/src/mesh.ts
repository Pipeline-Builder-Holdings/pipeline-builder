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
 * layer (ztunnel, `selector` policies, judged at L4 only as ztunnel does) and,
 * for a waypoint-attached Service, at the WAYPOINT layer (`targetRefs` policies)
 * plus the waypoint's own hop.
 */

import { parse } from 'yaml';
import { read, yamlDocs } from './index.js';

export type Doc = Record<string, any>;

export const NS = 'pipeline-builder';
export const principalOf = (sa: string): string => `cluster.local/ns/${NS}/sa/${sa}`;
const WAYPOINT_LABEL = 'istio.io/use-waypoint';

/**
 * Every YAML document a target applies: the files its k8s kustomization lists
 * under `resources:`, the set `kubectl kustomize` renders (the jest run has no
 * kubectl). A manifest kept beside them but not applied (eks/ec2's
 * cilium-network-policies.yaml) is not the target's.
 */
export function k8sDocs(target: string): Doc[] {
  const dir = `${target}/k8s`;
  const { resources } = parse(read(`${dir}/kustomization.yaml`)) as { resources: string[] };
  return resources.filter((r) => r.endsWith('.yaml')).flatMap((f) => yamlDocs<Doc>(`${dir}/${f}`));
}

/**
 * The AuthorizationPolicies the mesh target applies: every one it applies, not
 * only istio.yaml / istio-internal-routes.yaml (grafana.yaml and kiali.yaml
 * carry their workload's own ALLOW).
 */
export function policiesOf(target: string): Doc[] {
  return k8sDocs(target).filter((d) => d.kind === 'AuthorizationPolicy');
}

// -- Istio matching ----------------------------------------------------------

/** Istio string match: exact, `*`, prefix `x*`, suffix `*x`. */
export function istioMatch(pattern: string, value: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('*')) return value.startsWith(pattern.slice(0, -1));
  if (pattern.startsWith('*')) return value.endsWith(pattern.slice(1));
  return pattern === value;
}
const anyMatch = (patterns: string[], value: string): boolean => patterns.some((p) => istioMatch(p, value));

export interface MeshRequest { principal: string; namespace: string; method: string; path: string; port: string }

const SOURCE_KEYS = new Set(['principals', 'notPrincipals', 'namespaces', 'notNamespaces']);
const L4_OPERATION_KEYS = new Set(['ports', 'notPorts']);
const L7_OPERATION_KEYS = new Set(['methods', 'notMethods', 'paths', 'notPaths']);

/**
 * Where a policy is enforced: `workload` = ztunnel (a `selector` policy), which
 * sees no HTTP; `waypoint` = the waypoint's Envoy (a `targetRefs` policy).
 */
export type MeshLayer = 'workload' | 'waypoint';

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
  const unknown = Object.keys(op).filter((k) => !L4_OPERATION_KEYS.has(k) && !L7_OPERATION_KEYS.has(k));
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

const hasL7 = (op: Doc): boolean => Object.keys(op).some((k) => L7_OPERATION_KEYS.has(k));

/**
 * One `to` entry as ztunnel enforces it (istio.io, ambient "Layer 4
 * authorization policy"): ztunnel cannot see HTTP, so it SKIPS an ALLOW rule
 * naming any method or path (null = the rule never matches), skips a DENY entry
 * that is L7 only, and enforces only the L4 half of a DENY entry mixing both
 * (a broader deny than written).
 */
function atWorkload(op: Doc, action: 'ALLOW' | 'DENY'): Doc | null {
  if (!hasL7(op)) return op;
  if (action === 'ALLOW') return null;
  const l4 = Object.fromEntries(Object.entries(op).filter(([k]) => !L7_OPERATION_KEYS.has(k)));
  return Object.keys(l4).length ? l4 : null;
}

function ruleMatches(rule: Doc, req: MeshRequest, action: 'ALLOW' | 'DENY', layer: MeshLayer): boolean {
  if (rule.when) throw new Error('unsupported AuthorizationPolicy `when` condition');
  const fromOk = !rule.from || (rule.from as Doc[]).some((f) => sourceMatches(f.source ?? {}, req));
  if (!rule.to) return fromOk;
  const ops = (rule.to as Doc[]).map((t) => (layer === 'workload' ? atWorkload(t.operation ?? {}, action) : t.operation ?? {}));
  if (action === 'ALLOW' && ops.some((op) => op === null)) return false;
  return fromOk && ops.some((op) => op !== null && operationMatches(op, req));
}

/** Istio's verdict for one request against the policies of one enforcement point. */
export function evaluate(policies: Doc[], req: MeshRequest, layer: MeshLayer): { allowed: boolean; why: string } {
  const actionOf = (p: Doc): string => p.spec?.action ?? 'ALLOW';
  const unmodelled = policies.filter((p) => !['ALLOW', 'DENY', 'AUDIT'].includes(actionOf(p)));
  if (unmodelled.length) throw new Error(`unsupported AuthorizationPolicy action: ${unmodelled.map((p) => `${p.metadata.name} ${actionOf(p)}`).join(', ')}`);
  const matches = (p: Doc, action: 'ALLOW' | 'DENY'): boolean => (p.spec.rules ?? []).some((r: Doc) => ruleMatches(r, req, action, layer));
  const deny = policies.find((p) => actionOf(p) === 'DENY' && matches(p, 'DENY'));
  if (deny) return { allowed: false, why: `DENY ${deny.metadata.name}` };
  const allows = policies.filter((p) => actionOf(p) === 'ALLOW');
  if (allows.length === 0) return { allowed: true, why: 'no ALLOW selects it' };
  const hit = allows.find((p) => matches(p, 'ALLOW'));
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

/**
 * The AuthorizationPolicies ztunnel enforces on a pod labelled `labels`: those
 * in the namespace whose selector picks it or that have none, ALLOW and DENY
 * alike; never a waypoint's (`targetRefs`). Non-policy docs are skipped, so a
 * target's whole manifest set may be passed.
 */
export function workloadPolicies(docs: Doc[], labels: Record<string, string>): Doc[] {
  return docs.filter((p) => p.kind === 'AuthorizationPolicy' && p.metadata?.namespace === NS
    && !p.spec?.targetRefs && selects(p.spec?.selector, labels));
}

/**
 * The pod labels of the workload a Service routes to (its `spec.selector`), or
 * undefined when no Deployment/StatefulSet backs it. A Service is judged by the
 * pods it reaches, not by a Deployment that happens to share its name
 * (rustfs-console fronts rustfs).
 */
export function backendLabels(topo: Topology, service: string): Record<string, string> | undefined {
  const sel = topo.serviceOf.get(service)?.spec?.selector as Record<string, string> | undefined;
  if (!sel) return undefined;
  return [...topo.podLabelsOf.values()].find((labels) => selects({ matchLabels: sel }, labels));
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
  const labels = backendLabels(topo, contract.service);
  if (!labels) return [`${where}: Service '${contract.service}' selects no Deployment or StatefulSet`];
  const port = String(svc.spec.ports?.[0]?.targetPort ?? svc.spec.ports?.[0]?.port);
  const base = { namespace: NS, method: contract.method, path: concretePath(contract.path), port };
  const gaps: string[] = [];

  const workload = workloadPolicies(topo.policies, labels);
  const direct = evaluate(workload, { ...base, principal: principalOf(sa) }, 'workload');
  if (!direct.allowed) gaps.push(`${where}: workload layer refuses sa/${sa} — ${direct.why}`);

  const waypoint = svc.metadata.labels?.[WAYPOINT_LABEL] as string | undefined;
  if (waypoint) {
    const wp = evaluate(waypointPolicies(topo, contract.service), { ...base, principal: principalOf(sa) }, 'waypoint');
    if (!wp.allowed) gaps.push(`${where}: waypoint refuses sa/${sa} — ${wp.why}`);
    const hop = evaluate(workload, { ...base, principal: principalOf(waypoint) }, 'workload');
    if (!hop.allowed) gaps.push(`${where}: workload layer refuses the waypoint sa/${waypoint} — ${hop.why}`);
  }
  return gaps;
}

// -- the NetworkPolicy layer -------------------------------------------------

/** k8s LabelSelector semantics (matchLabels AND matchExpressions); no selector selects all. */
export function selects(selector: Doc | undefined, labels: Record<string, string>): boolean {
  if (!selector) return true;
  for (const [k, v] of Object.entries(selector.matchLabels ?? {})) if (labels[k] !== v) return false;
  for (const e of (selector.matchExpressions ?? []) as Doc[]) {
    const has = Object.hasOwn(labels, e.key);
    if (e.operator === 'In' && !(has && e.values.includes(labels[e.key]))) return false;
    if (e.operator === 'NotIn' && has && e.values.includes(labels[e.key])) return false;
    if (e.operator === 'Exists' && !has) return false;
    if (e.operator === 'DoesNotExist' && has) return false;
    if (!['In', 'NotIn', 'Exists', 'DoesNotExist'].includes(e.operator)) throw new Error(`unsupported LabelSelector operator: ${e.operator}`);
  }
  return true;
}

/**
 * Does some Ingress NetworkPolicy selecting `dst` admit a same-namespace pod
 * labelled `src` on `port`? The real-port mirror of the mesh: meshed traffic
 * rides HBONE (:15008, allow-ambient-hbone), so this is what still holds when a
 * Service leaves the mesh.
 */
export function netpolAdmits(docs: Doc[], dst: Record<string, string>, src: Record<string, string>, port: number): boolean {
  return docs.filter((d) => d.kind === 'NetworkPolicy').some((np) =>
    (np.spec.policyTypes ?? ['Ingress']).includes('Ingress')
    && selects(np.spec.podSelector, dst)
    && ((np.spec.ingress ?? []) as Doc[]).some((r) => {
      const fromOk = !r.from || (r.from as Doc[]).some((f) => f.podSelector && !f.namespaceSelector && selects(f.podSelector, src));
      const portOk = !r.ports || (r.ports as Doc[]).some((p) => Number(p.port) === port);
      return fromOk && portOk;
    }));
}
