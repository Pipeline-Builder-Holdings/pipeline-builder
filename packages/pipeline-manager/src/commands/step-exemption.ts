// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  STEP_EXEMPTION_MAX_DAYS, STEP_EXEMPTION_REASON_MAX, STEP_EXEMPTION_REASON_MIN, type StepExemptionView,
} from '@pipeline-builder/api-core';
import { Command, Option } from 'commander';
import { OUTPUT_FORMATS } from '../config/cli.constants.js';
import { createAuthenticatedClientAsync, printCommandHeader, printSslWarning, validateEntityId, withSslOptions } from '../utils/command-utils.js';
import { ERROR_CODES, handleError, ValidationError } from '../utils/error-handler.js';
import { formatTable, outputData, printInfo, printSuccess, printWarning, setMachineOutput } from '../utils/output-utils.js';
import { extractSingleResponse } from '../utils/response-utils.js';

/** The body `POST /api/pipelines/:id/step-exemptions` takes, checked as the server checks it. */
export function buildStepExemptionRequest(options: { step: string; reason: string; days: string }): { stepKey: string; reason: string; days: number } {
  const stepKey = options.step.trim();
  if (!stepKey.includes('/')) {
    throw new ValidationError('--step is the step label "<stageName>/<alias or plugin name>", e.g. Security/npm-audit', 'step', options.step);
  }
  const reason = options.reason.trim();
  if (reason.length < STEP_EXEMPTION_REASON_MIN || reason.length > STEP_EXEMPTION_REASON_MAX) {
    throw new ValidationError(`--reason must be ${STEP_EXEMPTION_REASON_MIN}–${STEP_EXEMPTION_REASON_MAX} characters`, 'reason');
  }
  const days = Number(options.days);
  if (!Number.isInteger(days) || days < 1 || days > STEP_EXEMPTION_MAX_DAYS) {
    throw new ValidationError(`--days must be a whole number from 1 to ${STEP_EXEMPTION_MAX_DAYS}`, 'days', options.days);
  }
  return { stepKey, reason, days };
}

const exemptionsUrl = (base: string, pipelineId: string) => `${base}/${encodeURIComponent(pipelineId)}/step-exemptions`;

/**
 * Registers `exemption list | request | revoke`: scan-step exemptions, the
 * break-glass for a failing security step (`/api/pipelines/:id/step-exemptions`).
 * Reviewing (approve / reject) is left to the dashboard — it needs a passkey
 * step-up on an MFA session (Compliance → Settings → Scan-step exemptions, or
 * the pipeline's Plugin security tab).
 *
 * A request must come from a PERSON: sign in with `auth login`; an access key
 * (PLATFORM_TOKEN) or a service account is refused (STEP_EXEMPTION_HUMAN_REQUIRED).
 *
 * @example
 * ```bash
 * pipeline-manager exemption request --pipeline-id <id> --step Security/npm-audit --reason "Fix ships upstream in SEC-42" --days 7
 * pipeline-manager exemption list --pipeline-id <id>
 * pipeline-manager exemption revoke --pipeline-id <id> --id <exemptionId> --yes
 * ```
 */
export function stepExemption(program: Command): void {
  const group = program.command('exemption').description('Scan-step exemptions: let one failing security step pass for a short time (list, request, revoke)');

  withSslOptions(group
    .command('list')
    .description('List a pipeline\'s scan-step exemptions (newest first)')
    .requiredOption('-p, --pipeline-id <id>', 'Pipeline ID')
    .option('--active', 'Only the approved, unexpired ones (what synth applies)', false)
    .addOption(new Option('--format <format>', 'Output format').choices(OUTPUT_FORMATS).default('table')))
    .action(async (options) => {
      // A json/yaml/csv document is the whole of stdout, so it can be piped.
      const machine = options.format !== 'table';
      if (machine) setMachineOutput(true);
      const executionId = printCommandHeader('List Scan-Step Exemptions', undefined, { quiet: machine });
      try {
        printSslWarning(options.verifySsl);
        const pipelineId = validateEntityId(options.pipelineId, 'Pipeline');
        const client = await createAuthenticatedClientAsync(options);
        const res = await client.get<{ data?: { exemptions?: StepExemptionView[] } }>(
          `${exemptionsUrl(client.getConfig().api.pipelineUrl, pipelineId)}${options.active ? '?active=true' : ''}`);
        const rows = res?.data?.exemptions ?? [];
        if (!machine) {
          console.log(formatTable(rows.map((e) => ({
            id: e.id,
            step: e.stepKey,
            plugin: `${e.plugin}@${e.pluginVersion}`,
            status: e.status ?? 'approved',
            expires: e.expiresAt,
            requestedBy: e.requestedBy,
            decidedBy: e.decidedBy ?? (e as unknown as { approvedBy?: string }).approvedBy ?? '',
          }))));
        } else {
          outputData(rows, { format: options.format });
        }
      } catch (error) {
        handleError(error, ERROR_CODES.API_REQUEST, { exit: true, context: { command: 'exemption-list', executionId, pipelineId: options.pipelineId } });
      }
    });

  withSslOptions(group
    .command('request')
    .description(`Ask to exempt ONE security step for at most ${STEP_EXEMPTION_MAX_DAYS} days; a second person approves it in the dashboard`)
    .requiredOption('-p, --pipeline-id <id>', 'Pipeline ID')
    .requiredOption('-s, --step <stepKey>', 'The step label, "<stageName>/<alias or plugin name>" (e.g. Security/npm-audit)')
    .requiredOption('-r, --reason <text>', `Why (${STEP_EXEMPTION_REASON_MIN}–${STEP_EXEMPTION_REASON_MAX} characters; seen by the approver)`)
    .requiredOption('-d, --days <n>', `How long, 1–${STEP_EXEMPTION_MAX_DAYS} days`))
    .action(async (options) => {
      const executionId = printCommandHeader('Request Scan-Step Exemption');
      try {
        printSslWarning(options.verifySsl);
        const pipelineId = validateEntityId(options.pipelineId, 'Pipeline');
        const body = buildStepExemptionRequest(options);
        const client = await createAuthenticatedClientAsync(options);
        const res = await client.post(exemptionsUrl(client.getConfig().api.pipelineUrl, pipelineId), body);
        const exemption = extractSingleResponse<StepExemptionView>(res, 'exemption', 'stepKey');
        printSuccess('Exemption requested; it waits for a second person to approve it', {
          id: exemption?.id, step: body.stepKey, plugin: exemption ? `${exemption.plugin}@${exemption.pluginVersion}` : undefined, expiresAt: exemption?.expiresAt,
        });
        printInfo('Someone else with compliance approval rights approves it in the dashboard (Compliance → Settings → Scan-step exemptions)');
      } catch (error) {
        handleError(error, ERROR_CODES.API_REQUEST, { exit: true, context: { command: 'exemption-request', executionId, pipelineId: options.pipelineId } });
      }
    });

  withSslOptions(group
    .command('revoke')
    .description('Revoke a pending or approved exemption (also how a requester withdraws theirs); the step blocks again from the next run')
    .requiredOption('-p, --pipeline-id <id>', 'Pipeline ID')
    .requiredOption('-i, --id <exemptionId>', 'Exemption ID')
    .option('-y, --yes', 'Confirm the revoke (required)', false))
    .action(async (options) => {
      const executionId = printCommandHeader('Revoke Scan-Step Exemption');
      try {
        printSslWarning(options.verifySsl);
        const pipelineId = validateEntityId(options.pipelineId, 'Pipeline');
        const id = validateEntityId(options.id, 'Exemption');
        if (!options.yes) throw new ValidationError('Refusing to revoke an exemption without --yes', 'yes');
        const client = await createAuthenticatedClientAsync(options);
        await client.delete(`${exemptionsUrl(client.getConfig().api.pipelineUrl, pipelineId)}/${encodeURIComponent(id)}`);
        printSuccess('Exemption revoked', { id });
        printWarning('It stops applying at the pipeline\'s next synth / run; an execution already running keeps it until its expiry at the latest');
      } catch (error) {
        handleError(error, ERROR_CODES.API_REQUEST, { exit: true, context: { command: 'exemption-revoke', executionId, pipelineId: options.pipelineId } });
      }
    });
}
