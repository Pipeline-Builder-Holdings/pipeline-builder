// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { errorMessage } from '@pipeline-builder/api-core';
import { Command } from 'commander';
import { type Pipeline, type PipelineResponse } from '../types/index.js';
import { createAuthenticatedClient, printCommandHeader, printSslWarning, withRegionOption, withSslOptions } from '../utils/command-utils.js';
import { ERROR_CODES, reportError } from '../utils/error-handler.js';
import { printError, printInfo, printKeyValue, printSection, printSuccess, printWarning } from '../utils/output-utils.js';
import { resolveRegisterRunner } from '../utils/register-runner.js';
import {
  buildRegistryPayload,
  clearPendingIntent,
  identityMismatchWarning,
  partitionPendingIntents,
  PENDING_INTENT_MAX_AGE_DAYS,
  readPendingIntents,
  writePendingIntent,
  type PendingIntentScope,
  type RegistryPayload,
} from '../utils/registry.js';
import { extractSingleResponse, unwrapData } from '../utils/response-utils.js';
import { resolveOrganizationId } from '../utils/service-account.js';

/**
 * Registers the `register` command with the CLI program.
 *
 * Two purposes — both targeted at recovering from a deploy whose registration
 * step didn't land:
 *
 *   1. Explicit re-register (`--id <pipelineId>`) — POSTs the pipeline's
 *      region and the names its synth deploys (the derivation from its stored
 *      props; the platform reports `identityMismatch` if they differ from the
 *      record's) to the platform. Useful when the platform
 *      was unreachable during `deploy`, when the registry row was deleted by
 *      mistake, or for any other reason a deployed stack has no registry row.
 *
 *   2. Drain pending intents (every invocation) — `deploy` writes a local
 *      file under `~/.pipeline-manager/pending-registrations/` whenever its
 *      registration POST fails, recording the platform and org it belongs to.
 *      Each `register` invocation drains the files for the current platform
 *      and org. On success the file is deleted; when the platform no longer
 *      has the pipeline (404) it is deleted with a warning; any other failure
 *      keeps it. Intents for another platform or org are listed, not sent, and
 *      intents older than 30 days are skipped with a warning.
 *
 * Flags:
 *   - `--id <pipelineId>` — re-register a specific pipeline by ID
 *   - `--region <region>` — AWS region (default: AWS_REGION env / us-east-1)
 *   - `--runner <id or label>` — the pipeline runner to link it through (with
 *     `--id`); the platform asks only that runner, which links it once it finds
 *     the pipeline in its AWS account. Without it, every eligible runner is asked.
 *   - `--no-drain` — skip draining pending intents
 *   - `--list-pending` — list the pending intents on this machine and exit
 *   - `--discard <pipelineId>` — delete one pending intent and exit
 *
 * Exit codes:
 *   - 0: requested registration succeeded AND no pending intents remain
 *   - 1: at least one registration (explicit or pending) still failed
 *
 * @example
 * ```bash
 * # Retry a registration that failed during deploy
 * pipeline-manager pipeline register --id pipe-123
 *
 * # Register it with a specific pipeline runner (id or label)
 * pipeline-manager pipeline register --id pipe-123 --runner default
 *
 * # Just drain pending intents from disk, no specific registration
 * pipeline-manager pipeline register
 * ```
 */
export function register(program: Command): void {
  withSslOptions(withRegionOption(program
    .command('register')
    .description('Register a deployed pipeline ARN with the platform (retry path for failed registrations)')
    .option('-i, --id <id>', 'Pipeline ID to register (re-derives ARN from STS)')
    .option('--runner <runner>', 'Account connector (id or name) to link it through; requires --id'))
    .option('--no-drain', 'Skip draining pending intents from prior failed deploys')
    .option('--list-pending', 'List the pending intents on this machine (platform, org, age) and exit')
    .option('--discard <pipelineId>', 'Delete the pending intent for one pipeline and exit'))
    .action(async (options) => {
      if (options.listPending || options.discard) {
        await managePendingIntents(options);
        return;
      }
      const executionId = printCommandHeader('Register Pipeline');
      printSslWarning(options.verifySsl);

      let anyFailed = false;
      let registeredCount = 0;

      try {
        if (options.runner && !options.id) throw new Error('--runner needs --id: it names the connector for that one pipeline.');
        const client = createAuthenticatedClient(options);
        const pipelineUrl = client.getConfig().api.pipelineUrl;

        // ── Drain pending intents first ──
        // We drain before the explicit registration so a queued failure for
        // the same pipelineId is replaced (not double-applied) by the fresh
        // payload below.
        const drained = new Set<string>();
        let scope: PendingIntentScope | undefined;
        if (options.drain !== false && (await readPendingIntents()).length > 0) {
          scope = { platformBaseUrl: client.getBaseUrl(), orgId: await resolveOrganizationId(client) };
          printSection('Draining pending intents');
          const result = await drainPendingIntents({
            post: (url, body) => client.post(url, body),
            pipelineUrl,
            scope,
            ...(options.id ? { skipPipelineId: options.id as string } : {}),
          });
          for (const id of result.drained) drained.add(id);
          registeredCount += result.drained.length;
          if (result.failed.length > 0) anyFailed = true;
        }

        // ── Explicit registration ──
        if (options.id) {
          printSection('Re-registering pipeline');
          const pipelineRes = await client.get<PipelineResponse>(`${pipelineUrl}/${encodeURIComponent(options.id)}`);
          const pipeline = extractSingleResponse<Pipeline>(pipelineRes, 'pipeline', 'id');
          if (!pipeline) {
            printError('Pipeline not found in platform');
            throw new Error(`No pipeline returned for id ${options.id}`);
          }

          if (!pipeline.orgId) {
            printError('Pipeline has no orgId — cannot register');
            throw new Error(`Pipeline ${pipeline.id} is missing orgId`);
          }
          const payload = await buildRegistryPayload(
            {
              id: pipeline.id,
              pipelineName: pipeline.pipelineName,
              project: pipeline.project,
              organization: pipeline.organization,
              props: pipeline.props,
            },
            options.region,
          );

          if (options.runner) {
            const runner = await resolveRegisterRunner(client, pipelineUrl, pipeline.id, options.runner);
            payload.runnerId = runner.id;
            printInfo('Registering with account connector', { connector: runner.label, connectorId: runner.id });
          }

          // Clear any stale intent for this pipelineId before retrying so we
          // don't leave a duplicate file behind on success.
          await clearPendingIntent(payload.pipelineId);

          const ok = (await postRegistration(client, pipelineUrl, payload, payload.pipelineId)) === 'ok';
          if (ok) {
            registeredCount++;
            printSuccess('Pipeline registered for event reporting', {
              pipelineId: payload.pipelineId,
            });
          } else {
            anyFailed = true;
            const path = await writePendingIntent(payload, scope ?? { platformBaseUrl: client.getBaseUrl(), orgId: pipeline.orgId });
            printWarning('Registration failed; intent saved for retry', { intent: path });
          }
        }

        printSection('Summary');
        printKeyValue({
          'Registered': String(registeredCount),
          'Drained from queue': String(drained.size),
          'Status': anyFailed ? 'Some registrations still pending' : 'All clear',
          'Execution ID': executionId,
        });

        process.exit(anyFailed ? 1 : 0);
      } catch (error) {
        reportError(error, ERROR_CODES.API_REQUEST, {
          debug: program.opts().debug,
          context: { command: 'register', executionId, pipelineId: options.id },
        });
        process.exit(1);
      }
    });
}

/**
 * POST a registration payload to the platform. On failure, the caller decides
 * whether to write/preserve a pending intent — this helper just reports.
 */
async function postRegistration(
  client: { post: RegistryPost },
  pipelineUrl: string,
  payload: RegistryPayload,
  pipelineId: string,
  warn: (message: string, data?: unknown) => void = printWarning,
): Promise<'ok' | 'not-found' | 'failed'> {
  try {
    const res = await client.post(`${pipelineUrl}/registry`, payload);
    const runnerLink = unwrapData<{ runnerLink?: string | null }>(res)?.runnerLink;
    printInfo('Registered', { pipelineId, ...(runnerLink ? { runnerLink } : {}) });
    if (runnerLink === 'checking') {
      printInfo('An account connector is looking for it in its AWS account; `pipeline get` or the pipeline page shows whether it was linked');
    }
    const mismatch = identityMismatchWarning(res);
    if (mismatch) warn(mismatch);
    return 'ok';
  } catch (err) {
    const status = (err as { response?: { status?: number } } | null)?.response?.status;
    if (status === 404) return 'not-found';
    warn('Registration failed', {
      pipelineId,
      error: errorMessage(err),
    });
    return 'failed';
  }
}

/** POST a body to the platform (the authenticated client's `post`). */
type RegistryPost = (url: string, body: unknown) => Promise<unknown>;

/** What {@link drainPendingIntents} did with each intent, by pipeline id. */
export interface DrainResult {
  /** Registered and deleted. */
  drained: string[];
  /** Still failing; kept for the next run. */
  failed: string[];
  /** The platform no longer has the pipeline (404); deleted with a warning. */
  dropped: string[];
  /** Saved for another platform or org; left alone. */
  elsewhere: string[];
  /** Older than PENDING_INTENT_MAX_AGE_DAYS; skipped with a warning and kept for `--discard`. */
  expired: string[];
}

/**
 * Drain the pending intents that belong to `scope` (this platform and org).
 * Only an intent that is still failing for a reason other than a missing
 * pipeline counts as failed, so an intent for another platform, an expired
 * one, or one whose pipeline was deleted cannot fail every later run.
 */
export async function drainPendingIntents(input: {
  post: RegistryPost;
  pipelineUrl: string;
  scope: PendingIntentScope;
  /** The pipeline the caller is about to register explicitly. */
  skipPipelineId?: string;
  dir?: string;
  now?: Date;
  warn?: (message: string, data?: unknown) => void;
}): Promise<DrainResult> {
  const warn = input.warn ?? printWarning;
  const result: DrainResult = { drained: [], failed: [], dropped: [], elsewhere: [], expired: [] };
  const { drain, elsewhere, expired } = partitionPendingIntents(await readPendingIntents(input.dir), input.scope, input.now);
  result.elsewhere = elsewhere.map((i) => i.payload.pipelineId);
  if (elsewhere.length > 0) {
    printInfo('Pending for another platform or org (left alone; see --list-pending)', {
      pipelines: elsewhere.map((i) => `${i.payload.pipelineId} (${i.platformBaseUrl}, org ${i.orgId})`).join(', '),
    });
  }
  for (const intent of expired) {
    result.expired.push(intent.payload.pipelineId);
    warn(`Pending registration for ${intent.payload.pipelineId} is older than ${PENDING_INTENT_MAX_AGE_DAYS} days (saved ${intent.createdAt}) and was skipped; `
      + `re-register it with --id ${intent.payload.pipelineId}, or remove it with --discard ${intent.payload.pipelineId}`);
  }
  for (const intent of drain) {
    const id = intent.payload.pipelineId;
    if (input.skipPipelineId === id) continue;
    const outcome = await postRegistration({ post: input.post }, input.pipelineUrl, intent.payload, id, warn);
    if (outcome === 'ok') {
      await clearPendingIntent(id, input.dir);
      result.drained.push(id);
    } else if (outcome === 'not-found') {
      await clearPendingIntent(id, input.dir);
      result.dropped.push(id);
      warn(`Pending registration for ${id} was dropped: the platform says that pipeline no longer exists`);
    } else {
      result.failed.push(id);
    }
  }
  return result;
}

/** `--list-pending` and `--discard <pipelineId>`: manage the local intent files. */
async function managePendingIntents(options: { listPending?: boolean; discard?: string }): Promise<void> {
  if (options.discard) {
    const held = (await readPendingIntents()).some((i) => i.payload.pipelineId === options.discard);
    if (!held) {
      printWarning('No pending registration for that pipeline on this machine', { pipelineId: options.discard });
      return;
    }
    await clearPendingIntent(options.discard);
    printSuccess('Pending registration discarded', { pipelineId: options.discard });
    return;
  }
  const intents = await readPendingIntents();
  if (intents.length === 0) {
    printInfo('No pending registrations on this machine');
    return;
  }
  printSection('Pending registrations');
  for (const intent of intents) {
    printKeyValue({
      Pipeline: intent.payload.pipelineId,
      Platform: intent.platformBaseUrl,
      Org: intent.orgId,
      Saved: intent.createdAt,
    });
  }
}
