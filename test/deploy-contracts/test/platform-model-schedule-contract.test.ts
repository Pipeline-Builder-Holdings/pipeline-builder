// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The self-hosted Platform model's schedule: two CronJobs that scale it to 1
 * thirty minutes BEFORE the window (PLATFORM_MODEL_SCHEDULE_UP) opens and to 0
 * fifteen minutes AFTER it (PLATFORM_MODEL_SCHEDULE_DOWN) closes. The window
 * itself is resolved once by pb_platform_model_env (deploy/bin/platform-model.sh)
 * and enforced by the services; platform-model-contract covers the resolver.
 *
 * On eks this is the largest single lever on the bill — platform-model owns a
 * dedicated GPU node (~$587/month of g6.xlarge at 24/7), and scaling the Deployment
 * to 0 is what lets Karpenter take the node away. On ec2 it frees RAM on the
 * shared instance and saves nothing.
 *
 * Everything asserted here fails SILENTLY and EXPENSIVELY, which is the whole
 * reason it is a test:
 *
 *   - SWAPPED REPLICA COUNTS. `--replicas=0` on the up-job and `1` on the
 *     down-job is a one-character-per-side edit that reads fine, applies
 *     cleanly, and holds a GPU node overnight while making Ask unusable all
 *     day. Nothing else in the stack would notice.
 *   - AN INVERTED WINDOW (down before up). Same outcome, no error anywhere.
 *   - A PINNED `replicas` ON platform-model. With one, every apply of the tree
 *     resets the count to 1 — so a deploy at 02:00 UTC brings the GPU node up
 *     and holds it until the next down-job. The schedule looks installed and
 *     silently does not hold.
 *   - AN UNLABELLED SCALER. Off self-hosted, pb_platform_model_filter drops
 *     every doc labelled app.kubernetes.io/component=platform-model and
 *     pb_platform_model_prune deletes them by that label. A CronJob without it
 *     escapes both and fires daily in a cluster with no platform-model to scale.
 *   - A MISSING SED TOKEN. The schedule is configured from .env, and `schedule`
 *     is a CronJob SPEC field, so it cannot come from a ConfigMap — it is
 *     substituted at apply time. A manifest token with no matching substitution
 *     in the apply script reaches the API server as the literal string
 *     `${PLATFORM_MODEL_SCALE_UP}` and the apply fails; the reverse (a substitution for
 *     a token nothing uses) is dead configuration an operator will still tune.
 *   - DRIFT between the two standalone copies, which is the standing hazard of
 *     this repo's no-shared-base rule.
 */

import { describe, it, expect } from '@jest/globals';
import { read, yamlDocs } from '../src/index.js';

type Doc = Record<string, any>;

/** The two targets that ship the schedule, with the script that applies it. */
const TARGETS = [
  { target: 'deploy/aws/eks', applyScript: 'deploy/aws/eks/bin/setup.sh' },
  { target: 'deploy/aws/ec2', applyScript: 'deploy/aws/ec2/bin/startup.sh' },
] as const;

const SCHEDULE_FILE = 'k8s/platform-model-schedule.yaml';
const TOKENS = ['PLATFORM_MODEL_SCALE_UP', 'PLATFORM_MODEL_SCALE_DOWN', 'PLATFORM_MODEL_SCHEDULE_SUSPEND', 'PLATFORM_MODEL_SCHEDULE_TIMEZONE'] as const;
const LABEL = 'app.kubernetes.io/component';

const docsOf = (target: string) => yamlDocs<Doc>(`${target}/${SCHEDULE_FILE}`);
const cronOf = (docs: Doc[], name: string) => docs.find((d) => d.kind === 'CronJob' && d.metadata.name === name)!;
const scaleArgs = (cj: Doc): string[] => cj.spec.jobTemplate.spec.template.spec.containers[0].args;

/** `--replicas=N` from a kubectl scale argv, or null if it is not there. */
function replicaArg(cj: Doc): number | null {
  const a = scaleArgs(cj).find((x) => x.startsWith('--replicas='));
  return a ? Number(a.slice('--replicas='.length)) : null;
}

/** Minutes-of-day for a `M H * * …` cron, or null when either field is not a plain number. */
function minuteOfDay(cron: string): number | null {
  const [m, h] = cron.trim().split(/\s+/);
  if (!/^\d+$/.test(m ?? '') || !/^\d+$/.test(h ?? '')) return null;
  return Number(h) * 60 + Number(m);
}

/** The raw right-hand side of `KEY=` in an .env file, or undefined. */
function rawEnv(env: string, k: string): string | undefined {
  return env.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1];
}

/** A `KEY=` value as `source` sees it: one layer of matching quotes stripped. */
function envValue(env: string, k: string): string | undefined {
  const v = rawEnv(env, k);
  return v !== undefined && /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v;
}

describe.each(TARGETS)('$target — platform-model schedule', ({ target, applyScript }) => {
  const docs = docsOf(target);

  it('ships all five documents (guards a vacuous pass)', () => {
    expect(docs.map((d) => `${d.kind}/${d.metadata.name}`).sort()).toEqual([
      'CronJob/platform-model-down',
      'CronJob/platform-model-up',
      'Role/platform-model-scaler',
      'RoleBinding/platform-model-scaler',
      'ServiceAccount/platform-model-scaler',
    ]);
  });

  it('is applied by the target (listed in the kustomization)', () => {
    // A manifest that is not in `resources:` is a file nobody renders.
    expect(read(`${target}/k8s/kustomization.yaml`)).toContain('platform-model-schedule.yaml');
  });

  it('scales UP to exactly 1 and DOWN to exactly 0, not the reverse', () => {
    // The failure this exists for: swapping them is invisible and holds a GPU
    // node overnight while leaving Ask unusable in working hours.
    expect(replicaArg(cronOf(docs, 'platform-model-up'))).toBe(1);
    expect(replicaArg(cronOf(docs, 'platform-model-down'))).toBe(0);
  });

  it('targets the platform-model Deployment by name from both jobs', () => {
    for (const name of ['platform-model-up', 'platform-model-down']) {
      const args = scaleArgs(cronOf(docs, name));
      expect(args).toContain('deployment/platform-model');
      expect(args).toContain('pipeline-builder');
    }
  });

  it('takes its times from the resolved window, with no hardcoded cron left behind', () => {
    const up = cronOf(docs, 'platform-model-up');
    const down = cronOf(docs, 'platform-model-down');
    // The SCALE times, not the window: pb_platform_model_env shifts the window
    // -30/+15 minutes, which sed cannot do.
    expect(up.spec.schedule).toBe('${PLATFORM_MODEL_SCALE_UP}');
    expect(down.spec.schedule).toBe('${PLATFORM_MODEL_SCALE_DOWN}');
    // `suspend` carries the resolved on/off switch, inverted by
    // pb_platform_model_env — sed cannot negate, so the polarity flip has to
    // happen in the shell and this token must not be hand-written as a literal.
    expect(up.spec.suspend).toBe('${PLATFORM_MODEL_SCHEDULE_SUSPEND}');
    expect(down.spec.suspend).toBe('${PLATFORM_MODEL_SCHEDULE_SUSPEND}');
    // `spec.timeZone` is what makes a BUSINESS-HOURS window hold across
    // daylight saving. Without it the expressions are read as UTC, so an
    // 08:00-17:00 Eastern day is an hour late for the eight months the US is
    // on EDT — and the services' window would differ from the cluster's,
    // because they read the same variable.
    expect(up.spec.timeZone).toBe('${PLATFORM_MODEL_SCHEDULE_TIMEZONE}');
    expect(down.spec.timeZone).toBe('${PLATFORM_MODEL_SCHEDULE_TIMEZONE}');
  });

  it('has every one of its tokens substituted by the apply script', () => {
    const script = read(applyScript);
    for (const token of TOKENS) {
      // Unsubstituted, the literal `${PLATFORM_MODEL_SCALE_UP}` reaches the API server
      // and the apply of the whole stream fails.
      expect([token, script.includes(`{${token}}|`)]).toEqual([token, true]);
    }
    // And the resolver runs BEFORE the apply, so a bad value fails the deploy
    // rather than being rejected as one doc partway through it.
    expect(script).toMatch(/pb_platform_model_env "\$ENV_FILE" (eks|ec2) >\/dev\/null \|\| exit 1/);
    expect(script.search(/pb_platform_model_env "\$ENV_FILE" (eks|ec2) >/)).toBeLessThan(script.indexOf('pb_apply_manifests "$K8S_DIR"'));
  });

  it('keeps the scaler RBAC least-privilege: one Deployment, by name', () => {
    const role = docs.find((d) => d.kind === 'Role')!;
    // Namespaced Role, never ClusterRole — a scheduler has no business
    // outside its own namespace.
    expect(role.kind).toBe('Role');
    expect(role.rules).toHaveLength(1);
    const [rule] = role.rules;
    expect(rule.apiGroups).toEqual(['apps']);
    expect(rule.resourceNames).toEqual(['platform-model']);
    expect([...rule.resources].sort()).toEqual(['deployments', 'deployments/scale']);
    // No `delete`, and nothing creating pods of its own choosing.
    expect([...rule.verbs].sort()).toEqual(['get', 'patch', 'update']);
  });

  it('grants that Role to the ServiceAccount the jobs actually run as', () => {
    const rb = docs.find((d) => d.kind === 'RoleBinding')!;
    const sa = docs.find((d) => d.kind === 'ServiceAccount')!;
    expect(rb.roleRef.name).toBe(docs.find((d) => d.kind === 'Role')!.metadata.name);
    expect(rb.subjects).toEqual([{ kind: 'ServiceAccount', name: sa.metadata.name, namespace: 'pipeline-builder' }]);
    for (const name of ['platform-model-up', 'platform-model-down']) {
      expect(cronOf(docs, name).spec.jobTemplate.spec.template.spec.serviceAccountName).toBe(sa.metadata.name);
    }
  });

  it('names and LABELS every document platform-model, so a switch away filters and prunes them', () => {
    for (const d of docs) {
      expect([d.metadata.name, /^platform-model(-.*)?$/.test(d.metadata.name)]).toEqual([d.metadata.name, true]);
      expect([d.metadata.name, d.metadata.labels?.[LABEL]]).toEqual([d.metadata.name, 'platform-model']);
    }
  });

  it('runs the scalers unprivileged and read-only', () => {
    for (const name of ['platform-model-up', 'platform-model-down']) {
      const pod = cronOf(docs, name).spec.jobTemplate.spec.template.spec;
      expect(pod.securityContext.runAsNonRoot).toBe(true);
      expect(pod.restartPolicy).toBe('Never');
      const c = pod.containers[0];
      expect(c.securityContext.allowPrivilegeEscalation).toBe(false);
      expect(c.securityContext.readOnlyRootFilesystem).toBe(true);
      expect(c.securityContext.capabilities.drop).toEqual(['ALL']);
      // Digest-pinned like every other image in these trees.
      expect(c.image).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
  });

  it('leaves platform-model with NO pinned `replicas`, or the schedule does not hold', () => {
    const dep = yamlDocs<Doc>(`${target}/k8s/platform-model.yaml`).find((d) => d.kind === 'Deployment' && d.metadata.name === 'platform-model')!;
    expect(dep).toBeDefined();
    // With `replicas` pinned, every apply of this tree resets the count and a
    // deploy inside the off-window silently brings the model back up.
    expect(dep.spec.replicas).toBeUndefined();
  });

  it('declares the window in .env.example: backend default, quoted crons, an IANA zone', () => {
    const env = read(`${target}/.env.example`);
    const value = (k: string) => envValue(env, k);
    // Uncommented and EMPTY: the backend's default (off for bedrock, on for
    // self-hosted), resolved by pb_platform_model_env.
    expect(rawEnv(env, 'PLATFORM_MODEL_SCHEDULE_ENABLED')).toBe('');
    for (const k of ['PLATFORM_MODEL_SCHEDULE_UP', 'PLATFORM_MODEL_SCHEDULE_DOWN']) {
      const v = value(k);
      expect([k, v]).not.toEqual([k, undefined]);
      // `M H * * <days>`: the only shape the services can enforce.
      expect([k, v]).toEqual([k, expect.stringMatching(/^\d{1,2} \d{1,2} \* \* \S+$/)]);
      // QUOTED. setup.sh `source`s the .env, and an unquoted `45 7 * * 1-5`
      // is an env-prefixed COMMAND: bash runs `7` and the provision dies with
      // ".env: line 962: 7: command not found".
      expect([k, rawEnv(env, k)]).toEqual([k, expect.stringMatching(/^(["']).*\1$/)]);
    }
    // An IANA zone, never an abbreviation: "EST" is a fixed -05:00 offset.
    const tz = value('PLATFORM_MODEL_SCHEDULE_TIMEZONE');
    expect(['PLATFORM_MODEL_SCHEDULE_TIMEZONE', tz]).not.toEqual(['PLATFORM_MODEL_SCHEDULE_TIMEZONE', undefined]);
    expect(tz === 'UTC' || /^[A-Za-z_]+\/[A-Za-z_+-]/.test(tz!)).toBe(true);
  });

  it('opens the window before it closes, inside the scaling margins', () => {
    const env = read(`${target}/.env.example`);
    const up = minuteOfDay(envValue(env, 'PLATFORM_MODEL_SCHEDULE_UP')!)!;
    const down = minuteOfDay(envValue(env, 'PLATFORM_MODEL_SCHEDULE_DOWN')!)!;
    expect(up).toBeLessThan(down);
    expect(up).toBeGreaterThanOrEqual(30);
    expect(down).toBeLessThanOrEqual(23 * 60 + 44);
  });
});

describe('platform-model schedule — the two standalone copies do not drift', () => {
  it('renders byte-identical DOCUMENTS in eks and ec2 (headers may differ)', () => {
    // The trees are deliberately standalone (no shared kustomize base), so a
    // drift test is the only thing keeping the specs in step. The prose headers
    // are expected to differ: the saving is real on eks and is not on ec2.
    const [eks, ec2] = [docsOf('deploy/aws/eks'), docsOf('deploy/aws/ec2')];
    expect(ec2).toEqual(eks);
  });

  it('is deleted whole on a switch away, CronJobs and RBAC included', () => {
    // The bug this kind of list once had: a kind missing from the delete leaves
    // CronJobs firing daily against a ServiceAccount that no longer exists.
    const prune = read('deploy/bin/k8s-resources.sh').match(/delete (\S+) -n "\$PB_NAMESPACE" -l app\.kubernetes\.io\/component=platform-model/)![1].split(',');
    for (const k of ['cronjob', 'sa', 'role', 'rolebinding']) expect(prune).toContain(k);
  });
});

describe('platform-model schedule — the scaler can reach the API server', () => {
  // The bug this caught (2026-11-23): the scaler pods (`app: platform-model-scaler`)
  // were in no kube-API egress policy, so `kubectl scale` timed out on the TLS
  // handshake to 10.100.0.1:443 and the GPU was never scaled down. On eks the
  // generated allow-kube-api-endpoints (setup.sh) is needed as well: the
  // control-plane ENIs sit in a range other egress policies `except`.
  const apiEgressApps = (target: string): string[] => {
    const np = yamlDocs<Doc>(`${target}/k8s/networkpolicy.yaml`)
      .find((d) => d.kind === 'NetworkPolicy' && d.metadata.name === 'allow-kube-api-egress')!;
    return (np.spec.podSelector.matchExpressions as Doc[]).flatMap((e) => e.values as string[]);
  };

  it.each(TARGETS.map((t) => t.target))('%s allow-kube-api-egress selects the scaler pods', (target) => {
    const label = cronOf(docsOf(target), 'platform-model-down').spec.jobTemplate.spec.template.metadata.labels.app;
    expect(apiEgressApps(target)).toContain(label);
  });

  it('eks setup.sh allow-kube-api-endpoints selects the same apps as allow-kube-api-egress', () => {
    const setup = read('deploy/aws/eks/bin/setup.sh');
    const block = setup.slice(setup.indexOf('name: allow-kube-api-endpoints'));
    const values = block.match(/values: \[([^\]]*)\]/)![1].split(',').map((s) => s.trim());
    expect([...values].sort()).toEqual([...apiEgressApps('deploy/aws/eks')].sort());
  });
});

/**
 * The window is READ IN PLATFORM_MODEL_SCHEDULE_TIMEZONE (spec.timeZone, default
 * America/New_York), so prose that still calls it "07:45-17:00 UTC" tells an
 * operator the GPU comes up five hours earlier than it does — and the older
 * "CronJob carries no timezone" note tells them to convert a time that is
 * already local.
 */
describe('platform-model schedule — the prose matches the timezone-aware window', () => {
  const PROSE = [
    'deploy/bin/k8s-resources.sh',
    'deploy/aws/eks/.env.example', 'deploy/aws/ec2/.env.example',
    'deploy/aws/eks/k8s/platform-model-schedule.yaml', 'deploy/aws/ec2/k8s/platform-model-schedule.yaml',
    'deploy/aws/eks/k8s/kustomization.yaml', 'deploy/aws/eks/cluster/nodepool.yaml',
    'docs/environment-variables.md', 'docs/aws-deployment.md',
  ];

  it.each(PROSE)('%s never describes the window as UTC', (file) => {
    const text = read(file);
    expect(text.match(/\d\d:\d\d-\d\d:\d\d UTC|CronJob carries no timezone/g)).toBeNull();
  });

  it('no longer claims a failed scale-up goes unalerted (kube-state-metrics runs on both AWS targets)', () => {
    for (const file of ['docs/environment-variables.md', 'deploy/aws/eks/k8s/platform-model-schedule.yaml', 'deploy/aws/ec2/k8s/platform-model-schedule.yaml']) {
      expect([file, /no kube-state-metrics|neither tree runs kube-state-metrics/.test(read(file))]).toEqual([file, false]);
    }
  });
});
