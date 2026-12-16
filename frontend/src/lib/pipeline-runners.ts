// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Pipeline runners — the copy, badges and snippets every surface shares.
 *
 * The settings panel, the pipeline page's Re-run / Stop banners and the setup
 * guide all speak about the same runner, so the link to the panel, the
 * plain-language copy per error code and the install commands live here once.
 * Kept free of React and of the api client so the pipeline page can import it
 * without pulling the settings panel in.
 */

import {
  DEPLOY_SETUP_COMMAND, IN_FLIGHT_RUNNER_UPGRADE_STATES, RUNNER_DELIVERY_FAILURE_CLASSES, RUNNER_UPGRADE_MIN_RELEASE_AGE_HOURS, RUNNER_UPGRADE_STAGES,
  RUNNER_UPGRADES_PER_HOUR, UPGRADE_CAPABILITY, isRunnerUpgradeErrorCode, runnerUpgradeFailure, RUNNER_LABEL_MESSAGE, runnerLabelError, TERMINAL_RUN_REQUEST_STATUSES as TERMINAL_RUN_REQUEST_STATUS_LIST,
  type RunnerDeliveryFailureClass, type RunnerErrorCode, type RunnerHealth, type RunnerUpgradeDto, type RunnerUpgradeErrorCode, type RunnerUpgradeStage, type RunnerStatus, type RunnersUnavailableReason, type RunRequestStatus,
} from '@pipeline-builder/api-core/pipeline-runners';
import type { BadgeColor } from '@/components/ui/Badge';
import type { PipelineRunner } from '@/lib/api/domains/pipelines';
import { ApiError, MfaRequiredError } from '@/lib/api/errors';
import { formatError } from '@/lib/constants';

/**
 * The one-runner-per-account rule, as every install surface states it. One
 * runner covers every region it lists, so an org never needs a second in the
 * same account; another org may install its own there.
 */
export const ONE_RUNNER_PER_ACCOUNT_COPY =
  'Install one connector per AWS account for this organization: one connector covers every region it allows. Another organization may install its own connector in the same account, but a shared AWS account is a shared trust boundary — anyone with AWS access there can reach both organizations\' pipelines.';

/** The fragment of the connectors card Settings → Organization → Pipelines
 *  used to hold: the settings page sends it to Account connectors. */
export const PIPELINE_RUNNERS_ANCHOR = 'pipeline-runners';

/** The query a pipeline's page opens its editor on the source with (`?edit=source`). */
export const EDIT_SOURCE_QUERY = { edit: 'source' } as const;

/** A pipeline's page with its editor open on the source — where a `source` error is fixed. */
export function pipelineSourceEditHref(pipelineId: string): string {
  return `/dashboard/pipelines/${encodeURIComponent(pipelineId)}?edit=${EDIT_SOURCE_QUERY.edit}`;
}

type RunnerBadge = { label: string; color: BadgeColor };

/** The badge a runner's status shows INSTEAD of its health (null = show the health). */
const STATUS_BADGE: Readonly<Record<RunnerStatus, RunnerBadge | null>> = {
  revoked: { label: 'Revoked', color: 'gray' },
  pending: { label: 'Setup not finished', color: 'yellow' },
  active: null,
};

const HEALTH_BADGE: Readonly<Record<RunnerHealth, RunnerBadge>> = {
  healthy: { label: 'Healthy', color: 'green' },
  unreachable: { label: 'Unreachable', color: 'red' },
};

const UNKNOWN_BADGE: RunnerBadge = { label: 'Unknown', color: 'gray' };

/** Health badge per runner: a revoked or pending runner reads its status
 *  whatever its health; an active one reads its health. */
export function runnerBadge(r: Pick<PipelineRunner, 'health' | 'status'>): RunnerBadge {
  return STATUS_BADGE[r.status] ?? HEALTH_BADGE[r.health] ?? UNKNOWN_BADGE;
}

/** Whether a runner still counts as installed (a revoked one stays listed, greyed, but reaches nothing). */
export function isLiveRunner(r: Pick<PipelineRunner, 'status'>): boolean {
  return r.status !== 'revoked';
}

/**
 * How many runners the org can run pipelines through (own plus shared by a
 * parent, revoked ones excluded), from `GET /pipelines/runners`. Null when it
 * is not known: no answer, or runners unavailable (the server lists none then).
 */
export function usableRunnerCount(
  dto: { available: boolean; own: ReadonlyArray<Pick<PipelineRunner, 'status'>>; inherited: ReadonlyArray<Pick<PipelineRunner, 'status'>> } | null | undefined,
): number | null {
  if (!dto || !dto.available) return null;
  return dto.own.filter(isLiveRunner).length + dto.inherited.filter(isLiveRunner).length;
}

/**
 * Where an error's banner points the reader: the runners panel (`install`,
 * `test`, `runners`), or the pipeline's own source (`source` — a connection or
 * token the pipeline names, fixed in its editor, not on any runner).
 */
export type RunnerErrorLink = 'install' | 'test' | 'runners' | 'source' | null;

export interface RunnerErrorCopy {
  /** The headline (bold). */
  title: string;
  /** What to do about it. */
  body: string;
  /** Where the fix is: the runners panel, the pipeline's source, or none (a redeploy). */
  link: RunnerErrorLink;
}

/**
 * The catalog codes deliberately left to the generic sentence
 * ({@link runnerErrorCopy}'s fallback). Every OTHER code needs copy below: a
 * code added to api-core's catalog fails to compile until it is in one or the other.
 *
 * `DUPLICATE` never reaches a reader: the dispatcher retries it until the
 * request expires (the banner then reads RUN_REQUEST_EXPIRED), and the only
 * other place a runner's answer is shown — the panel's Test — signs a fresh
 * `jti` per ping, which a conforming runner cannot call a duplicate.
 */
type GenericCopyCode = 'DUPLICATE';

/**
 * Plain-language copy per Re-run / Stop error code — both the synchronous
 * refusals of `POST …/executions` (NO_RUNNER, RUNNER_UNREACHABLE, …) and the
 * `errorCode` of a queued request that failed.
 */
const COPY = {
  NO_RUNNER: {
    // The expected first-run state: every run goes through a runner.
    title: 'This pipeline needs a connector.',
    body: 'Install a connector in the pipeline\'s AWS account (one per account per organization), then run it again.',
    link: 'install',
  },
  RUNNER_UNREACHABLE: {
    title: 'The account connector is unreachable.',
    body: 'The platform could not deliver to it several times in a row, so requests are paused. Check the connector stack in your AWS account, then test the connector.',
    link: 'test',
  },
  RUNNER_NOT_ELIGIBLE: {
    title: 'This run was not sent: its connector no longer serves this pipeline.',
    body: 'The connector was un-shared from this team, or the team moved, after the run was queued. Run it again to find a connector that serves it now.',
    link: 'runners',
  },
  PIPELINE_NOT_FOUND_IN_RUNNERS: {
    title: 'None of your account connectors found this pipeline.',
    body: 'Each connector looked for a pipeline tagged with this pipeline\'s id in its allowed regions. Check the connector covers the account and region it was deployed to.',
    link: 'runners',
  },
  AMBIGUOUS_RUNNER: {
    title: 'More than one account connector found this pipeline.',
    body: 'The platform will not guess which to use. Each organization should have one connector per AWS account: remove the extra connector, or narrow a connector\'s regions or pipeline prefix.',
    link: 'runners',
  },
  AMBIGUOUS_PIPELINE: {
    title: 'Two pipelines in the connector\'s AWS account claim to be this one.',
    body: 'They carry the same pb.pipeline-id tag — a duplicate deployment. Remove the duplicate, then try again.',
    link: null,
  },
  PIPELINE_NOT_TAGGED: {
    title: 'The pipeline in your AWS account has no pb.pipeline-id tag.',
    body: 'It was deployed before tagging, or outside the platform. Redeploy it with pipeline-manager pipeline deploy, then try again.',
    link: null,
  },
  PIPELINE_IDENTITY_MISMATCH: {
    title: 'The pipeline the connector found is not this pipeline.',
    body: 'Its pb.pipeline-id tag names another pipeline, so the link was cleared. Redeploy this pipeline with pipeline-manager pipeline deploy, then try again.',
    link: null,
  },
  RUNNER_REFUSED: {
    title: 'The account connector refused the request.',
    body: 'The pipeline is outside the connector\'s allowed regions or pipeline prefixes — settings only its AWS account can change. If this pipeline should be covered, re-run pipeline-manager infra setup-account there with --regions / --allowed-prefixes that include it.',
    link: 'runners',
  },
  SIGNATURE_INVALID: {
    title: 'The account connector rejected the platform\'s signature.',
    body: 'Either the connector cannot fetch its organization\'s current public keys (its JWKS URL), or its clock is off. Platform operators have been alerted; test the connector once it is fixed.',
    link: 'test',
  },
  RUNNER_PERMISSION_DENIED: {
    title: 'The connector\'s AWS role was not allowed to act on this pipeline.',
    body: 'Redeploy the connector stack (pipeline-manager infra setup-account), or restore its role if it was edited.',
    link: 'runners',
  },
  RUN_REQUEST_EXPIRED: {
    title: 'The request was not delivered to the account connector within 10 minutes, so it expired.',
    body: 'Nothing was started or stopped. The connector may be down or unreachable — test it, then try again.',
    link: 'runners',
  },
  RUNNER_PENDING: {
    title: 'The account connector\'s setup is not finished.',
    body: 'Finish pipeline-manager infra setup-account (it registers the connector and waits for its first answer), then try again.',
    link: 'runners',
  },
  RUNNER_REVOKED: {
    title: 'The account connector was revoked.',
    body: 'Install a new connector in that AWS account, then try again.',
    link: 'install',
  },
  RUNNER_LIMIT: {
    title: 'Your organization has reached its account connector limit.',
    body: 'Revoke a connector you no longer use before registering another.',
    link: 'runners',
  },
  RUNNER_LABEL_TAKEN: {
    title: 'Another account connector already has that name.',
    body: 'Names are unique in your organization, ignoring case (setup-account --account finds a connector by its id or name): pick another name, or revoke the connector that has it.',
    link: 'runners',
  },
  RUNNER_ACCOUNT_CHANGED: {
    title: 'This account connector now answers from a different AWS account or home region.',
    body: 'Nothing is delivered to it until an organization admin confirms the change on Account connectors (Confirm new account) — or revokes it if the move was not yours.',
    link: 'runners',
  },
  RUNNER_IDENTITY_MISMATCH: {
    title: 'The reply did not come from the account connector the request was sent to.',
    body: 'Its echoed connector id, request id or region did not match, so the reply was refused. Re-run pipeline-manager infra setup-account in that account; if it persists, check the connector\'s endpoint on Account connectors.',
    link: 'runners',
  },
  RUN_REQUEST_RATE_LIMITED: {
    title: 'Too many Re-run and Stop requests for this pipeline.',
    body: 'Wait a minute, then try again.',
    link: null,
  },
  RUNNER_PING_FAILED: {
    title: 'The account connector did not answer the platform\'s ping.',
    body: 'Check the connector stack is deployed and its Function URL is reachable, then test it again.',
    link: 'test',
  },
  TOO_MANY_PENDING: {
    title: 'Too many requests are already waiting for this account connector.',
    body: 'Wait for them to finish or expire, then try again.',
    link: 'runners',
  },
  PIPELINE_NOT_FOUND: {
    // A LINKED runner's answer: the platform clears the link and re-discovers
    // once on its own, so this surfaces only when that could not help.
    title: 'The account connector could not find this pipeline in its AWS account.',
    body: 'No pipeline in its allowed regions carries this pipeline\'s pb.pipeline-id tag — it may have been deleted, or moved to another account or region. Redeploy it with pipeline-manager pipeline deploy, or check the connector\'s regions, then try again.',
    link: 'runners',
  },
  NOT_YET_VISIBLE: {
    // Retried for a minute before it is recorded.
    title: 'The account connector cannot see this pipeline yet.',
    body: 'AWS has not finished indexing a freshly deployed pipeline\'s tags, and the connector waited a minute for it. Nothing was started or stopped. Wait a few minutes, then try again.',
    link: null,
  },
  RUNNER_ERROR: {
    // A runner answer the platform could not use (an unknown code, a malformed
    // success). Do NOT say nothing happened: a malformed success may have run.
    title: 'The account connector gave an answer the platform could not use.',
    body: 'Check the Runs tab before trying again. The connector may be out of date — re-run pipeline-manager infra setup-account to update it — or failing; its Lambda\'s logs in your AWS account say why.',
    link: 'test',
  },
  NO_MATCH: {
    title: 'The account connector did not find this pipeline.',
    body: 'No pipeline in its allowed regions carries this pipeline\'s pb.pipeline-id tag. Redeploy the pipeline, or check the connector\'s regions.',
    link: 'runners',
  },
  RUNNERS_UNAVAILABLE: {
    // The platform pause toggle is on, or secret encryption is not set up.
    title: 'Pipeline runs are paused on this platform.',
    body: 'Your platform operator has paused all connector traffic, or has not finished setting connectors up. Nothing is started or stopped until they turn it back on. pipeline-manager pipeline run with your own AWS credentials still works.',
    link: null,
  },
  RUNNER_KEY_UNREADABLE: {
    title: 'Your signing key can\'t be read.',
    body: 'Runs through your connectors are paused until your platform operator fixes it.',
    link: 'runners',
  },
  RUNNER_KEY_MISSING: {
    title: 'Your organization has no connector signing key yet.',
    body: 'A key is created when you register your first connector, or generate one in Account connectors.',
    link: 'runners',
  },
  RUNNER_KEY_EXISTS: {
    title: 'Your organization already has a signing key.',
    body: 'Rotate it instead.',
    link: 'runners',
  },
  RUNNER_KEY_TRANSITION_IN_PROGRESS: {
    title: 'A key rotation or key-mode change is already in progress.',
    body: 'Wait for it to finish (up to about 75 minutes), or finish it from the Signing key card.',
    link: 'runners',
  },
  RUNNER_KEY_NO_ROTATION: {
    title: 'There is no rotation to cancel or finish.',
    body: 'Reload the Signing key card to see the current state.',
    link: 'runners',
  },
  RUNNER_KEY_RETIRE_TOO_EARLY: {
    title: 'The old key can\'t be removed yet.',
    body: 'Connectors may still be using it. Finish now is available once the time shown on the card has passed.',
    link: 'runners',
  },
  RUNNER_KEY_INHERITED: {
    title: 'This organization uses its parent\'s signing key.',
    body: 'Switch to your own key (Use our own key) before changing it, or ask the parent organization\'s admins.',
    link: 'runners',
  },
  RUNNER_KEY_MODE_ROOT_ORG: {
    title: 'A top-level organization always uses its own key.',
    body: 'Only sub-organizations can inherit a key.',
    link: null,
  },
  RUNNER_KEY_CONFIRMATION_MISMATCH: {
    title: 'The confirmation doesn\'t match.',
    body: 'Type the last 6 characters of the active key id.',
    link: null,
  },
  // -- Deploying a pipeline through a runner (the pipeline service's answers to POST …/deploys) --
  RUNNER_DEPLOY_UNSUPPORTED: {
    title: 'This account connector cannot deploy pipelines.',
    body: `Its stack was set up without deploys, or its bundle is too old to speak them. Update it with ${DEPLOY_SETUP_COMMAND} in its AWS account, then try again.`,
    link: 'runners',
  },
  DEPLOY_RUNNER_REQUIRED: {
    title: 'Choose an account connector to deploy through.',
    body: 'More than one connector can deploy this pipeline, and the platform will not pick one for you. Choose one from the list, then deploy.',
    link: null,
  },
  RUNNER_NOT_DEPLOYABLE: {
    title: 'That account connector cannot deploy this pipeline.',
    body: 'It is not enabled for deploys, needs an update, is not answering, or its regions or pipeline prefixes do not cover this pipeline (its owner widens them by re-running pipeline-manager infra setup-account with --regions / --allowed-prefixes). Choose another connector; the deploy panel says what each one needs.',
    link: 'runners',
  },
  ALREADY_DEPLOYED: {
    title: 'This pipeline is already deployed.',
    body: 'Deploys through a connector are for a pipeline that was never deployed. Start it with Run pipeline, or redeploy changes with pipeline-manager pipeline deploy.',
    link: null,
  },
  DEPLOY_IN_PROGRESS: {
    title: 'This pipeline is already being deployed.',
    body: 'Another deploy of it is running (through another connector, or from another tab). Follow that one, or wait for it to finish before starting another.',
    link: null,
  },
  DEPLOY_REGION_NOT_ALLOWED: {
    title: 'The connector cannot deploy into that region.',
    body: 'A connector deploys only into the regions its stack allows. Choose one of its regions, or widen its region allowlist by re-running pipeline-manager infra setup-account.',
    link: 'runners',
  },
  TOOLCHAIN_TOO_OLD_FOR_DEPLOY: {
    title: 'This pipeline\'s toolchain is too old to deploy through a connector.',
    body: 'Its pinned toolchain release ships a deploy image the platform cannot drive. Upgrade the pipeline\'s toolchain to the current release (Edit pipeline → Toolchain), then deploy again.',
    link: null,
  },
  DEPLOY_NOT_CANCELLABLE: {
    title: 'This deploy has already finished.',
    body: 'There is nothing left to cancel — it ended while the request was on its way. The deploy\'s result is shown below.',
    link: null,
  },
  DEPLOY_RATE_LIMITED: {
    title: 'Too many deploys this hour.',
    body: 'Your organization has started as many deploys through connectors as the platform allows in an hour. Wait a while, then try again; pipeline-manager pipeline deploy with your own AWS credentials still works.',
    link: null,
  },
  TOO_MANY_DEPLOYS: {
    title: 'The account connector is busy with other deploys.',
    body: 'It already runs as many deploys at once as the platform allows. Wait for one of them to finish, or choose another connector, then try again.',
    link: null,
  },
  DEPLOY_GRANT_INVALID: {
    title: 'The deploy job\'s one-time credential was refused.',
    body: 'It was already used, expired, or is for a deploy no longer running. Start the deploy again; platform operators are alerted when a credential is reused.',
    link: null,
  },
  // -- A runner's answers to a deploy --
  DEPLOY_NOT_ENABLED: {
    title: 'Deploys are not enabled on this account connector.',
    body: `Its stack was set up without --deploy. Re-run ${DEPLOY_SETUP_COMMAND} in its AWS account to turn deploys on, then try again.`,
    link: 'runners',
  },
  PIPELINE_ALREADY_DEPLOYED: {
    title: 'This pipeline already exists in the connector\'s AWS account.',
    body: 'The connector found a pipeline tagged with this pipeline\'s id, so nothing was deployed. The platform links the pipeline to that connector; reload to see it.',
    link: null,
  },
  DEPLOY_BUSY: {
    title: 'The connector\'s deploy project is at its concurrent build limit.',
    body: 'Other deploys are running in that account. The platform delivers the deploy again on its own; if it expires, try again once they finish.',
    link: null,
  },
  DEPLOY_BUILD_NOT_FOUND: {
    title: 'The connector could not find this deploy\'s build.',
    body: 'Its deploy project has no build for this request — it may have been deleted in the account. Reload to see the deploy\'s recorded result, then deploy again if needed.',
    link: null,
  },
  // -- The runner's source checks (the pre-deploy check of the pipeline's source) --
  SOURCE_REGION_NOT_ALLOWED: {
    title: 'This account connector does not allow that region.',
    body: 'Choose one of the connector\'s allowed regions, or re-run pipeline-manager infra setup-account with that region added.',
    link: 'runners',
  },
  SOURCE_CONNECTION_NOT_FOUND: {
    title: 'The pipeline\'s source connection does not exist in the connector\'s AWS account.',
    body: 'It may have been deleted, or created in another account. Choose a connection from the list, or create one in the AWS console and paste its ARN.',
    link: 'source',
  },
  SOURCE_CONNECTION_NOT_AVAILABLE: {
    title: 'The pipeline\'s source connection is not available.',
    body: 'Its handshake is still pending, or it is in error. Open it in the AWS console (Developer Tools → Settings → Connections), finish or fix it, then deploy again.',
    link: 'source',
  },
  SOURCE_CONNECTION_WRONG_ACCOUNT: {
    title: 'The source connection belongs to another AWS account.',
    body: 'A pipeline can only read its source through a connection in the account it deploys to. Choose one of that account\'s connections.',
    link: 'source',
  },
  SOURCE_CONNECTION_WRONG_REGION: {
    title: 'The source connection is in another region.',
    body: 'Connections are regional: choose a connection in the region the pipeline deploys to.',
    link: 'source',
  },
  SOURCE_CONNECTION_WRONG_PROVIDER: {
    title: 'The source connection is for another Git provider or server.',
    body: 'Choose a connection to the repository\'s own host (for a self-managed server, one whose host is that server).',
    link: 'source',
  },
  GITHUB_TOKEN_MISSING: {
    title: 'No GitHub token is stored for this pipeline\'s source.',
    body: 'Store one in the connector\'s account with pipeline-manager infra store-github-token (add --owner <owner> for one GitHub owner only), or choose a CodeConnections connection instead.',
    link: 'source',
  },
  INSPECT_BUILD_NOT_FOUND: {
    title: 'The account connector has no record of that repository read.',
    body: 'Generate again to read the repository through the connection afresh.',
    link: null,
  },
  INSPECT_REGION_UNSUPPORTED: {
    title: 'That connection is outside the account connector\'s own region.',
    body: 'A repository is read through a connection in the region the connector\'s stack is in. Choose a connection in that region.',
    link: null,
  },
  INSPECT_BUSY: {
    title: 'The account connector is already reading other repositories.',
    body: 'Try again in a minute.',
    link: null,
  },
  RUNNER_UPGRADE_UNSUPPORTED: {
    title: 'This account connector cannot upgrade itself.',
    body: 'It was set up without --self-upgrade. Upgrade it by re-running pipeline-manager infra setup-account with AWS credentials for its account: Account connectors shows the command.',
    link: 'runners',
  },
  RUNNER_UP_TO_DATE: {
    title: 'This account connector is already up to date.',
    body: 'It runs the version an upgrade would install, or a newer one. There is nothing to upgrade.',
    link: null,
  },
  RUNNER_UPGRADE_TARGET_UNKNOWN: {
    title: 'There is no version to upgrade this account connector to.',
    body: 'Your organization\'s pipeline toolchain release does not name a stable pipeline-manager version. Ask your platform operator, then try again.',
    link: null,
  },
  RUNNER_UPGRADE_RATE_LIMITED: {
    title: 'Too many account connector upgrades this hour.',
    body: `Your organization can request ${RUNNER_UPGRADES_PER_HOUR} upgrades an hour. Wait, then try again.`,
    link: null,
  },
  RUNNER_BUSY: {
    title: 'This account connector is busy.',
    body: 'A deploy, an undeploy or a repository read is running through it. Upgrade it once that finishes.',
    link: null,
  },
  RUNNER_UPGRADING: {
    title: 'This account connector is upgrading.',
    body: 'Deploys through it wait until its upgrade finishes, usually within a few minutes; starting and stopping pipelines keeps working. Deploy again once the upgrade is done.',
    link: 'runners',
  },
  RUNNER_UPGRADE_TOO_NEW: {
    title: 'This release is too new to install with one click.',
    body: `One-click upgrades wait ${RUNNER_UPGRADE_MIN_RELEASE_AGE_HOURS} hours after a release is published. Try again later, or upgrade by hand with pipeline-manager infra setup-account.`,
    link: null,
  },
  UPGRADE_NOT_ENABLED: {
    title: 'Self-upgrade is not enabled on this account connector.',
    body: 'Its stack was set up without --self-upgrade. Re-run pipeline-manager infra setup-account with --self-upgrade in its AWS account to turn it on.',
    link: 'runners',
  },
  UPGRADE_IN_PROGRESS: {
    title: 'Another upgrade is already running in the account connector\'s AWS account.',
    body: 'Wait for it to finish, then check the connector\'s version again before upgrading.',
    link: null,
  },
  UPGRADE_VERSION_REFUSED: {
    title: 'The account connector refused the version it was asked to install.',
    body: 'It already runs that version or a newer one, or the version is not a stable release. Nothing was changed.',
    link: null,
  },
  UPGRADE_BUILD_NOT_FOUND: {
    title: 'The account connector has no record of this upgrade.',
    body: 'Its upgrade build could not be found in its AWS account. Start the upgrade again.',
    link: null,
  },
  UPGRADE_TIMED_OUT: {
    title: 'The upgrade did not finish in time.',
    body: 'The platform stopped waiting after 45 minutes. Check the connector\'s upgrade build (CodeBuild) in its AWS account, then try again.',
    link: null,
  },
  UPGRADE_VERSION_NOT_REPORTED: {
    title: 'The upgrade finished, but the account connector still reports its old version.',
    body: 'Its stack updated but its code may not have. Re-run pipeline-manager infra setup-account in its AWS account to finish the upgrade.',
    link: 'runners',
  },
  UPGRADE_JOB_ERROR: {
    title: 'The upgrade build failed before it reported a result.',
    body: 'The connector\'s upgrade build (CodeBuild) in its AWS account stopped or crashed before it reported how it went. Check the build\'s log in the account, then try again.',
    link: null,
  },
} satisfies Record<Exclude<RunnerErrorCode, GenericCopyCode>, RunnerErrorCopy>;

/** {@link COPY}, indexable by any string (a server may send a code this build does not know). */
export const RUNNER_ERROR_COPY: Readonly<Record<string, RunnerErrorCopy>> = COPY;

/** Every code the Re-run / Stop banner has specific copy for. (Not api-core's
 *  `RUNNER_ERROR_CODES`, which is the whole catalog.) */
const CODES_WITH_COPY: ReadonlySet<string> = new Set(Object.keys(RUNNER_ERROR_COPY));

/**
 * RUNNERS_UNAVAILABLE's copy by its `details.reason`: only a real operator
 * pause says "paused"; a key-service outage is transient and retried on its own.
 */
export const RUNNERS_UNAVAILABLE_COPY = {
  paused: COPY.RUNNERS_UNAVAILABLE,
  encryption_not_configured: {
    title: 'Account connectors are not set up on this platform.',
    body: 'Secret encryption for connector signing keys is not configured — ask your platform operator. pipeline-manager pipeline run with your own AWS credentials still works.',
    link: null,
  },
  key_service: {
    title: 'Runs can\'t be signed right now because the key service is unreachable.',
    body: 'Queued runs retry automatically.',
    link: null,
  },
} satisfies Record<RunnersUnavailableReason, RunnerErrorCopy>;

/**
 * The copy for a code (a generic sentence for an unknown one). `reason` is a
 * RUNNERS_UNAVAILABLE refusal's `details.reason` (an unknown one reads as the pause copy).
 */
export function runnerErrorCopy(code: string | null | undefined, reason?: unknown): RunnerErrorCopy {
  if (code === 'RUNNERS_UNAVAILABLE' && typeof reason === 'string' && Object.hasOwn(RUNNERS_UNAVAILABLE_COPY, reason)) {
    return RUNNERS_UNAVAILABLE_COPY[reason as RunnersUnavailableReason];
  }
  const known = code && Object.hasOwn(RUNNER_ERROR_COPY, code) ? RUNNER_ERROR_COPY[code] : undefined;
  if (known) return known;
  return {
    title: 'The account connector could not complete the request.',
    body: code ? `It answered ${code}.` : 'It gave no reason.',
    link: 'runners',
  };
}

/** Whether an error is one of the runner Re-run / Stop refusals. */
export function isRunnerError(err: unknown): err is ApiError {
  return err instanceof ApiError && !!err.code && CODES_WITH_COPY.has(err.code);
}

/**
 * The sentence a refused runner write shows (deploy start / cancel, a settings
 * write, a Test ping): a runner catalog code reads its copy, any other refusal
 * the server's own message. Empty for an MFA refusal: the shell shows its own
 * dialog for that, so the caller shows nothing.
 */
export function runnerWriteErrorMessage(e: unknown, fallback: string): string {
  if (e instanceof MfaRequiredError) return '';
  if (isRunnerError(e)) {
    const c = runnerErrorCopy(e.code, e.details?.reason);
    return `${c.title} ${c.body}`;
  }
  return formatError(e, fallback);
}

/**
 * Copy for a failed Test ping's `errorCode` when it is a DELIVERY failure class
 * (the request never got a runner answer) rather than a catalog code. The
 * classes are api-core's `RUNNER_DELIVERY_FAILURE_CLASSES` (the pipeline
 * service's `last_delivery_error` vocabulary); keying the record by that type
 * makes a new class without copy a compile error.
 */
const DELIVERY_FAILURE_COPY: Readonly<Record<RunnerDeliveryFailureClass, { title: string; body: string }>> = {
  timeout: {
    title: 'The connector did not answer in time.',
    body: 'Its Lambda may be throttled, cold-starting slowly or stuck. Check the connector stack in your AWS account, then test again.',
  },
  conn_refused: {
    title: 'The platform could not connect to the connector\'s URL.',
    body: 'Check the connector stack is deployed and its Function URL (or API Gateway) is reachable — an IP allowlist must include the platform\'s addresses.',
  },
  dns_nxdomain: {
    title: 'The connector\'s URL no longer exists.',
    body: 'Its Function URL or API Gateway was deleted. Re-run pipeline-manager infra setup-account to redeploy it.',
  },
  aws_403_url_gone: {
    title: 'AWS refused the request before it reached the connector.',
    body: 'The Function URL was deleted or its auth type changed, or an API Gateway allowlist blocks the platform. Re-run pipeline-manager infra setup-account.',
  },
  http_5xx: {
    title: 'The connector failed while answering.',
    body: 'Its Lambda\'s logs in your AWS account say why. Fix it, then test again.',
  },
  http_429: {
    title: 'The connector is throttled.',
    body: 'AWS is rate-limiting its Lambda. Wait a minute, then test again.',
  },
};

const DELIVERY_FAILURE_CLASS_SET: ReadonlySet<string> = new Set(RUNNER_DELIVERY_FAILURE_CLASSES);

function isDeliveryFailureClass(code: string | null | undefined): code is RunnerDeliveryFailureClass {
  return !!code && DELIVERY_FAILURE_CLASS_SET.has(code);
}

/** The sentence a failed Test ping shows for its `errorCode`. */
export function runnerTestFailureCopy(code: string | null | undefined): string {
  const c = isDeliveryFailureClass(code) ? DELIVERY_FAILURE_COPY[code] : runnerErrorCopy(code);
  return `${c.title} ${c.body}`;
}

/** Run-request states nothing further happens after. */
export const TERMINAL_RUN_REQUEST_STATUSES: ReadonlySet<RunRequestStatus> = new Set(TERMINAL_RUN_REQUEST_STATUS_LIST);

/** A bare egress address as the CIDR `--allow-ip` wants (`/32`, `/128`). */
export function asCidr(ip: string): string {
  const v = ip.trim();
  if (v.includes('/')) return v;
  return v.includes(':') ? `${v}/128` : `${v}/32`;
}

/** One POSIX-shell word, literal whatever it holds (`$`, backticks, quotes):
 *  single-quoted, an embedded `'` closed, escaped and reopened. A JSON string
 *  is double-quoted, which a shell still expands `$(…)` and backticks inside. */
function shellQuote(v: string): string {
  return `'${v.replace(/'/g, `'\\''`)}'`;
}

/**
 * A connector's SECONDARY line, wherever it appears under its name: its AWS
 * account and home region (`111111111111 · us-east-1`), null until known. The
 * connector id is never here — only in its details on the runners page.
 */
export function connectorSecondary(r: { awsAccountId: string | null; awsHomeRegion: string | null }): string | null {
  if (!r.awsAccountId) return null;
  return r.awsHomeRegion ? `${r.awsAccountId} · ${r.awsHomeRegion}` : r.awsAccountId;
}

/** The install command for an account connector in `region`; `allowIps` = the API Gateway variant; `label` its name. */
export function setupAccountCommand(opts: { region: string; label?: string; allowIps?: string[] }): string {
  const parts = ['pipeline-manager infra setup-account', `--region ${opts.region || '<region>'}`];
  if (opts.allowIps && opts.allowIps.length > 0) parts.push('--api-gateway', `--allow-ip ${opts.allowIps.map(asCidr).join(' ')}`);
  if (opts.label?.trim()) parts.push(`--name ${shellQuote(opts.label.trim())}`);
  return parts.join(' ');
}

/**
 * Why `label` can't be a connector's NAME, as it is typed (null: it can):
 * free text, 1-64 characters, no control characters (api-core
 * runnerLabelError — the rule the CLI's --name and the API enforce), and
 * unique ignoring case among the org's other non-revoked connectors
 * (`taken`): the API answers 409 RUNNER_LABEL_TAKEN otherwise.
 */
export function runnerLabelProblem(label: string, taken: readonly string[] = []): string | null {
  const value = label.trim();
  if (runnerLabelError(value)) return `Name ${RUNNER_LABEL_MESSAGE}.`;
  if (taken.some((t) => t.toLowerCase() === value.toLowerCase())) return `Another connector is already named "${value}".`;
  return null;
}

// -- Account connectors (/dashboard/runners) ----------------------------------

/** Account connectors: THE place a connector is viewed and managed. */
export const ACCOUNT_CONNECTORS_HREF = '/dashboard/runners';

/** The query naming the connector Account connectors opens and scrolls to: its id, or its name. */
export const CONNECTOR_QUERY = 'connector';

/** Account connectors, opened on one connector by its id (or its name, where only that is known); the page itself without one. */
export function connectorHref(idOrName: string | null | undefined): string {
  return idOrName ? `${ACCOUNT_CONNECTORS_HREF}?${CONNECTOR_QUERY}=${encodeURIComponent(idOrName)}` : ACCOUNT_CONNECTORS_HREF;
}

/** The connector statuses, worst first (the order IS the rank). */
const CONNECTOR_STATUS_ORDER = [
  'account-changed', 'unreachable', 'reporting-failing', 'deploys-off', 'setup-not-finished', 'healthy', 'revoked',
] as const;
type ConnectorStatusKind = (typeof CONNECTOR_STATUS_ORDER)[number];

export interface ConnectorStatus {
  kind: ConnectorStatusKind;
  label: string;
  color: BadgeColor;
  /** Lower is worse: sorting ascending puts problems first. */
  rank: number;
  /** A problem someone should act on (every status but Healthy and Revoked). */
  needsAttention: boolean;
}

const STATUS_STYLE: Readonly<Record<Exclude<ConnectorStatusKind, 'reporting-failing'>, { label: string; color: BadgeColor }>> = {
  'account-changed': { label: 'Account changed', color: 'red' },
  unreachable: { label: 'Unreachable', color: 'red' },
  'deploys-off': { label: 'Deploys off', color: 'yellow' },
  'setup-not-finished': { label: 'Setup not finished', color: 'yellow' },
  healthy: { label: 'Healthy', color: 'green' },
  revoked: { label: 'Revoked', color: 'gray' },
};

/**
 * A connector's ONE status, the worst that holds: Account changed (it answers
 * from another AWS account or home region), Unreachable, Reporting failing · N
 * (failed EventBridge events waiting), Deploys off (its stack can be switched
 * to deploys), Setup not finished, Healthy. A revoked one reads Revoked.
 */
export function connectorStatus(
  r: Pick<PipelineRunner, 'status' | 'health' | 'accountMismatchId' | 'homeRegionMismatch' | 'reporting' | 'enableDeploy'>,
): ConnectorStatus {
  let kind: ConnectorStatusKind;
  if (r.status === 'revoked') kind = 'revoked';
  else if (r.accountMismatchId || r.homeRegionMismatch) kind = 'account-changed';
  else if (r.status === 'active' && r.health === 'unreachable') kind = 'unreachable';
  else if ((r.reporting?.failedEvents ?? 0) > 0) kind = 'reporting-failing';
  else if (r.enableDeploy) kind = 'deploys-off';
  else if (r.status === 'pending') kind = 'setup-not-finished';
  else kind = 'healthy';
  const style = kind === 'reporting-failing'
    ? { label: `Reporting failing · ${r.reporting?.failedEvents ?? 0}`, color: 'yellow' as const }
    : STATUS_STYLE[kind];
  return { kind, ...style, rank: CONNECTOR_STATUS_ORDER.indexOf(kind), needsAttention: kind !== 'healthy' && kind !== 'revoked' };
}

/** Account connectors' filters. */
export const CONNECTOR_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'update', label: 'Update available' },
  { value: 'shared', label: 'Shared with this team' },
] as const;
export type ConnectorFilter = (typeof CONNECTOR_FILTERS)[number]['value'];

type FilterableConnector = Pick<PipelineRunner, 'status' | 'health' | 'accountMismatchId' | 'homeRegionMismatch' | 'reporting' | 'enableDeploy' | 'updateAvailable'> & { fromOrgId?: string };

const CONNECTOR_FILTER_MATCH = {
  all: () => true,
  attention: (r) => connectorStatus(r).needsAttention,
  update: (r) => r.updateAvailable,
  shared: (r) => !!r.fromOrgId,
} satisfies Record<ConnectorFilter, (r: FilterableConnector) => boolean>;

/**
 * Whether a connector is listed under `filter`. A revoked one is listed (greyed)
 * only under All with `showRevoked`: it needs no attention and has nothing to
 * upgrade. `fromOrgId` marks a parent's connector shared with this team.
 */
export function connectorMatchesFilter(r: FilterableConnector, filter: ConnectorFilter, showRevoked: boolean): boolean {
  if (r.status === 'revoked') return showRevoked && filter === 'all';
  return CONNECTOR_FILTER_MATCH[filter](r);
}

/** The own connectors one click can upgrade now (Upgrade all offers them all at once). */
export function upgradeAllCandidates<R extends PipelineRunner>(own: readonly R[], nowMs: number): R[] {
  return own.filter((r) => runnerUpgradeControl(r, nowMs).kind === 'upgrade');
}

// -- Connector upgrades --------------------------------------------------------

/** A failed upgrade's copy: api-core's headline and verdicts, plus what to do. */
export interface RunnerUpgradeErrorCopy {
  title: string;
  body: string;
  /** Clicking Upgrade again can succeed without anyone changing the account. */
  retryable: boolean;
  /** Someone with AWS credentials must act in the account (the page shows the setup-account command). */
  needsOperator: boolean;
}

const RERUN_SETUP = 'Someone with AWS credentials for the connector\'s account must re-run pipeline-manager infra setup-account there (the command is below).';

/** What to do after each upgrade-job failure (the headlines are api-core's RUNNER_UPGRADE_ERRORS). */
const UPGRADE_JOB_ERROR_BODY: Readonly<Record<RunnerUpgradeErrorCode, string>> = {
  UPGRADE_VERSION_NOT_FOUND: 'Nothing was changed. Your platform operator\'s toolchain release names a version that is not published; ask them to check it.',
  UPGRADE_NOT_NEWER: 'Nothing was changed: the connector is already current. Refresh this page to see its version.',
  UPGRADE_PRERELEASE_REFUSED: 'Nothing was changed. Ask your platform operator to name a stable release.',
  UPGRADE_RELEASE_TOO_NEW: 'The connector\'s own minimum release age has not passed yet. Nothing was changed; try again later.',
  UPGRADE_REGISTRY_UNREACHABLE: 'Nothing was changed. The connector\'s account may block outbound access to registry.npmjs.org, or the registry was down. Try again.',
  UPGRADE_INTEGRITY_FAILED: 'Nothing was installed. Tell your platform operator: the published package does not match its checksum.',
  UPGRADE_SIGNATURE_FAILED: 'Nothing was installed. Tell your platform operator: the release\'s registry signature is not valid.',
  UPGRADE_PROVENANCE_FAILED: 'Nothing was installed: the release could not be proven to come from the Pipeline Builder release workflow. Tell your platform operator.',
  UPGRADE_PROTOCOL_MISMATCH: `This release changes how connectors upgrade, so it cannot install itself. ${RERUN_SETUP}`,
  UPGRADE_JOB_TAMPERED: `Nothing was changed: the upgrade job stored in the account no longer matches the one setup-account installed. ${RERUN_SETUP}`,
  UPGRADE_RENDER_FAILED: `Nothing was changed. ${RERUN_SETUP}`,
  UPGRADE_TEMPLATE_REFUSED: `Nothing was changed: an upgrade may not alter its own machinery or replace the connector's endpoint. ${RERUN_SETUP}`,
  UPGRADE_NEEDS_OPERATOR: `It needs a choice only a person can make (a new setting or resource type). ${RERUN_SETUP}`,
  UPGRADE_STACK_BUSY: 'Nothing was changed. Wait for the stack\'s other update to finish, then try again.',
  UPGRADE_STACK_POLICY_MISSING: `Nothing was changed: the stack is not locked the way setup-account leaves it. ${RERUN_SETUP}`,
  UPGRADE_STACK_FAILED: `The connector keeps running its previous version. The stack's events in CloudFormation say why. ${RERUN_SETUP}`,
  UPGRADE_CODE_FAILED: `The connector may be half-upgraded until its code is updated. ${RERUN_SETUP}`,
};

/**
 * A failed upgrade's copy from its recorded code (null without one): a job
 * code reads its own next step; an upgrade runner code reads its runner
 * banner body; any other code a generic next step by its verdicts.
 */
export function runnerUpgradeErrorCopy(code: string | null | undefined): RunnerUpgradeErrorCopy | null {
  const meta = runnerUpgradeFailure(code);
  if (!meta || !code) return null;
  const known = Object.hasOwn(RUNNER_ERROR_COPY, code) ? RUNNER_ERROR_COPY[code] : undefined;
  const body = isRunnerUpgradeErrorCode(code) ? UPGRADE_JOB_ERROR_BODY[code]
    : known && code.startsWith('UPGRADE_') ? known.body
      : meta.needsOperator ? RERUN_SETUP
        : 'Nothing was changed. Check the connector answers (Test it in its details on Account connectors), then try again.';
  return { title: meta.title, body, retryable: meta.retryable, needsOperator: meta.needsOperator };
}

/** Each upgrade stage as a step (`done` is the end, not a step). */
export const RUNNER_UPGRADE_STAGE_LABEL: Readonly<Record<RunnerUpgradeStage, string>> = {
  starting: 'Starting the upgrade job',
  resolving: 'Checking the release',
  verifying: 'Verifying the release',
  rendering: 'Building the new stack template',
  validating: 'Checking the stack changes',
  updating_stack: 'Updating the stack',
  updating_code: 'Updating the connector code',
  done: 'Done',
};

const UPGRADE_STEP_STAGES: readonly RunnerUpgradeStage[] = RUNNER_UPGRADE_STAGES.filter((s) => s !== 'done');

export type UpgradeStepState = 'done' | 'current' | 'pending' | 'failed';

/** Each step of an upgrade with its state, from the stage it is (or ended) in and its status. */
export function runnerUpgradeSteps(u: Pick<RunnerUpgradeDto, 'stage' | 'status'>): Array<{ stage: RunnerUpgradeStage; label: string; state: UpgradeStepState }> {
  const at = u.status === 'succeeded' ? UPGRADE_STEP_STAGES.length : Math.max(0, UPGRADE_STEP_STAGES.indexOf(u.stage ?? 'starting'));
  return UPGRADE_STEP_STAGES.map((s, i) => ({
    stage: s,
    label: RUNNER_UPGRADE_STAGE_LABEL[s],
    state: i < at ? 'done' : i === at ? (u.status === 'failed' ? 'failed' : 'current') : 'pending',
  }));
}

const IN_FLIGHT: ReadonlySet<string> = new Set(IN_FLIGHT_RUNNER_UPGRADE_STATES);

/** Whether an upgrade is still requested or running (polled). */
export function isUpgradeInFlight(u: Pick<RunnerUpgradeDto, 'status'> | null | undefined): boolean {
  return !!u && IN_FLIGHT.has(u.status);
}

/** A version cell: the current version ("Unknown" when none), the newer one when available, and whether it is known current. */
export function runnerVersionSummary(r: { version: string | null; latestVersion: string | null; updateAvailable: boolean }): { current: string; available: string | null; upToDate: boolean } {
  return {
    current: r.version ?? 'Unknown',
    available: r.updateAvailable && r.latestVersion ? r.latestVersion : null,
    upToDate: !r.updateAvailable && !!r.latestVersion && !!r.version,
  };
}

/**
 * Which upgrade control a connector gets (own connectors; `nowMs` for the
 * release-age wait):
 *  - `progress` — an upgrade is in flight (followed whatever else holds);
 *  - `none` — not active, or the latest version is unknown;
 *  - `up-to-date`;
 *  - `blocked` — it cannot be upgraded until it answers (or its account is confirmed);
 *  - `instructions` — no `upgrade:1`, or the last failure to this target is
 *    not fixed by clicking again: the setup-account command;
 *  - `available-from` — the release is younger than the one-click wait;
 *  - `upgrade` — the one-click button.
 * `failure` is the latest upgrade when it failed on the CURRENT target (a
 * failure to an older target is moot once a newer release is out).
 */
export type RunnerUpgradeControl =
  | { kind: 'progress'; upgrade: RunnerUpgradeDto }
  | { kind: 'none' }
  | { kind: 'up-to-date' }
  | { kind: 'blocked'; reason: string; failure: RunnerUpgradeDto | null }
  | { kind: 'instructions'; failure: RunnerUpgradeDto | null }
  | { kind: 'upgrade'; failure: RunnerUpgradeDto | null }
  | { kind: 'available-from'; at: string; failure: RunnerUpgradeDto | null };

export function runnerUpgradeControl(r: PipelineRunner, nowMs: number): RunnerUpgradeControl {
  if (r.upgrade && isUpgradeInFlight(r.upgrade)) return { kind: 'progress', upgrade: r.upgrade };
  if (r.status !== 'active' || !r.latestVersion) return { kind: 'none' };
  if (!r.updateAvailable) return { kind: 'up-to-date' };
  const failure = r.upgrade?.status === 'failed' && r.upgrade.targetVersion === r.latestVersion ? r.upgrade : null;
  if (r.accountMismatchId || r.homeRegionMismatch) {
    return { kind: 'blocked', reason: 'It answers from another AWS account or region: Confirm the new account in its details first.', failure };
  }
  if (r.health === 'unreachable') return { kind: 'blocked', reason: 'It is not answering: Test it in its details once it is fixed.', failure };
  if (!(r.capabilities ?? []).includes(UPGRADE_CAPABILITY)) return { kind: 'instructions', failure };
  if (failure && !runnerUpgradeFailure(failure.errorCode)?.retryable) return { kind: 'instructions', failure };
  const at = r.upgradeAvailableAt ? Date.parse(r.upgradeAvailableAt) : NaN;
  if (Number.isFinite(at) && at > nowMs) return { kind: 'available-from', at: r.upgradeAvailableAt!, failure };
  return { kind: 'upgrade', failure };
}
