# @pipeline-builder/pipeline-events

📖 **[View documentation](https://docs.pipeline-builder.io/)**

AWS Lambda handler for [Pipeline Builder](https://docs.pipeline-builder.io/) that ingests CodePipeline state-change events from EventBridge and forwards normalized payloads to the reporting service.

> Not a library: nothing imports it. Its source is bundled into `@pipeline-builder/pipeline-manager` as `dist/lambda/events-handler.js`, and `pipeline-manager infra setup-account` uploads that bundle as the events Lambda of the account connector stack (`pipeline-manager/src/templates/account-stack.json`: EventBridge rule, SQS queue and dead-letter queue, IAM role, this handler).

## Responsibilities

1. Receives CodePipeline (pipeline / stage / action) events delivered as an SQS batch sourced from EventBridge.
2. Classifies each record into a normalized event type (`PIPELINE`, `STAGE`, `ACTION`) and derives status, start/completion times (`completedAt` on every terminal state: `SUCCEEDED`, `FAILED`, `CANCELED`, `STOPPED`, `SUPERSEDED`, `ABANDONED`), run duration, and — on failures — the `errorMessage` (from the action's `execution-result.external-execution-summary`).
3. Resolves each pipeline's tags via `codepipeline:ListTagsForResource`, cached per pipeline. The ARN and AWS account never leave AWS, so there is no masking/secret to manage. Untagged (unregistered) pipelines are skipped.
4. Resolves the DORA **commit range** in-account for source/deploy events (when `DORA_ENABLED`) and attaches `commitTimestamp`/`commitCount`.
5. Posts the normalized batch (keyed by `pipelineId`) to the reporting service via `POST /api/reports/events`. A transient failure (5xx, throttling, a network error) returns every carried record for redelivery. A refusal of the content (`400`, `413`, `422` — e.g. one event over the 8 KB `detail` bound) is not retried as a batch: each event is resent on its own, the accepted ones land, a refused one is dropped and logged as `Reporting ingest refused an event; dropping it` (with its `messageId`, `pipelineId` and the ingest's answer — the message to count with a log metric filter), and one whose resend fails transiently is redelivered.
6. After a successful batch, emits a **delivery-health** signal and **self-heals the dead-letter queue**.

CodeBuild `Build State` events are skipped: a build project can be shared across pipelines, so there is no clean 1:1 mapping to a pipeline id.

### Tag standard (pipeline-core generates → this forwarder parses)

| Tag | Value | Purpose |
|---|---|---|
| `pb.pipeline-id` | `<platform pipelineId>` | The platform pipeline id to report against. Pipelines **without** this tag are unregistered and skipped. |
| `pb.deploys` | `<stage>:<env>` pairs joined by `+`, e.g. `Deploy-stg:staging+Deploy-prod:production` | Declares which stages are deploys and to which environment. CodePipeline-tag-safe (`:` `+` allowed; no JSON). |

The forwarder parses `pb.deploys` into a `stage → environment` map. For a `STAGE`/`ACTION` event it sets `environment` **only** when the event's stage matches a key in the map — that (and only that) marks the event as a deploy (`isDeploy` is derived server-side as `environment IS NOT NULL`). `PIPELINE` events have no stage and are never deploys.

## Data forwarded to the platform

The Lambda forwards **only pipeline-execution telemetry** — enough to compute
success rates, stage/action timing, and DORA metrics. It runs **inside your AWS
account**; the reporting service only ever receives the normalized payload below.

### NOT forwarded (stays in your AWS account)

- **AWS account number** — explicitly stripped from every event (`delete detail.account`).
- **The pipeline ARN** (`arn:aws:codepipeline:<region>:<account>:<name>`) — built only as a
  transient handle to look up the pipeline's `pb.pipeline-id` tag, then discarded; it is
  never stored or sent.
- **Source-revision URLs** (`revisionUrl`) — read only in-account to classify the source type
  (CodeCommit / GitHub / Bitbucket) for commit-range resolution; not forwarded on their own.
- **AWS credentials / IAM** and any account-identifying identifiers.

The platform stores no AWS account id anywhere (schemas, JWTs, and APIs are account-id-free
by design), so there is nothing to mask.

### Forwarded payload (per event)

`POST /api/reports/events` with a batch of:

| Field | Type | Notes |
|---|---|---|
| `pipelineId` | string | The **platform** pipeline id (from the `pb.pipeline-id` tag) — not the ARN |
| `region` | string? | The AWS region the event came from. Not stored on the event; a first-event self-registration records it |
| `pipelineName` | string? | The CodePipeline name (`detail.pipeline`) — the name the pipeline actually deployed as. Not stored on the event; a first-event self-registration records it in the registry in place of the derived name (and flags a mismatch). No stack name is sent: the event carries none |
| `eventSource` | `codepipeline` | |
| `eventType` | `PIPELINE` \| `STAGE` \| `ACTION` | |
| `status` | enum | The CodePipeline state (`SUCCEEDED`/`FAILED`/…) |
| `idempotencyKey` | string | Deterministic dedupe key derived from the event's own identity (no PII) |
| `executionId` | string? | CodePipeline execution GUID |
| `stageName` / `actionName` | string? | |
| `errorMessage` | string? | Human-readable failure summary (capped), on failures |
| `startedAt` / `completedAt` | ISO 8601? | Event timestamps |
| `durationMs` | number? | |
| `commitSha` / `commitRef` | string? | Source revision — DORA deploy attribution |
| `commitTimestamp` | ISO 8601? | Oldest-unshipped commit time for the range since the last deploy — resolved **in-account**. Omitted when unresolvable (reporting falls back to `unknown`) |
| `commitCount` | number? | Number of commits (≥1) in that range. Omitted when unresolvable |
| `environment` | string? | Set only when the event's stage is listed in the pipeline's `pb.deploys` tag (⇒ this event is a deploy) |
| `detail` | object | The raw CodePipeline event detail **with `account` removed** — carries the execution result (log URL, error code) for drill-down |

### Commit-range resolution (in-account, `DORA_ENABLED` only)

For a source/deploy event carrying a `commitSha`, the forwarder resolves the commit timestamp(s) for the range **since the last deploy of that pipeline**, entirely inside your AWS account, per source type detected from the revision URL:

- **CodeCommit** → AWS SDK `codecommit:GetCommit` (walks first-parents back to the previous shipped commit).
- **GitHub / CodeConnections-GitHub** → GitHub REST `compare` / `commits` API. Authenticated with the org's `pipeline-builder/{orgId}/github-token` secret when present (the secret name is derived from `PLATFORM_SECRET_NAME` by swapping the trailing `/platform` for `/github-token`; the value is the raw token string). Falls back to best-effort unauthenticated calls otherwise.
- **Bitbucket** → Bitbucket REST commit API (single-commit).

It emits `commitTimestamp` (oldest unshipped commit) and `commitCount`. Results are cached per commit; SCM rate limits (403/429) trigger a short cooldown; and **any** failure simply omits the fields — commit resolution never fails the batch. The last-shipped commit is tracked in-memory per warm container, so the first deploy after a cold start resolves as a single commit.

### Delivery health + self-healing redrive

After a **successful** batch POST, the forwarder (throttled per warm container, best-effort, never failing the batch):

1. POSTs a delivery-health signal to `POST /api/reports/ingest-health` `{ forwarded, dropped, lastEventAt }` so the Reports UI can show flowing / stale / dropping. `forwarded` accumulates across batches between health posts; `dropped` is the current DLQ depth snapshot; `lastEventAt` is the newest event timestamp seen.
2. If the dead-letter queue is non-empty **and** no message-move task is already running, starts an SQS `StartMessageMoveTask` (DLQ → main queue) so retryable failures self-heal without a new AWS service. Guarded: success-gated, one-at-a-time (`ListMessageMoveTasks`), and throttled. Idempotent ingest (`idempotencyKey`) prevents double-counting on redelivery. The DLQ ARN defaults to `<main-queue-arn>-dlq` (derived from the SQS trigger ARN) and is set explicitly by the account connector stack as `EVENT_DLQ_ARN`. A poison-age ceiling (`EVENT_DLQ_REDRIVE_MAX_AGE_SEC`, default 6 h) skips the redrive when the DLQ's oldest message is older than that, so a message that always fails can't loop. The age is read from the CloudWatch `AWS/SQS ApproximateAgeOfOldestMessage` metric; while no datapoint is available the redrive is deferred to a later batch.

## Key exports

| Export | Purpose |
|---|---|
| `handler(event: SQSEvent)` | The Lambda entry point. Parses + resolves the SQS batch and POSTs normalized events to the reporting service. |

## Runtime

- Lambda Node.js runtime, using the runtime-provided `@aws-sdk` clients (`client-codepipeline`, `client-secrets-manager`, and — loaded lazily only when needed — `client-codecommit`, `client-codebuild`, `client-cloudwatch-logs`, `client-sqs`, `client-cloudwatch` and `client-ssm`).
- Triggered by an SQS queue fed by an EventBridge rule matching the `aws.codepipeline` source; processes events in batches and POSTs them in a single request per invocation.
- Configuration is read only in `src/config.ts`; the account connector stack sets `PLATFORM_BASE_URL`, `PLATFORM_SECRET_NAME`, `DORA_ENABLED`, `EVENT_DLQ_ARN` and `LAST_EVENT_PARAMETER` (the SSM parameter stamped with the last delivered event's time, which the connector's events health reads). A malformed value fails the batch with a message naming the variable.
- Optional tunables (positive whole numbers): `REPORTING_FETCH_TIMEOUT_MS` (5000), `SCM_FETCH_TIMEOUT_MS` (3000), `SCM_COOLDOWN_MS` (120000), `EVENT_HEALTH_INTERVAL_MS` (60000), `EVENT_LAST_STAMP_INTERVAL_MS` (60000), `EVENT_DLQ_REDRIVE_INTERVAL_MS` (300000), `EVENT_DLQ_REDRIVE_MAX_AGE_SEC` (21600), `EVENT_TAG_CACHE_TTL_MS` (900000), `EVENT_TAG_MISS_CACHE_TTL_MS` (300000).
- Authenticates with an opaque `pb_sa_…` service-account key: `PLATFORM_ACCESS_KEY` (set directly) or the `password` field of the `PLATFORM_SECRET_NAME` secret (created via `pipeline-manager infra store-token`). The key is traded at `/api/auth/token/exchange` for a short-lived token, cached per warm container.

### IAM required by this handler

The execution role (`EventsRole` in the account connector stack, `pipeline-manager/src/templates/account-stack.json`) grants, in this account and region only:

| Action | Resource | Used by |
|---|---|---|
| `codepipeline:ListTagsForResource` | the pipelines | Tag resolution. An `AccessDenied` here is logged as an error and **fails the batch**, so a missing grant is visible rather than silent. |
| `codepipeline:GetPipelineExecution` | the pipelines | The commit a finished deploy stage shipped (`artifactRevisions`): CodePipeline's stage events carry none, and DORA lead time needs it. Best-effort: an `AccessDenied` is logged once and the deploy forwards without a commit. |
| `secretsmanager:GetSecretValue` | `pipeline-builder/<OrgId>/reporting-ingest-*` | The service-account key traded for the platform token (auth). |
| `secretsmanager:GetSecretValue` | `pipeline-builder/<OrgId>/github-token-*`, `pipeline-builder/<OrgId>/github-token/*` (only with `DORA_ENABLED`) | GitHub/Bitbucket commit resolution: the repository owner's `github-token/<owner>` first, then the org default `github-token`. Best-effort: neither present/readable ⇒ unauthenticated fallback. |
| `codecommit:GetCommit` | the CodeCommit repositories (only with `DORA_ENABLED`) | CodeCommit commit resolution. Best-effort. |
| `codebuild:BatchGetBuilds` | the CodeBuild projects | A failed CodeBuild action's log location, for its structured failure reason (`src/failure-reason.ts`). Best-effort. |
| `logs:FilterLogEvents` | `/aws/codebuild/*` log groups | Finding the `PB_SYNTH_FAILURE` line in that build's log. Best-effort. |
| `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:GetQueueAttributes` | the main queue | The SQS trigger. |
| `sqs:GetQueueAttributes`, `sqs:ListMessageMoveTasks`, `sqs:StartMessageMoveTask` | the main queue and the **dead-letter queue** | DLQ depth and the self-healing redrive. |
| `sqs:ReceiveMessage`, `sqs:DeleteMessage` on the dead-letter queue; `sqs:SendMessage` on the main queue | the two queues | What SQS requires of the caller of a message-move task (DLQ → main queue). |
| `cloudwatch:GetMetricStatistics` | `*` (no resource-level scoping) | The DLQ's oldest-message age (`AWS/SQS ApproximateAgeOfOldestMessage`) for the redrive's poison-age ceiling. It is a CloudWatch metric, not a queue attribute. Missing/denied ⇒ redrive skipped. |
| `ssm:PutParameter` | `/pipeline-builder/events<suffix>/last-event` | Stamping the last delivered event's time (`LAST_EVENT_PARAMETER`). Best-effort. |

Every path except tag resolution is best-effort: a missing grant omits the field or skips the step and never fails the batch.

## Development

```bash
pnpm build   # projen build (compile + lint + test + package)
pnpm test    # run the Jest test suite
```

## License

Apache-2.0. See [LICENSE](./LICENSE).
