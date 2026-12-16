// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ask-agent's deployment, on every target:
 *
 *  - SHUTDOWN: an Ask turn or how-to stream runs up to SSE_STREAM_TIMEOUT_MS,
 *    so the pod's grace period sits above ask-agent's own shutdown budget
 *    (SSE_STREAM_TIMEOUT_MS + 10 s, api/ask-agent/src/config.ts), which sits
 *    above the longest stream. Below it, every rollout, scale-down and node
 *    recycle cut live answers after their aiCalls slot was spent.
 *  - SCALING: Ask turns and proxied Bedrock calls are I/O-bound waits that never
 *    move CPU, so ask-agent scales (KEDA) on `ask_inflight_requests`, with CPU
 *    as a second trigger.
 *  - COMPOSE ENV: every ASK_* knob the docs list reaches ask-agent on docker
 *    (the k8s targets get them through app-env), and the org-key cache TTL only
 *    reaches the services that resolve an org key.
 */
import { describe, it, expect } from '@jest/globals';
import { parseDocument } from 'yaml';
import { K8S_TARGETS, read, yamlDocs } from '../src/index.js';

type Doc = Record<string, any>;

/** The default SSE_STREAM_TIMEOUT_MS (pipeline-core CoreConstants) and ask-agent's budget above it. */
const SSE_STREAM_TIMEOUT_S = 300;
const ASK_SHUTDOWN_BUDGET_S = SSE_STREAM_TIMEOUT_S + 10;

const compose = () => parseDocument(read('deploy/local/docker/docker-compose.yml'), { merge: true }).toJSON() as Doc;
const rawCompose = () => parseDocument(read('deploy/local/docker/docker-compose.yml')).toJSON() as Doc;
const seconds = (v: string) => {
  const m = /^(\d+)(s|m)$/.exec(String(v));
  return m ? Number(m[1]) * (m[2] === 'm' ? 60 : 1) : NaN;
};

describe('the shutdown budget covers the longest Ask request', () => {
  it('ask-agent\'s own budget is above SSE_STREAM_TIMEOUT_MS (api/ask-agent/src/config.ts)', () => {
    const cfg = read('api/ask-agent/src/config.ts');
    expect(cfg).toMatch(/return Math\.max\(CoreConstants\.SSE_STREAM_TIMEOUT_MS, AI_ROUTE_TIMEOUT_MS\) \+ 10_000;/);
    expect(read('packages/pipeline-core/src/config/app-config.ts')).toMatch(/SSE_STREAM_TIMEOUT_MS = envInt\('SSE_STREAM_TIMEOUT_MS', 300_000/);
    // AI_ROUTE_TIMEOUT_MS = AI_REQUEST_TIMEOUT_MS + 15 s = 135 s by default: under the stream budget.
    expect(read('packages/ai-core/src/config.ts')).toMatch(/envInt\('AI_REQUEST_TIMEOUT_MS', 120_000/);
    expect(read('packages/ai-core/src/ai-call.ts')).toMatch(/AI_ROUTE_TIMEOUT_MS = AI_REQUEST_TIMEOUT_MS \+ 15_000/);
  });

  it.each(K8S_TARGETS)('%s: terminationGracePeriodSeconds is above the budget', (target) => {
    const d = yamlDocs<Doc>(`${target}/k8s/ask-agent.yaml`).find((x) => x.kind === 'Deployment')!;
    expect(d.spec.template.spec.terminationGracePeriodSeconds).toBeGreaterThan(ASK_SHUTDOWN_BUDGET_S);
  });

  it('docker: stop_grace_period is above the budget', () => {
    expect(seconds(compose().services['ask-agent'].stop_grace_period)).toBeGreaterThan(ASK_SHUTDOWN_BUDGET_S);
  });
});

describe.each(K8S_TARGETS)('%s: ask-agent scales on what it has in flight', (target) => {
  const docs = () => yamlDocs<Doc>(`${target}/k8s/ask-agent.yaml`);

  it('has no plain CPU HorizontalPodAutoscaler (KEDA owns the HPA)', () => {
    expect(docs().some((d) => d.kind === 'HorizontalPodAutoscaler')).toBe(false);
  });

  it('a KEDA ScaledObject scales the Deployment on ask_inflight_requests, with CPU as a second trigger', () => {
    const so = docs().find((d) => d.kind === 'ScaledObject')!;
    expect(so).toBeDefined();
    expect(so.spec.scaleTargetRef.name).toBe('ask-agent');
    const prom = so.spec.triggers.find((t: Doc) => t.type === 'prometheus');
    expect(prom.metadata.query).toContain('ask_inflight_requests');
    expect(Number(prom.metadata.threshold)).toBeGreaterThan(0);
    expect(so.spec.triggers.find((t: Doc) => t.type === 'cpu')).toBeDefined();
    expect(so.spec.triggers.some((t: Doc) => t.type === 'memory')).toBe(false);
    // Prometheus unavailable (or dropped by LEAN on ec2): hold the floor, never drain.
    expect(so.spec.fallback.replicas).toBeGreaterThanOrEqual(so.spec.minReplicaCount);
  });
});

describe('docker compose: ask-agent\'s env', () => {
  const KNOBS = [
    'ASK_RATE_LIMIT_PER_MIN', 'ASK_AVAILABILITY_RATE_LIMIT_PER_MIN', 'ASK_DRAFT_OUTCOME_RATE_LIMIT_PER_MIN',
    'ASK_MAX_OUTPUT_TOKENS', 'ASK_MAX_TURN_GENERATIONS', 'ASK_AGENT_MAX_STEPS',
    'ASK_HTTP_TIMEOUT_MS', 'ASK_HTTP_MAX_RESPONSE_BYTES', 'ASK_DRAFT_OUTCOME_TIMEOUT_MS',
    'BEDROCK_PROXY_MAX_IN_FLIGHT_PER_CALLER',
  ];

  it('passes every ask-agent knob through, blank = the code default', () => {
    const env = compose().services['ask-agent'].environment;
    for (const k of KNOBS) expect([k, env[k]]).toEqual([k, `\${${k}:-}`]);
  });

  it('every knob is read by ask-agent\'s config', () => {
    const cfg = read('api/ask-agent/src/config.ts');
    for (const k of KNOBS) expect([k, cfg.includes(`'${k}'`)]).toEqual([k, true]);
  });

  it('the org-key cache TTL reaches only the services that resolve an org key', () => {
    expect(Object.keys(rawCompose()['x-ai-env'])).not.toContain('ORG_AI_KEY_TTL_MS');
    const services = compose().services;
    for (const name of ['ask-agent', 'message']) expect([name, services[name].environment.ORG_AI_KEY_TTL_MS]).toEqual([name, undefined]);
    for (const name of ['pipeline', 'plugin', 'reporting']) expect([name, services[name].environment.ORG_AI_KEY_TTL_MS]).toEqual([name, '${ORG_AI_KEY_TTL_MS:-}']);
  });
});
