// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The cross-account runner catalog is the one contract four codebases share
 * (the pipeline service, the runner Lambda, the CLI, the dashboard). These
 * assertions hold its internal invariants and the property that lets the
 * browser and the Lambda bundle import it: no runtime imports at all.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from '@jest/globals';
import * as catalog from '../src/types/pipeline-runners.js';
import {
  EXPECTED_OUTCOMES, isRunnerErrorCode, isTerminalExecutionStatus, PENDING_RUN_REQUEST_STATUSES, RUN_REQUEST_ACTIONS,
  RUN_REQUEST_MAX_LIFETIME_SECONDS, RUN_REQUEST_STATUSES, RUN_REQUEST_TTL_MS, RUNNER_ACTIONS, RUNNER_API_ERROR_CODES,
  RUNNER_ERROR_CODES, RUNNER_ERRORS, RUNNER_OUTCOMES, RUNNER_REPLY_ERROR_CODES, runnerErrorStatus,
  RUNNER_DELIVERY_FAILURE_CLASSES, TERMINAL_RUN_REQUEST_STATUSES,
  PUBLISHED_RUNNER_KEY_STATES, RUNNER_KEY_STATES, RUNNER_KEY_MODES, RUNNER_LINK_STATUSES,
  RUNNER_KEY_ACTIVATION_DELAY_MS, RUNNER_KEY_RETIRE_WINDOW_MS, RUNNER_KEY_CACHE_MS, RUNNER_JWKS_CACHE_SECONDS,
  RUNNER_KEY_INVALIDATION_CHANNEL, RUNNER_TUNABLE_DEFAULTS, RUNNER_TUNABLE_MINIMUMS, UNREACHABLE_AFTER_FAILURES,
  parseRunnerKeyInvalidation, runnerJwksPath, runnerKeyAgeDays, runnerKeyRevokeConfirmation, runnerTunable,
} from '../src/types/pipeline-runners.js';

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('pipeline-runners catalog', () => {
  it('imports nothing at runtime (the browser and the runner Lambda bundle load it)', () => {
    const src = readFileSync(join(pkgDir, 'src/types/pipeline-runners.ts'), 'utf-8');
    const imports = [...src.matchAll(/^import\s+(type\s+)?[^;]*;/gm)];
    expect(imports.every((m) => m[1] !== undefined)).toBe(true);
  });

  it('has no feature gate and no shared JWKS path (per-org keys, per-runner URL)', () => {
    expect(Object.keys(catalog)).not.toContain('RUNNER_FEATURE');
    expect(Object.keys(catalog)).not.toContain('RUNNER_JWKS_PATH');
    expect(isRunnerErrorCode('RUNNERS_NOT_ENABLED')).toBe(false);
  });

  it('splits request statuses into pending, in progress (a runner job running) and terminal, with nothing left over', () => {
    expect([...PENDING_RUN_REQUEST_STATUSES, ...catalog.IN_PROGRESS_RUN_REQUEST_STATUSES, ...TERMINAL_RUN_REQUEST_STATUSES].sort()).toEqual([...RUN_REQUEST_STATUSES].sort());
  });

  it('expects an outcome for every signed action, each a known outcome', () => {
    expect(Object.keys(EXPECTED_OUTCOMES).sort()).toEqual([...RUNNER_ACTIONS].sort());
    for (const outcomes of Object.values(EXPECTED_OUTCOMES)) for (const o of outcomes) expect(RUNNER_OUTCOMES).toContain(o);
    for (const a of RUN_REQUEST_ACTIONS) expect(RUNNER_ACTIONS).toContain(a);
  });

  it('gives every answered code an HTTP status and no recorded code one', () => {
    for (const code of RUNNER_ERROR_CODES) {
      const meta = RUNNER_ERRORS[code];
      expect([code, meta.httpStatus === null]).toEqual([code, meta.category === 'recorded']);
    }
    for (const code of [...RUNNER_API_ERROR_CODES, ...RUNNER_REPLY_ERROR_CODES]) {
      expect(runnerErrorStatus(code)).toBeGreaterThanOrEqual(400);
    }
  });

  it('retries only the runner answers that are transient', () => {
    // RUNNER_ERROR in a runner's own 4xx reply is final (a bare 5xx is retried as a transport failure, whatever its body).
    expect(RUNNER_ERROR_CODES.filter((c) => RUNNER_ERRORS[c].retryable).sort()).toEqual(['DEPLOY_BUSY', 'DUPLICATE', 'NOT_YET_VISIBLE']);
    for (const c of RUNNER_ERROR_CODES) if (RUNNER_ERRORS[c].retryable) expect(RUNNER_ERRORS[c].category).toBe('runner');
  });

  it('partitions the codes by category', () => {
    // + the recorded ones: RUN_REQUEST_EXPIRED, NO_MATCH, RUNNER_NOT_ELIGIBLE, RUNNER_IDENTITY_MISMATCH,
    // UPGRADE_TIMED_OUT, UPGRADE_VERSION_NOT_REPORTED, UPGRADE_JOB_ERROR.
    expect(RUNNER_API_ERROR_CODES.length + RUNNER_REPLY_ERROR_CODES.length + 7).toBe(RUNNER_ERROR_CODES.length);
    expect(RUNNER_ERRORS.RUNNER_NOT_ELIGIBLE).toEqual({ httpStatus: null, retryable: false, category: 'recorded' });
    expect(isRunnerErrorCode('NO_RUNNER')).toBe(true);
    expect(isRunnerErrorCode('toString')).toBe(false);
    expect(isRunnerErrorCode(undefined)).toBe(false);
  });

  it('caps a signed request at the request lifetime', () => {
    expect(RUN_REQUEST_MAX_LIFETIME_SECONDS * 1000).toBe(RUN_REQUEST_TTL_MS);
  });

  it.each([['Succeeded', true], ['in-progress', false], ['CANCELLED', true], ['Stopping', false], [null, false]] as const)(
    'execution status %s terminal = %s', (s, terminal) => {
      expect(isTerminalExecutionStatus(s)).toBe(terminal);
    },
  );
});

describe('delivery failure classes', () => {
  it('are the six classes recorded in lastDeliveryError, none a runner error code', () => {
    expect([...RUNNER_DELIVERY_FAILURE_CLASSES]).toEqual(['dns_nxdomain', 'aws_403_url_gone', 'conn_refused', 'timeout', 'http_5xx', 'http_429']);
    expect(RUNNER_DELIVERY_FAILURE_CLASSES.some((c) => isRunnerErrorCode(c))).toBe(false);
  });
});

describe('per-runner JWKS path', () => {
  it('is keyed by the runner id under the public runner mount', () => {
    expect(runnerJwksPath('0b6f9a52-6a0c-4c39-9d77-1f1f6b1c2e3a')).toBe('/api/pipelines/runner/runners/0b6f9a52-6a0c-4c39-9d77-1f1f6b1c2e3a/jwks.json');
  });

  it('encodes the id so it can never escape its path segment', () => {
    expect(runnerJwksPath('../x')).toBe('/api/pipelines/runner/runners/..%2Fx/jwks.json');
  });
});

describe('signing-key codes', () => {
  it.each(['RUNNER_KEY_UNREADABLE', 'RUNNER_KEY_MISSING', 'RUNNER_KEY_EXISTS', 'RUNNER_KEY_TRANSITION_IN_PROGRESS',
    'RUNNER_KEY_NO_ROTATION', 'RUNNER_KEY_RETIRE_TOO_EARLY', 'RUNNER_KEY_INHERITED', 'RUNNER_KEY_MODE_ROOT_ORG'] as const)(
    '%s is a platform 409, never retried', (code) => {
      expect(RUNNER_ERRORS[code]).toEqual({ httpStatus: 409, retryable: false, category: 'platform' });
      expect(RUNNER_API_ERROR_CODES).toContain(code);
    },
  );

  it('a wrong revoke confirmation is a 400', () => {
    expect(runnerErrorStatus('RUNNER_KEY_CONFIRMATION_MISMATCH')).toBe(400);
  });
});

describe('signing-key catalog', () => {
  it('publishes every state but retired', () => {
    expect([...RUNNER_KEY_STATES]).toEqual(['next', 'active', 'retiring', 'retired']);
    expect([...PUBLISHED_RUNNER_KEY_STATES]).toEqual(RUNNER_KEY_STATES.filter((s) => s !== 'retired'));
    expect([...RUNNER_KEY_MODES]).toEqual(['inherit', 'own']);
    expect([...RUNNER_LINK_STATUSES]).toEqual(['linked', 'unlinked', 'not_found', 'ambiguous', 'checking']);
  });

  it('times a rotation as the plan does: 10 min to sign, 1 h to retire, 60 s caches', () => {
    expect(RUNNER_KEY_ACTIVATION_DELAY_MS).toBe(600_000);
    expect(RUNNER_KEY_RETIRE_WINDOW_MS).toBe(3_600_000);
    expect(RUNNER_KEY_CACHE_MS).toBe(60_000);
    expect(RUNNER_JWKS_CACHE_SECONDS).toBe(60);
    // The activation delay covers the route cache.
    expect(RUNNER_KEY_ACTIVATION_DELAY_MS).toBeGreaterThan(RUNNER_JWKS_CACHE_SECONDS * 1000);
  });

  it('takes the last six characters of the kid as the revoke confirmation', () => {
    expect(runnerKeyRevokeConfirmation('NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs')).toBe('RGC9Xs');
  });

  it('counts whole days of key age, never negative', () => {
    const now = Date.parse('2026-11-19T12:00:00Z');
    expect(runnerKeyAgeDays('2025-11-19T12:00:00Z', now)).toBe(365);
    expect(runnerKeyAgeDays(new Date('2026-11-19T11:00:00Z'), now)).toBe(0);
    expect(runnerKeyAgeDays('2026-11-20T00:00:00Z', now)).toBe(0);
    expect(runnerKeyAgeDays('not a date', now)).toBe(0);
    // An unparseable `now` must not leak NaN into the DTO's ageDays / the age gauge.
    expect(runnerKeyAgeDays('2025-11-19T12:00:00Z', new Date('nope'))).toBe(0);
    expect(runnerKeyAgeDays('2025-11-19T12:00:00Z', Number.NaN)).toBe(0);
  });
});

describe('tunable limits', () => {
  it('ships the plan defaults', () => {
    expect(RUNNER_TUNABLE_DEFAULTS).toEqual({
      RUN_REQUESTS_PER_MINUTE: '6',
      MAX_PENDING_PER_ORG: '500',
      MAX_IN_FLIGHT_PER_RUNNER: '8',
      RUNNER_HEALTH_PING_INTERVAL_SECONDS: '60',
      RUNNER_UNHEALTHY_AFTER_PINGS: '2',
      RUNNER_KEY_MAX_AGE_DAYS: '365',
      DEPLOY_REQUESTS_PER_HOUR: '20',
      MAX_ACTIVE_DEPLOYS_PER_RUNNER: '2',
      RUNNER_DEPLOY_DEADLINE_MINUTES: '120',
      RUNNER_DEPLOY_STATUS_POLL_SECONDS: '30',
      SOURCE_OPTIONS_REQUESTS_PER_MINUTE: '30',
      SOURCE_OPTIONS_CACHE_SECONDS: '60',
    });
    expect(Object.keys(RUNNER_TUNABLE_MINIMUMS).sort()).toEqual(Object.keys(RUNNER_TUNABLE_DEFAULTS).sort());
    for (const [k, v] of Object.entries(RUNNER_TUNABLE_DEFAULTS)) {
      expect(Number(v)).toBeGreaterThanOrEqual(RUNNER_TUNABLE_MINIMUMS[k as keyof typeof RUNNER_TUNABLE_MINIMUMS]);
    }
    expect(UNREACHABLE_AFTER_FAILURES).toBe(3);
  });

  it('reads a valid override and falls back on anything else', () => {
    expect(runnerTunable('MAX_PENDING_PER_ORG', {})).toBe(500);
    expect(runnerTunable('MAX_PENDING_PER_ORG', { MAX_PENDING_PER_ORG: ' 1200 ' })).toBe(1200);
    expect(runnerTunable('MAX_PENDING_PER_ORG', { MAX_PENDING_PER_ORG: '' })).toBe(500);
    expect(runnerTunable('MAX_PENDING_PER_ORG', { MAX_PENDING_PER_ORG: 'lots' }, () => undefined)).toBe(500);
    expect(runnerTunable('MAX_PENDING_PER_ORG', { MAX_PENDING_PER_ORG: '0' }, () => undefined)).toBe(500);
    expect(runnerTunable('RUNNER_HEALTH_PING_INTERVAL_SECONDS', { RUNNER_HEALTH_PING_INTERVAL_SECONDS: '5' }, () => undefined)).toBe(60);
  });

  it('accepts digits only: a fraction, sign, exponent, hex or unit falls back to the default with one warning per value', () => {
    const warnings: string[] = [];
    const warn = (m: string) => { warnings.push(m); };
    for (const raw of ['7.9', '1e3', '0x10', '+20', '-5', '20s', '1_000', 'Infinity']) {
      expect(runnerTunable('MAX_PENDING_PER_ORG', { MAX_PENDING_PER_ORG: raw }, warn)).toBe(500);
    }
    expect(warnings).toHaveLength(8);
    expect(warnings[0]).toMatch(/MAX_PENDING_PER_ORG.*"7\.9".*500/);
    // The same bad value again is not warned twice (settings are re-read per request).
    runnerTunable('MAX_PENDING_PER_ORG', { MAX_PENDING_PER_ORG: '7.9' }, warn);
    expect(warnings).toHaveLength(8);
    // Unset and blank are the default without a warning; plain digits are taken.
    runnerTunable('MAX_PENDING_PER_ORG', {}, warn);
    runnerTunable('MAX_PENDING_PER_ORG', { MAX_PENDING_PER_ORG: '  ' }, warn);
    expect(runnerTunable('MAX_PENDING_PER_ORG', { MAX_PENDING_PER_ORG: '0042' }, warn)).toBe(42);
    expect(warnings).toHaveLength(8);
    // Below the minimum is warned too.
    expect(runnerTunable('MAX_PENDING_PER_ORG', { MAX_PENDING_PER_ORG: '0' }, warn)).toBe(500);
    expect(warnings).toHaveLength(9);
  });
});

describe('RunnerKeyServiceUnavailableError', () => {
  it('is a transient RUNNERS_UNAVAILABLE (never RUNNER_KEY_UNREADABLE), recognised by class or by name', () => {
    const err = new catalog.RunnerKeyServiceUnavailableError('kms_config', 'lookup failed', { cause: new Error('HTTP 503') });
    expect(err).toBeInstanceOf(Error);
    expect(err).toMatchObject({ name: 'RunnerKeyServiceUnavailableError', code: 'RUNNERS_UNAVAILABLE', source: 'kms_config', message: 'lookup failed' });
    expect(catalog.RUNNER_ERRORS[err.code].retryable).toBe(false);
    expect(catalog.isRunnerKeyServiceUnavailable(err)).toBe(true);
    // Another bundle's copy of the class.
    const copy = Object.assign(new Error('x'), { name: 'RunnerKeyServiceUnavailableError', code: 'RUNNERS_UNAVAILABLE' });
    expect(catalog.isRunnerKeyServiceUnavailable(copy)).toBe(true);
    for (const other of [new Error('Unsupported state or unable to authenticate data'), { code: 'RUNNERS_UNAVAILABLE' }, null, 'x']) {
      expect(catalog.isRunnerKeyServiceUnavailable(other)).toBe(false);
    }
    expect(catalog.RUNNER_KEY_SERVICE_SOURCES).toEqual(['kms_config', 'kms']);
  });

  it('carries its own unavailable reason (key_service), never the operator pause', () => {
    const err = new catalog.RunnerKeyServiceUnavailableError('kms', 'throttled');
    expect(err.reason).toBe('key_service');
    expect(catalog.RUNNERS_UNAVAILABLE_REASONS).toEqual(['paused', 'encryption_not_configured', 'key_service']);
  });
});

describe('key invalidation messages', () => {
  it('names one channel', () => {
    expect(RUNNER_KEY_INVALIDATION_CHANNEL).toBe('runner-keys:invalidate');
  });

  it('round-trips both kinds', () => {
    const keys = { v: 1, kind: 'keys', origin: 'pipeline-1', orgIds: ['a', 'b'] } as const;
    const pause = { v: 1, kind: 'pause', origin: 'pipeline-2', paused: true } as const;
    expect(parseRunnerKeyInvalidation(JSON.stringify(keys))).toEqual(keys);
    expect(parseRunnerKeyInvalidation(JSON.stringify(pause))).toEqual(pause);
  });

  it.each([
    'not json', 'null', '[]', '{"v":2,"kind":"keys","origin":"x","orgIds":[]}',
    '{"v":1,"kind":"keys","origin":"x","orgIds":[1]}', '{"v":1,"kind":"keys","orgIds":["a"]}',
    '{"v":1,"kind":"pause","origin":"x","paused":"yes"}', '{"v":1,"kind":"other","origin":"x"}',
  ])('rejects %s', (raw) => {
    expect(parseRunnerKeyInvalidation(raw)).toBeNull();
  });
});

describe('signing-key audit actions', () => {
  it('are remote audit actions the pipeline service may emit', async () => {
    const { isRemoteAuditAction } = await import('../src/types/remote-audit-actions.js');
    for (const a of [
      'pipeline.runner.key.generate', 'pipeline.runner.key.rotate', 'pipeline.runner.key.cancel', 'pipeline.runner.key.finish',
      'pipeline.runner.key.revoke', 'pipeline.runner.key.mode', 'pipeline.runner.key.promote', 'pipeline.runner.key.retire',
      'pipeline.runner.key.system_revoke', 'pipeline.runner.key.reencrypt',
      'pipeline.runner.deliveries.pause', 'pipeline.runner.deliveries.resume', 'pipeline.runner.link.refresh',
    ]) expect([a, isRemoteAuditAction(a)]).toEqual([a, true]);
  });
});

describe('deploy-job protocol metadata (a toolchain release records it from its cdk-synth half)', () => {
  it('reads a whole number >= 1 from the cdk-synth metadata key, as a number or digit string', () => {
    const k = catalog.DEPLOY_JOB_PROTOCOL_METADATA_KEY;
    expect(k).toBe('pb:deploy-job:protocol');
    expect(catalog.deployJobProtocolFromMetadata({ [k]: catalog.DEPLOY_JOB_PROTOCOL_VERSION })).toBe(catalog.DEPLOY_JOB_PROTOCOL_VERSION);
    expect(catalog.deployJobProtocolFromMetadata({ [k]: ' 2 ' })).toBe(2);
  });

  it.each([null, undefined, 'x', {}, { 'pb:deploy-job:protocol': 0 }, { 'pb:deploy-job:protocol': 1.5 }, { 'pb:deploy-job:protocol': '1a' }, { 'pb:deploy-job:protocol': true }])(
    'is null for %p', (metadata) => {
      expect(catalog.deployJobProtocolFromMetadata(metadata)).toBeNull();
    });
});

describe('runner labels and the enable-deploys console link', () => {
  it('a runner name is free text: 1-64 characters after trimming, no control characters, any language', () => {
    for (const ok of ['default', 'Prod — US East', 'a', 'a'.repeat(64), '  padded  ', 'Équipe données', '本番']) {
      expect(catalog.runnerLabelError(ok)).toBeNull();
    }
    for (const bad of ['', '   ', 'a'.repeat(65), 'line\nbreak', 'tab\there', 'nul\u0000', 'bidi\u202e']) {
      expect(catalog.runnerLabelError(bad)).toBe(`name ${catalog.RUNNER_LABEL_MESSAGE}`);
    }
    expect(catalog.normalizeRunnerLabel('  Prod  ')).toBe('Prod');
    expect(catalog.RUNNER_LABEL_MAX_LENGTH).toBe(64);
    expect('RUNNER_LABEL_PATTERN' in catalog).toBe(false);
  });

  it('a name only for display (logs) is stripped of control characters and capped', () => {
    expect(catalog.displayRunnerName('Prod\u0000\n — East')).toBe('Prod — East');
    expect(catalog.displayRunnerName('x'.repeat(200))).toHaveLength(64);
    expect(catalog.displayRunnerName(42)).toBeUndefined();
    expect(catalog.displayRunnerName('\u0000')).toBeUndefined();
  });

  it('the stack region comes from the runner endpoint (Function URL or API Gateway); anything else is unknown', () => {
    expect(catalog.runnerStackRegion('https://abc123.lambda-url.us-east-1.on.aws/')).toBe('us-east-1');
    expect(catalog.runnerStackRegion('https://abc.execute-api.us-gov-west-1.amazonaws.com/prod/run')).toBe('us-gov-west-1');
    expect(catalog.runnerStackRegion('https://abc.execute-api.cn-north-1.amazonaws.com.cn/prod')).toBe('cn-north-1');
    for (const u of [null, undefined, '', 'http://abc123.lambda-url.us-east-1.on.aws/', 'https://runner.example.com/', 'https://a.lambda-url.us-east-1.on.aws.evil.com/']) {
      expect(catalog.runnerStackRegion(u)).toBeNull();
    }
  });

  it('the console URL opens Update stack for the runner stack in its region with the enable-deploy parameters', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const url = catalog.enableDeployConsoleUrl({ runnerId: id, region: 'eu-west-1', orgId: 'org1', registryPullHost: 'pb.example.com' });
    const [origin, hash] = url.split('#');
    expect(origin).toBe('https://eu-west-1.console.aws.amazon.com/cloudformation/home?region=eu-west-1');
    const q = new URLSearchParams(hash!.split('?')[1]);
    expect(hash!.startsWith('/stacks/update/template?')).toBe(true);
    expect(Object.fromEntries(q)).toEqual({
      stackId: `pipeline-builder-runner-${id}`,
      param_EnableDeploy: 'true',
      param_RegistryPullHost: 'pb.example.com',
      param_RegistryCredentialSecretName: 'pipeline-builder/org1/registry-push',
    });
    expect(catalog.enableDeployConsoleUrl({ runnerId: id, region: 'us-gov-east-1', orgId: 'o', registryPullHost: 'h' }))
      .toMatch(/^https:\/\/console\.amazonaws-us-gov\.com\/cloudformation\/home\?region=us-gov-east-1#/);
  });

  it('enableDeployLink needs a stack region and a platform URL; the registry pull host keeps a non-default port', () => {
    const base = { runnerId: 'r', orgId: 'o', functionUrl: 'https://x.lambda-url.us-east-1.on.aws/', regions: ['us-east-1', 'us-west-2'] };
    expect(catalog.enableDeployLink({ ...base, platformBaseUrl: 'https://pb.example.com:8443' })).toMatchObject({
      region: 'us-east-1',
      parameters: { RegistryPullHost: 'pb.example.com:8443' },
      bootstrapRegions: ['us-east-1', 'us-west-2'],
      registrySecretName: 'pipeline-builder/o/registry-push',
    });
    expect(catalog.enableDeployLink({ ...base, platformBaseUrl: 'https://pb.example.com/' })!.parameters.RegistryPullHost).toBe('pb.example.com');
    expect(catalog.enableDeployLink({ ...base, platformBaseUrl: undefined })).toBeNull();
    expect(catalog.enableDeployLink({ ...base, functionUrl: null, platformBaseUrl: 'https://pb' })).toBeNull();
    expect(catalog.enableDeployLink({ ...base, functionUrl: null, regions: ['eu-west-1'], platformBaseUrl: 'https://pb' })!.region).toBe('eu-west-1');
    expect(catalog.cdkBootstrapCommand('eu-west-1')).toBe('pipeline-manager infra bootstrap --region eu-west-1');
    expect(catalog.registryPullCredentialCommand('eu-west-1')).toBe('pipeline-manager infra store-token --scope registry:push --region eu-west-1');
  });
});

describe('runner self-upgrade (actions upgrade / upgrade_status)', () => {
  const runnerId = '0f8fad5b-d9cb-469f-a165-70867728950e';

  it('adds the two actions, gated by upgrade:1 and never recorded as run requests', () => {
    expect(RUNNER_ACTIONS.slice(-2)).toEqual(['upgrade', 'upgrade_status']);
    expect(catalog.UPGRADE_CAPABILITY).toBe('upgrade:1');
    expect(catalog.RUNNER_CAPABILITIES).toContain('upgrade:1');
    expect(Object.keys(catalog.UPGRADE_ACTION_CAPABILITY).sort()).toEqual(['upgrade', 'upgrade_status']);
    expect(Object.isFrozen(catalog.UPGRADE_ACTION_CAPABILITY)).toBe(true);
    expect(EXPECTED_OUTCOMES.upgrade).toEqual(['upgrading']);
    expect(EXPECTED_OUTCOMES.upgrade_status).toEqual(['upgrade_status']);
    expect(RUN_REQUEST_ACTIONS as readonly string[]).not.toContain('upgrade');
    expect(RUN_REQUEST_ACTIONS as readonly string[]).not.toContain('upgrade_status');
    expect(catalog.runnerSupportsAction(['deploy:1', 'events:1'], 'upgrade')).toBe(false);
    expect(catalog.runnerSupportsAction(['upgrade:1'], 'upgrade_status')).toBe(true);
    expect(catalog.parseRunnerCapabilities(['upgrade:1', 'deploy:1', 'upgrade:2'])).toEqual(['deploy:1', 'upgrade:1']);
  });

  it('has the platform, runner and recorded upgrade codes, none retryable on delivery', () => {
    const expected: Record<string, [number | null, string]> = {
      UPGRADE_NOT_ENABLED: [403, 'runner'],
      UPGRADE_IN_PROGRESS: [409, 'runner'],
      UPGRADE_VERSION_REFUSED: [409, 'runner'],
      UPGRADE_BUILD_NOT_FOUND: [404, 'runner'],
      RUNNER_UPGRADE_UNSUPPORTED: [409, 'platform'],
      RUNNER_UP_TO_DATE: [409, 'platform'],
      RUNNER_UPGRADE_TARGET_UNKNOWN: [409, 'platform'],
      RUNNER_UPGRADE_RATE_LIMITED: [429, 'platform'],
      RUNNER_BUSY: [409, 'platform'],
      RUNNER_UPGRADING: [409, 'platform'],
      RUNNER_UPGRADE_TOO_NEW: [409, 'platform'],
      UPGRADE_TIMED_OUT: [null, 'recorded'],
      UPGRADE_VERSION_NOT_REPORTED: [null, 'recorded'],
      UPGRADE_JOB_ERROR: [null, 'recorded'],
    };
    for (const [code, [status, category]] of Object.entries(expected)) {
      expect([code, isRunnerErrorCode(code)]).toEqual([code, true]);
      const meta = RUNNER_ERRORS[code as keyof typeof RUNNER_ERRORS];
      expect([code, meta]).toEqual([code, { httpStatus: status, retryable: false, category }]);
    }
    expect(RUNNER_REPLY_ERROR_CODES).toContain('UPGRADE_IN_PROGRESS');
    expect(RUNNER_API_ERROR_CODES).toContain('RUNNER_UPGRADING');
  });

  it('lists the job stages and result codes in order, OK and DRY_RUN_OK first', () => {
    expect([...catalog.RUNNER_UPGRADE_STAGES]).toEqual(['starting', 'resolving', 'verifying', 'rendering', 'validating', 'updating_stack', 'updating_code', 'done']);
    expect([...catalog.RUNNER_UPGRADE_RESULT_CODES]).toEqual([
      'OK', 'DRY_RUN_OK', 'UPGRADE_VERSION_NOT_FOUND', 'UPGRADE_NOT_NEWER', 'UPGRADE_PRERELEASE_REFUSED', 'UPGRADE_RELEASE_TOO_NEW',
      'UPGRADE_REGISTRY_UNREACHABLE', 'UPGRADE_INTEGRITY_FAILED', 'UPGRADE_SIGNATURE_FAILED', 'UPGRADE_PROVENANCE_FAILED',
      'UPGRADE_PROTOCOL_MISMATCH', 'UPGRADE_JOB_TAMPERED', 'UPGRADE_RENDER_FAILED', 'UPGRADE_TEMPLATE_REFUSED', 'UPGRADE_NEEDS_OPERATOR',
      'UPGRADE_STACK_BUSY', 'UPGRADE_STACK_POLICY_MISSING', 'UPGRADE_STACK_FAILED', 'UPGRADE_CODE_FAILED',
    ]);
    expect(catalog.UPGRADE_RESULT_OK).toBe('OK');
    expect(catalog.UPGRADE_RESULT_DRY_RUN_OK).toBe('DRY_RUN_OK');
    expect([...catalog.RUNNER_UPGRADE_ERROR_CODES]).toEqual(catalog.RUNNER_UPGRADE_RESULT_CODES.slice(2));
  });

  it('gives every job failure a title, a retry flag and whether it needs the operator; no code is in two catalogs', () => {
    for (const code of catalog.RUNNER_UPGRADE_ERROR_CODES) {
      const meta = catalog.RUNNER_UPGRADE_ERRORS[code];
      expect(meta.title.length).toBeGreaterThan(10);
      expect(typeof meta.retryable).toBe('boolean');
      expect(typeof meta.needsOperator).toBe('boolean');
      expect([code, isRunnerErrorCode(code)]).toEqual([code, false]);
      expect([code, catalog.isRunnerDeployErrorCode(code)]).toEqual([code, false]);
    }
    expect(catalog.RUNNER_UPGRADE_ERRORS.UPGRADE_NEEDS_OPERATOR.needsOperator).toBe(true);
    expect(catalog.RUNNER_UPGRADE_ERRORS.UPGRADE_STACK_POLICY_MISSING.needsOperator).toBe(true);
    expect(catalog.RUNNER_UPGRADE_ERRORS.UPGRADE_JOB_TAMPERED.needsOperator).toBe(true);
    expect(catalog.RUNNER_UPGRADE_ERRORS.UPGRADE_REGISTRY_UNREACHABLE).toMatchObject({ retryable: true, needsOperator: false });
    expect(catalog.RUNNER_UPGRADE_ERRORS.UPGRADE_SIGNATURE_FAILED.retryable).toBe(false);
  });

  it('guards result and error codes (unknown, prototype keys and non-strings are not codes)', () => {
    for (const c of ['OK', 'DRY_RUN_OK', 'UPGRADE_CODE_FAILED']) expect([c, catalog.isRunnerUpgradeResultCode(c)]).toEqual([c, true]);
    for (const c of ['toString', 'DEPLOY_JOB_ERROR', 'UPGRADE_TIMED_OUT', 'UPGRADE_JOB_ERROR', '', null, 1]) expect([c, catalog.isRunnerUpgradeResultCode(c)]).toEqual([c, false]);
    expect(catalog.isRunnerUpgradeErrorCode('UPGRADE_PROVENANCE_FAILED')).toBe(true);
    expect(catalog.isRunnerUpgradeErrorCode('OK')).toBe(false);
    expect(catalog.isRunnerUpgradeErrorCode('constructor')).toBe(false);
  });

  it('describes any failed upgrade code: job, recorded, runner refusal, other runner code, unknown', () => {
    expect(catalog.runnerUpgradeFailure(null)).toBeNull();
    expect(catalog.runnerUpgradeFailure('UPGRADE_STACK_FAILED')).toEqual(catalog.RUNNER_UPGRADE_ERRORS.UPGRADE_STACK_FAILED);
    expect(catalog.runnerUpgradeFailure('UPGRADE_TIMED_OUT')).toMatchObject({ retryable: true, needsOperator: false });
    expect(catalog.runnerUpgradeFailure('UPGRADE_VERSION_NOT_REPORTED')).toMatchObject({ needsOperator: true });
    // A build that ended without a job result code (stopped, faulted, the job crashed before it reported one).
    expect(catalog.runnerUpgradeFailure('UPGRADE_JOB_ERROR')).toEqual({ title: 'The upgrade build failed before it reported a result.', retryable: true, needsOperator: false });
    expect(catalog.runnerUpgradeFailure('UPGRADE_NOT_ENABLED')).toMatchObject({ retryable: false, needsOperator: true });
    expect(catalog.runnerUpgradeFailure('SIGNATURE_INVALID')).toMatchObject({ retryable: true, needsOperator: false });
    expect(catalog.runnerUpgradeFailure('SOMETHING_NEW')).toMatchObject({ title: 'The upgrade failed.', retryable: true, needsOperator: false });
  });

  it('names the job env, overrides only the request id and target version, and exports stage + result', () => {
    expect(catalog.UPGRADE_JOB_ENV).toEqual({
      requestId: 'PB_REQUEST_ID', targetVersion: 'PB_TARGET_VERSION', dryRun: 'PB_DRY_RUN', stage: 'PB_UPGRADE_STAGE', result: 'PB_UPGRADE_RESULT',
    });
    expect([...catalog.UPGRADE_JOB_OVERRIDE_ENV]).toEqual(['PB_REQUEST_ID', 'PB_TARGET_VERSION']);
    expect(catalog.UPGRADE_JOB_OVERRIDE_ENV as readonly string[]).not.toContain(catalog.PB_DRY_RUN);
    expect(catalog.PB_DRY_RUN).toBe('PB_DRY_RUN');
    expect([...catalog.UPGRADE_JOB_EXPORTED_VARIABLES]).toEqual(['PB_UPGRADE_STAGE', 'PB_UPGRADE_RESULT']);
    expect(catalog.upgradeProjectName(runnerId)).toBe(`pipeline-builder-runner-upgrade-${runnerId}`);
    expect(catalog.upgradeLogGroupName(runnerId)).toBe(`/aws/codebuild/pipeline-builder-runner-upgrade-${runnerId}`);
    expect(catalog.UPGRADE_BUILD_ID_PATTERN.test(`${catalog.upgradeProjectName(runnerId)}:${runnerId}`)).toBe(true);
    expect(catalog.UPGRADE_BUILD_ID_PATTERN.test(`pipeline-builder-runner-deploy-${runnerId}:${runnerId}`)).toBe(false);
    expect(catalog.UPGRADE_BUILD_ID_PATTERN.test(`${catalog.upgradeProjectName(runnerId)}:x`)).toBe(false);
  });

  it('pins the package, protocol, provenance source and timings', () => {
    expect(catalog.SELF_UPGRADE_PACKAGE).toBe('@pipeline-builder/pipeline-manager');
    expect(catalog.SELF_UPGRADE_PROTOCOL).toBe(1);
    expect(catalog.SELF_UPGRADE_PROVENANCE_REPO).toBe('https://github.com/Pipeline-Builder-Holdings/pipeline-builder');
    expect(catalog.SELF_UPGRADE_PROVENANCE_WORKFLOW).toBe('.github/workflows/release.yml');
    expect(catalog.RUNNER_UPGRADE_POLL_MS).toBe(20_000);
    expect(catalog.RUNNER_UPGRADE_DEADLINE_MS).toBe(45 * 60_000);
    expect(catalog.RUNNER_UPGRADES_PER_HOUR).toBe(3);
    expect(catalog.RUNNER_UPGRADE_UI_POLL_MS).toBe(5_000);
    expect(catalog.RUNNER_UPGRADE_MIN_RELEASE_AGE_HOURS).toBe(24);
    expect([...catalog.RUNNER_UPGRADE_STATES]).toEqual(['requested', 'running', 'succeeded', 'failed']);
    expect([...catalog.IN_FLIGHT_RUNNER_UPGRADE_STATES]).toEqual(['requested', 'running']);
    expect([...catalog.RUNNER_FLEET_UPGRADE_FILTERS]).toEqual(['running', 'failed']);
  });

  it('accepts only stable x.y.z versions and orders them numerically', () => {
    for (const v of ['0.0.0', '6.5.24', '10.20.300']) expect([v, catalog.isStableSemver(v)]).toEqual([v, true]);
    for (const v of ['6.5', '6.5.24-rc.1', 'v6.5.24', '6.5.24+b', ' 6.5.24', '01.2.3', '', null, 6]) expect([v, catalog.isStableSemver(v)]).toEqual([v, false]);
    expect(catalog.STABLE_SEMVER_PATTERN.test('1.2.3')).toBe(true);
    expect(catalog.compareStableSemver('6.5.25', '6.5.24')).toBeGreaterThan(0);
    expect(catalog.compareStableSemver('6.10.0', '6.9.9')).toBeGreaterThan(0);
    expect(catalog.compareStableSemver('6.5.24', '6.5.24')).toBe(0);
    expect(catalog.compareStableSemver('5.99.99', '6.0.0')).toBeLessThan(0);
    expect(catalog.isNewerStableVersion('6.5.25', '6.5.24')).toBe(true);
    expect(catalog.isNewerStableVersion('6.5.24', '6.5.24')).toBe(false);
    expect(catalog.isNewerStableVersion('6.5.25-rc.1', '6.5.24')).toBe(false);
    expect(catalog.isNewerStableVersion('6.5.25', null)).toBe(false);
    expect(catalog.isNewerStableVersion('6.5.25', 'garbage')).toBe(false);
  });

  it('upgradeAvailableAt is the release time plus the minimum age', () => {
    expect(catalog.runnerUpgradeAvailableAt('2026-12-01T10:00:00.000Z')).toBe('2026-12-02T10:00:00.000Z');
    expect(catalog.runnerUpgradeAvailableAt(new Date('2026-12-01T10:00:00Z'))).toBe('2026-12-02T10:00:00.000Z');
    expect(catalog.runnerUpgradeAvailableAt(null)).toBeNull();
    expect(catalog.runnerUpgradeAvailableAt('not a date')).toBeNull();
  });

  it('builds the guided setup-account command, re-stating what the platform knows; null on anything unsafe', () => {
    const base = { runnerId, region: 'us-east-1', targetVersion: '6.5.25', selfUpgrade: false };
    expect(catalog.runnerUpgradeCommand(base)).toBe(
      `npx @pipeline-builder/pipeline-manager@6.5.25 infra setup-account --region us-east-1 --account ${runnerId}`,
    );
    expect(catalog.runnerUpgradeCommand({ ...base, selfUpgrade: true })).toBe(
      `npx @pipeline-builder/pipeline-manager@6.5.25 infra setup-account --region us-east-1 --account ${runnerId} --self-upgrade`,
    );
    expect(catalog.runnerUpgradeCommand({
      ...base, accountId: '123456789012', regions: ['eu-west-1', 'us-east-1'], prefixes: ['acme-', '*'], capabilities: ['deploy:1'], selfUpgrade: true,
    })).toBe(
      `npx @pipeline-builder/pipeline-manager@6.5.25 infra setup-account --region us-east-1 --regions us-east-1,eu-west-1 --account ${runnerId}`
      + ' --allowed-prefixes acme- --no-reporting --deploy --self-upgrade',
    );
    expect(catalog.runnerUpgradeCommand({ ...base, runnerId: undefined, capabilities: ['events:1'] })).toBe(
      'npx @pipeline-builder/pipeline-manager@6.5.25 infra setup-account --region us-east-1',
    );
    for (const bad of [
      { targetVersion: '6.5.25-rc.1' }, { targetVersion: '6.5.25; rm -rf /' }, { region: 'us east 1' }, { runnerId: 'x; y' },
      { accountId: '1234' }, { regions: ['bad region'] }, { prefixes: ['a b'] },
    ]) expect([bad, catalog.runnerUpgradeCommand({ ...base, ...bad })]).toEqual([bad, null]);
  });

  it('carries the upgrade claims on a signed request (type-level)', () => {
    const c: Pick<catalog.RunClaims, 'upgrade' | 'upgradeStatus'> = {
      upgrade: { targetVersion: '6.5.25' },
      upgradeStatus: { requestId: runnerId, buildId: `${catalog.upgradeProjectName(runnerId)}:${runnerId}` },
    };
    expect(c.upgrade!.targetVersion).toBe('6.5.25');
    const dto: catalog.RunnerUpgradeDto = {
      requestId: runnerId,
      status: 'running',
      fromVersion: '6.5.24',
      targetVersion: '6.5.25',
      stage: 'verifying',
      errorCode: null,
      requestedAt: '2026-12-01T10:00:00.000Z',
      finishedAt: null,
    };
    const row: catalog.RunnerFleetRowDto['upgrade'] = { status: dto.status, targetVersion: dto.targetVersion, errorCode: dto.errorCode, finishedAt: dto.finishedAt };
    expect(row!.status).toBe('running');
  });
});
