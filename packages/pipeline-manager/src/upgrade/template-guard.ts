// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The self-upgrade job's static checks on what a NEW release asks
 * CloudFormation to do. Pure functions over parsed templates:
 *
 * {@link guardTemplate} — the rendered template, against the live one:
 * - every protected resource ({@link PROTECTED_IDS}) is REPLACED by its live
 *   definition; the conditions, parameters and resources those definitions
 *   (and the effective permissions boundary) depend on must be unchanged;
 * - no Transform / unknown top-level section; no IAM user, group, access key,
 *   instance profile, inline Policy or new managed policy; no custom resource,
 *   nested stack, macro or Lambda layer;
 * - a resource type the live stack does not have → UPGRADE_NEEDS_OPERATOR, as
 *   is a new parameter without a default;
 * - every role but UpgradeRole carries exactly the live effective boundary;
 *   trust policies name only allowlisted services; every other Allow
 *   principal is an allowlisted service, the account itself or a connector
 *   role of the stack — `*` only on the Function URL permissions and the IP-
 *   conditioned API policy;
 * - functions run zip code inline (ZipFile), no image, S3 code or layers, as a
 *   connector role; build projects as a connector role; nothing outside the
 *   machinery references UpgradeRole / UpgradeLogGroup, and
 *   ConnectorBoundaryPolicy only as a boundary.
 *
 * {@link checkChangeSet} — the described change set: no change to a protected
 * resource, no replacement or removal of the endpoint, grant key or queues.
 *
 * {@link stackPolicyLocked} — the stack policy carries setup-account's lock.
 */

import type { RunnerUpgradeErrorCode } from '@pipeline-builder/api-core/pipeline-runners';
import { SELF_UPGRADE_PROTECTED } from '../utils/account-template.js';

/** The self-upgrade machinery (account-template.ts SELF_UPGRADE_PROTECTED). */
export const PROTECTED_IDS: readonly string[] = SELF_UPGRADE_PROTECTED;

/** Resources a change set may never replace or remove (their identity is registered with the platform, or holds data). */
export const NEVER_REPLACED: readonly string[] = ['FunctionUrl', 'RunnerApi', 'DeployGrantKey', 'EventQueue', 'EventDeadLetterQueue'];

/** The services a role may trust / a resource policy may admit. */
export const ALLOWED_SERVICE_PRINCIPALS: readonly string[] = ['lambda.amazonaws.com', 'codebuild.amazonaws.com', 'events.amazonaws.com', 'apigateway.amazonaws.com'];

/** The Lambda permissions that may be public (the Function URL, AuthType NONE: the runner authenticates every request itself). */
const PUBLIC_LAMBDA_PERMISSIONS = ['FunctionUrlPermission', 'FunctionUrlInvokePermission'];
/** The REST API whose resource policy may name `*`, only under a source-IP condition. */
const IP_CONDITIONED_API = 'RunnerApi';

const TOP_LEVEL = new Set(['AWSTemplateFormatVersion', 'Description', 'Metadata', 'Parameters', 'Rules', 'Mappings', 'Conditions', 'Resources', 'Outputs']);

const REFUSED_TYPES = new Set([
  'AWS::IAM::User', 'AWS::IAM::Group', 'AWS::IAM::AccessKey', 'AWS::IAM::Policy', 'AWS::IAM::InstanceProfile',
  'AWS::IAM::UserToGroupAddition', 'AWS::IAM::RolePolicy', 'AWS::IAM::UserPolicy', 'AWS::IAM::GroupPolicy',
  'AWS::IAM::OIDCProvider', 'AWS::IAM::SAMLProvider', 'AWS::IAM::ServerCertificate', 'AWS::IAM::VirtualMFADevice',
  'AWS::IAM::ServiceLinkedRole', 'AWS::Lambda::LayerVersion', 'AWS::Lambda::LayerVersionPermission',
  'AWS::CloudFormation::Stack', 'AWS::CloudFormation::StackSet', 'AWS::CloudFormation::CustomResource',
  'AWS::CloudFormation::Macro', 'AWS::CloudFormation::HookVersion', 'AWS::CloudFormation::HookDefaultVersion',
  'AWS::CloudFormation::ResourceVersion', 'AWS::CloudFormation::ResourceDefaultVersion', 'AWS::CloudFormation::ModuleVersion',
  'AWS::CloudFormation::TypeActivation', 'AWS::CloudFormation::PublicTypeVersion', 'AWS::CloudFormation::Publisher',
  'AWS::CloudFormation::LambdaHook', 'AWS::CloudFormation::GuardHook', 'AWS::Serverless::Application',
]);

type Tpl = Record<string, any>;
type GuardCode = Extract<RunnerUpgradeErrorCode, 'UPGRADE_TEMPLATE_REFUSED' | 'UPGRADE_NEEDS_OPERATOR'>;
export type GuardResult = { ok: true; template: Tpl } | { ok: false; code: GuardCode; reason: string };

class Refusal extends Error {
  constructor(readonly code: GuardCode, reason: string) { super(reason); }
}
const refuse = (reason: string): never => { throw new Refusal('UPGRADE_TEMPLATE_REFUSED', reason); };
const needsOperator = (reason: string): never => { throw new Refusal('UPGRADE_NEEDS_OPERATOR', reason); };

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}

interface Refs { names: Set<string>; conditions: Set<string> }

/** Every logical id / parameter (Ref, GetAtt, Sub) and condition (Fn::If, Condition) `node` names. */
function collectRefs(node: unknown, out: Refs = { names: new Set(), conditions: new Set() }): Refs {
  if (Array.isArray(node)) { for (const n of node) collectRefs(n, out); return out; }
  if (!isObj(node)) return out;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'Ref' && typeof v === 'string') {out.names.add(v);} else if (k === 'Fn::GetAtt') {
      const id = Array.isArray(v) ? v[0] : typeof v === 'string' ? v.split('.')[0] : undefined;
      if (typeof id === 'string') out.names.add(id);
      else collectRefs(v, out);
    } else if (k === 'Fn::Sub') {
      const str = Array.isArray(v) ? v[0] : v;
      if (typeof str === 'string') for (const m of str.matchAll(/\$\{([^}!][^}]*)\}/g)) out.names.add(m[1]!.split('.')[0]!.trim());
      if (Array.isArray(v)) collectRefs(v[1], out);
    } else if (k === 'Fn::If' && Array.isArray(v)) {
      if (typeof v[0] === 'string') out.conditions.add(v[0]);
      collectRefs(v.slice(1), out);
    } else if (k === 'Condition' && typeof v === 'string') {out.conditions.add(v);} else {collectRefs(v, out);}
  }
  for (const n of [...out.names]) if (n.startsWith('AWS::')) out.names.delete(n);
  return out;
}

/** A resource's references, its own Condition and DependsOn included. */
function resourceRefs(r: Tpl): Refs {
  const refs = collectRefs(r.Properties);
  if (typeof r.Condition === 'string') refs.conditions.add(r.Condition);
  for (const d of r.DependsOn === undefined ? [] : asArray(r.DependsOn)) if (typeof d === 'string') refs.names.add(d);
  return refs;
}

/** Close `conditions` over the conditions (and parameters) their definitions use. */
function closeConditions(tpl: Tpl, conditions: Set<string>, params: Set<string>): void {
  const queue = [...conditions];
  while (queue.length > 0) {
    const c = queue.pop()!;
    const def = tpl.Conditions?.[c];
    if (def === undefined) continue;
    const refs = collectRefs(def);
    for (const n of refs.names) params.add(n);
    for (const d of refs.conditions) if (!conditions.has(d)) { conditions.add(d); queue.push(d); }
  }
}

/** Does `node` contain {Ref: id} / GetAtt id / ${id} anywhere? */
const references = (node: unknown, id: string) => collectRefs(node).names.has(id);

/** `{Fn::GetAtt: [X, 'Arn']}` or `{Ref: X}` → X. */
function roleTarget(v: unknown): string | undefined {
  if (!isObj(v)) return undefined;
  if (Array.isArray(v['Fn::GetAtt']) && v['Fn::GetAtt'][1] === 'Arn' && typeof v['Fn::GetAtt'][0] === 'string') return v['Fn::GetAtt'][0];
  if (typeof v.Ref === 'string') return v.Ref;
  return undefined;
}

const ACCOUNT_ROOT_SUBS = new Set(['arn:${AWS::Partition}:iam::${AWS::AccountId}:root', '${AWS::AccountId}']);

/** Every policy statement inside a resource's properties (anything with Effect + Principal / NotPrincipal). */
function statementsIn(node: unknown, out: Array<Record<string, any>> = []): Array<Record<string, any>> {
  if (Array.isArray(node)) { for (const n of node) statementsIn(n, out); return out; }
  if (!isObj(node)) return out;
  if ('Effect' in node && ('Principal' in node || 'NotPrincipal' in node)) out.push(node);
  // Statements nest under Fn::If too.
  for (const v of Object.values(node)) statementsIn(v, out);
  return out;
}

/**
 * Guard the rendered template. On success returns the template to deploy (the
 * rendered one with every protected resource replaced by its live definition).
 */
export function guardTemplate(rendered: Tpl, live: Tpl, liveParameterKeys: Iterable<string>): GuardResult {
  try {
    return { ok: true, template: guard(rendered, live, new Set(liveParameterKeys)) };
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, code: e.code, reason: e.message };
    return { ok: false, code: 'UPGRADE_TEMPLATE_REFUSED', reason: `template unreadable: ${(e as Error).message}` };
  }
}

function guard(renderedIn: Tpl, live: Tpl, liveParams: Set<string>): Tpl {
  if (!isObj(renderedIn) || !isObj(renderedIn.Resources)) refuse('the rendered template has no Resources');
  if (!isObj(live) || !isObj(live.Resources)) refuse('the live template has no Resources');
  const tpl = JSON.parse(JSON.stringify(renderedIn)) as Tpl;
  for (const k of Object.keys(tpl)) if (!TOP_LEVEL.has(k)) refuse(`the template has a ${k} section`);
  const resources = tpl.Resources as Record<string, Tpl>;
  const liveResources = live.Resources as Record<string, Tpl>;

  // 1. The machinery: live definitions, and everything they stand on unchanged.
  const effectiveBoundary = liveResources.RunnerRole?.Properties?.PermissionsBoundary;
  if (!references(effectiveBoundary, 'ConnectorBoundaryPolicy')) refuse('the live connector roles do not carry ConnectorBoundaryPolicy');
  const frozenConditions = new Set<string>();
  const frozenParams = new Set<string>();
  const frozenResources = new Set<string>();
  for (const ref of [collectRefs(effectiveBoundary), ...PROTECTED_IDS.map((id) => {
    const def = liveResources[id];
    if (!def) refuse(`the live stack has no ${id}: self-upgrade is not set up`);
    return resourceRefs(def!);
  })]) {
    for (const c of ref.conditions) frozenConditions.add(c);
    for (const n of ref.names) (live.Parameters?.[n] !== undefined ? frozenParams : frozenResources).add(n);
  }
  closeConditions(live, frozenConditions, frozenParams);
  for (const c of frozenConditions) {
    if (!same(tpl.Conditions?.[c], live.Conditions?.[c])) needsOperator(`the release changes condition ${c}, which the self-upgrade machinery depends on`);
  }
  for (const p of frozenParams) if (tpl.Parameters?.[p] === undefined) needsOperator(`the release removes parameter ${p}, which the self-upgrade machinery depends on`);
  for (const id of PROTECTED_IDS) resources[id] = JSON.parse(JSON.stringify(liveResources[id]));
  for (const r of frozenResources) {
    if (PROTECTED_IDS.includes(r)) continue;
    if (resources[r]?.Type !== liveResources[r]?.Type) needsOperator(`the release removes or retypes ${r}, which the self-upgrade machinery depends on`);
  }

  // 2. Types.
  const liveTypes = new Set(Object.values(liveResources).map((r) => r.Type));
  const roles = new Set(Object.entries(resources).filter(([id, r]) => r.Type === 'AWS::IAM::Role' && !PROTECTED_IDS.includes(id)).map(([id]) => id));
  for (const [id, r] of Object.entries(resources)) {
    if (PROTECTED_IDS.includes(id)) continue;
    if (!isObj(r) || typeof r.Type !== 'string') refuse(`${id} has no type`);
    if (REFUSED_TYPES.has(r.Type) || r.Type.startsWith('Custom::')) refuse(`${id} is an ${r.Type}`);
    if (r.Type === 'AWS::IAM::ManagedPolicy') refuse(`${id} is a new managed policy`);
  }
  for (const [id, r] of Object.entries(resources)) {
    if (!liveTypes.has(r.Type)) needsOperator(`${id} is a ${r.Type}, a type the stack does not have yet`);
  }

  // 3. The upgrade project's StartBuild override Denies (RunnerRole's; with an
  // operator boundary ConnectorBoundaryPolicy's copy is not in effect, so the
  // role's own Denies are what stop a buildspec / image / role / env override):
  // unchanged on RunnerRole, and on any other role that could start that build.
  const overrideDenies = policyStatements(liveResources.RunnerRole).filter(isDeny);
  for (const id of roles) {
    const statements = policyStatements(resources[id]!);
    if (id !== 'RunnerRole' && !statements.some(mayStartUpgradeBuild)) continue;
    for (const deny of overrideDenies) {
      if (!statements.some((st) => same(st, deny))) refuse(`${id} lacks the upgrade project's StartBuild override Deny`);
    }
  }

  // 4. Per resource.
  for (const [id, r] of Object.entries(resources)) {
    if (PROTECTED_IDS.includes(id)) continue;
    const props = (r.Properties ?? {}) as Tpl;
    for (const m of ['UpgradeRole', 'UpgradeLogGroup']) if (references(r, m)) refuse(`${id} references ${m}`);
    const boundary: unknown = props.PermissionsBoundary;
    const rest: Tpl = r.Type === 'AWS::IAM::Role' ? Object.fromEntries(Object.entries(props).filter(([k]) => k !== 'PermissionsBoundary')) : props;
    if (references(rest, 'ConnectorBoundaryPolicy') || references(r.DependsOn ?? null, 'ConnectorBoundaryPolicy')) {
      refuse(`${id} uses ConnectorBoundaryPolicy other than as a permissions boundary`);
    }
    if (r.Type === 'AWS::IAM::Role') {
      if (!same(boundary, effectiveBoundary)) refuse(`${id} does not carry the effective permissions boundary`);
      for (const st of statementsIn(props.AssumeRolePolicyDocument)) checkTrust(id, st);
      for (const st of statementsIn(rest.Policies)) checkPrincipal(id, st, roles);
    } else {
      for (const st of statementsIn(props)) checkPrincipal(id, st, roles);
    }
    if (r.Type === 'AWS::Lambda::Permission') {
      const p = props.Principal;
      const ok = (typeof p === 'string' && ALLOWED_SERVICE_PRINCIPALS.includes(p)) || (p === '*' && PUBLIC_LAMBDA_PERMISSIONS.includes(id));
      if (!ok) refuse(`${id} grants invoke to ${JSON.stringify(p)}`);
    }
    if (r.Type === 'AWS::Lambda::Function') {
      const code = props.Code;
      if (!isObj(code) || Object.keys(code).join() !== 'ZipFile') refuse(`${id}'s code is not inline zip code`);
      if (props.Layers !== undefined) refuse(`${id} has layers`);
      if (props.PackageType !== undefined && props.PackageType !== 'Zip') refuse(`${id} is not a zip package`);
      if (props.ImageConfig !== undefined) refuse(`${id} has an image config`);
      const role = roleTarget(props.Role);
      if (!role || !roles.has(role)) refuse(`${id} does not run as a connector role of the stack`);
    }
    if (r.Type === 'AWS::CodeBuild::Project') {
      const role = roleTarget(props.ServiceRole);
      if (!role || !roles.has(role)) refuse(`${id} does not run as a connector role of the stack`);
    }
  }

  // 5. Parameters.
  for (const [k, p] of Object.entries((tpl.Parameters ?? {}) as Record<string, Tpl>)) {
    if (!liveParams.has(k) && (!isObj(p) || p.Default === undefined)) needsOperator(`the release adds parameter ${k} without a default`);
  }
  return tpl;
}

/** A role's inline policy statements (as written: an Fn::If-wrapped one stays wrapped). */
function policyStatements(role: Tpl | undefined): unknown[] {
  const policies = role?.Properties?.Policies;
  if (!Array.isArray(policies)) return [];
  return policies.flatMap((p) => {
    const st = isObj(p) ? p.PolicyDocument?.Statement : undefined;
    return st === undefined ? [] : asArray(st);
  });
}

/** Both branches of an Fn::If statement, or the statement itself. */
function branches(st: unknown): Array<Record<string, any>> {
  if (isObj(st) && Array.isArray(st['Fn::If'])) return st['Fn::If'].slice(1).flatMap(branches);
  return isObj(st) && !('Ref' in st) ? [st] : [];
}
const isDeny = (st: unknown) => branches(st).some((b) => b.Effect === 'Deny');

/** An IAM wildcard pattern (`*`, `?`) as a case-insensitive regex. */
const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
const UPGRADE_PROJECT_SAMPLE = 'arn:aws:codebuild:us-east-1:111122223333:project/pipeline-builder-runner-upgrade-00000000-0000-4000-8000-000000000000';

/** Could this statement Allow codebuild:StartBuild on the upgrade project? (Conservative: unknown shapes count.) */
function mayStartUpgradeBuild(st: unknown): boolean {
  return branches(st).some((b) => {
    if (b.Effect !== 'Allow') return false;
    const action = 'NotAction' in b || asArray(b.Action).some((a) => typeof a !== 'string' || glob(a).test('codebuild:StartBuild'));
    if (!action) return false;
    if ('NotResource' in b) return true;
    return asArray(b.Resource).some(resourceMayBeUpgradeProject);
  });
}

function resourceMayBeUpgradeProject(r: unknown): boolean {
  if (typeof r === 'string') return glob(r).test(UPGRADE_PROJECT_SAMPLE);
  if (!isObj(r)) return true;
  if (typeof r['Fn::Sub'] === 'string') return glob(r['Fn::Sub'].replace(/\$\{[^}]*\}/g, '*')).test(UPGRADE_PROJECT_SAMPLE);
  if (Array.isArray(r['Fn::If'])) return r['Fn::If'].slice(1).some(resourceMayBeUpgradeProject);
  if (references(r, 'UpgradeProject')) return true;
  // A Ref / GetAtt of another resource names that resource, not the upgrade project.
  return !(typeof r.Ref === 'string' || Array.isArray(r['Fn::GetAtt']));
}

/** A trust policy statement: Allow only allowlisted services. */
function checkTrust(id: string, st: Record<string, any>): void {
  if (st.Effect !== 'Allow') return;
  if ('NotPrincipal' in st) refuse(`${id}'s trust policy uses NotPrincipal`);
  const p = st.Principal;
  if (!isObj(p) || Object.keys(p).join() !== 'Service') refuse(`${id}'s trust policy admits ${JSON.stringify(p)}`);
  for (const s of asArray(p.Service)) {
    if (typeof s !== 'string' || !ALLOWED_SERVICE_PRINCIPALS.includes(s)) refuse(`${id}'s trust policy admits service ${JSON.stringify(s)}`);
  }
}

/** A resource policy statement: Allow only allowlisted services, the account itself or the stack's connector roles. */
function checkPrincipal(id: string, st: Record<string, any>, roles: Set<string>): void {
  if (st.Effect !== 'Allow') return;
  if ('NotPrincipal' in st) refuse(`${id} has a NotPrincipal Allow`);
  const p = st.Principal;
  if (p === undefined) return;
  if (p === '*' || (isObj(p) && p.AWS === '*')) {
    const ipConditioned = id === IP_CONDITIONED_API && isObj(st.Condition) && isObj(st.Condition.IpAddress) && st.Condition.IpAddress['aws:SourceIp'] !== undefined
      && Object.keys(st.Condition).join() === 'IpAddress';
    if (!ipConditioned) refuse(`${id} allows any principal`);
    return;
  }
  if (!isObj(p)) refuse(`${id} has principal ${JSON.stringify(p)}`);
  for (const [kind, v] of Object.entries(p)) {
    for (const x of asArray(v)) {
      if (kind === 'Service' && typeof x === 'string' && ALLOWED_SERVICE_PRINCIPALS.includes(x)) continue;
      if (kind === 'AWS' && isObj(x)) {
        if (typeof x['Fn::Sub'] === 'string' && ACCOUNT_ROOT_SUBS.has(x['Fn::Sub'])) continue;
        if (x.Ref === 'AWS::AccountId') continue;
        const role = roleTarget(x);
        if (role && Array.isArray(x['Fn::GetAtt']) && roles.has(role)) continue;
      }
      refuse(`${id} admits ${kind} principal ${JSON.stringify(x)}`);
    }
  }
}

export type ChangeSetVerdict = { ok: true } | { ok: false; code: 'UPGRADE_TEMPLATE_REFUSED'; reason: string };

/** DescribeChangeSet's `Changes`: nothing touches the machinery, nothing replaces / removes the endpoint, key or queues. */
export function checkChangeSet(changes: readonly unknown[]): ChangeSetVerdict {
  for (const c of changes) {
    const rc = isObj(c) ? c.ResourceChange : undefined;
    const id = isObj(rc) ? rc.LogicalResourceId : undefined;
    if (typeof id !== 'string') return { ok: false, code: 'UPGRADE_TEMPLATE_REFUSED', reason: 'the change set has a change without a logical id' };
    if (PROTECTED_IDS.includes(id)) return { ok: false, code: 'UPGRADE_TEMPLATE_REFUSED', reason: `the change set changes ${id}` };
    if (NEVER_REPLACED.includes(id) && (rc!.Action === 'Remove' || rc!.Replacement === 'True' || rc!.Replacement === 'Conditional')) {
      return { ok: false, code: 'UPGRADE_TEMPLATE_REFUSED', reason: `the change set would ${rc!.Action === 'Remove' ? 'remove' : 'replace'} ${id}` };
    }
  }
  return { ok: true };
}

/**
 * Does the stack policy (GetStackPolicy's body, a JSON string, or parsed)
 * carry setup-account's lock — an unconditional Deny of `Update:*` covering
 * every protected resource?
 */
export function stackPolicyLocked(policy: unknown): boolean {
  let doc: unknown = policy;
  if (typeof policy === 'string') {
    try { doc = JSON.parse(policy); } catch { return false; }
  }
  if (!isObj(doc) || !Array.isArray(doc.Statement)) return false;
  const covered = new Set<string>();
  for (const st of doc.Statement) {
    if (!isObj(st) || st.Effect !== 'Deny' || st.Condition !== undefined || 'NotResource' in st || 'NotAction' in st) continue;
    if (st.Principal !== '*') continue;
    if (!asArray(st.Action).includes('Update:*')) continue;
    for (const r of asArray(st.Resource)) if (typeof r === 'string') covered.add(r);
  }
  if (covered.has('*') || covered.has('LogicalResourceId/*')) return true;
  return PROTECTED_IDS.every((id) => covered.has(`LogicalResourceId/${id}`));
}
