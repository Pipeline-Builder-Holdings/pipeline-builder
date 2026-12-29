// GENERATED FROM docs/api-reference.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 5bf132ce9cf9c0ba0e2ad02f75422c9aba5c03cb672f76549d2421f5fb3dd7de
// SPDX-License-Identifier: Apache-2.0
import { Code } from 'lucide-react';
import type { HelpTopic } from '../types';

export const apiReferenceTopic: HelpTopic = {
  "icon": Code,
  "id": "api-reference",
  "title": "API Reference",
  "description": "REST API endpoints and usage examples",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "REST endpoints for pipelines, plugins, the Ask assistant, compliance, quota, organizations and reporting."
        }
      ],
      "anchor": "api-reference"
    },
    {
      "id": "highlights",
      "title": "Highlights",
      "blocks": [
        {
          "type": "list",
          "items": [
            "One header on every request: Authorization: Bearer <JWT>. The tenant comes from the token's organization, not from a header.",
            "Paths here are service-relative. Every route is served through the gateway under /api, so /pipelines/:id is /api/pipelines/:id over the wire.",
            "The gateway does not validate tokens. Each service does; the gateway only decodes claims for its access log.",
            "Many routes consume quota as well as a permission, and the tables say which.",
            "Responses share one envelope — success, paginated and error — so a client parses one shape.",
            "find endpoints are the exact-match CLI surface; the dashboard filters the list endpoints instead.",
            "Reporting endpoints are split by entitlement. Build health is standard on every tier; DORA needs advanced_reporting."
          ]
        }
      ],
      "anchor": "highlights"
    },
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "This reference catalogs the REST endpoints exposed by the Pipeline Builder services, with each route's method, path, description and — where applicable — the fine-grained permission or quota it consumes."
        },
        {
          "type": "text",
          "content": "It is for API integrators and operators calling the platform directly. Endpoints are grouped by service, followed by common query parameters, worked curl examples, and the shared response envelope. For the permission names in the Organization table, see Roles & Permissions."
        }
      ],
      "anchor": "overview"
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "list",
          "items": [
            "A request arrives at the Nginx gateway, which terminates TLS and routes by path prefix under /api.",
            "The gateway decodes the token's claims for its access log only — it does not validate them. See Authentication.",
            "The owning service validates the token and resolves the caller's permissions.",
            "The token's organization scopes the request to one tenant. The gateway overwrites any client-sent x-org-id with the token's org, and the services re-derive the tenant from the verified token, so a caller cannot reach another org's resources by sending a header. To act in another org you belong to, switch organization and use the new token.",
            "The route's gate runs — permission, feature entitlement, scope or assurance level — and a refused write is audited.",
            "Quota is consumed where the route declares it, against the account root's pooled cap.",
            "The response comes back in the shared envelope, success or error."
          ]
        }
      ],
      "anchor": "how-it-works"
    },
    {
      "id": "configuration",
      "title": "Configuration",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Get a credential. An access key from pipeline-manager auth pat or the dashboard, exchanged for a short-lived token; or a service-account key for automation. See Authentication.",
            "Send the token on every call as Authorization: Bearer <token>.",
            "Prefix paths with /api when calling over the wire.",
            "Check the permission column before wiring a call, and grant it via a Role rather than a membership label.",
            "Handle the error envelope, not just the status: the machine-readable code is the stable contract. See Error Handling.",
            "Expect quota refusals (429) on the metered routes, and read the limit from the response."
          ]
        }
      ],
      "anchor": "configuration"
    },
    {
      "id": "authentication",
      "title": "Authentication",
      "blocks": [
        {
          "type": "text",
          "content": "All requests require one header:"
        },
        {
          "type": "table",
          "headers": [
            "Header",
            "Description"
          ],
          "rows": [
            [
              "Authorization",
              "Bearer <JWT> -- obtained from the platform login endpoint"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The request's organization is the token's. An x-org-id header is not needed: the gateway overwrites it with the token's org, and a service honours it only for a system admin on the few cross-org admin routes that opt in."
        },
        {
          "type": "note",
          "content": "Paths in this document are service-relative. Every route is served through the Nginx gateway under the /api prefix, so the table entry /pipelines/:id is called as https://<host>/api/pipelines/<id> — as the curl examples below show."
        },
        {
          "type": "text",
          "content": "Access tokens are ES256, signed only by platform, and carry a kid naming the signing key; every service verifies them against the key set at GET /.well-known/jwks.json (public, unauthenticated, cacheable). See Authentication → how tokens are signed."
        },
        {
          "type": "text",
          "content": "Access tokens are short-lived — 900 s (15 min) by default, set by JWT_EXPIRES_IN with optional per-tier overrides via JWT_EXPIRES_IN_<TIER>. The short TTL is what makes privilege changes take effect quickly; see Permissions → session invalidation. Use the refresh-token endpoint to obtain a new access token without re-authenticating."
        },
        {
          "type": "text",
          "content": "Routes marked + step-up additionally require a short-lived step-up token in X-Step-Up-Token, earned from one of the platform's step-up endpoints:"
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "POST",
              "/auth/step-up",
              "Re-verify the account password, { password } → { stepUpToken, expiresAt, method: 'password' }. A wrong password is 401 INVALID_CREDENTIALS; an account under the sign-in password lockout is 429 RATE_LIMIT_EXCEEDED (details.retryAfterSeconds)"
            ],
            [
              "POST",
              "/auth/step-up/webauthn/options + /verify",
              "Re-verify with a passkey: /options returns { ceremonyId, options }, /verify takes { ceremonyId, response } → { stepUpToken, expiresAt, method: 'webauthn' }. 409 when the account has no passkey"
            ],
            [
              "POST",
              "/auth/step-up/totp",
              "Re-verify with an authenticator-app code, { code } → { stepUpToken, expiresAt, method: 'totp', via }. A recovery code works here too (via: 'recovery'); 401 TOTP_INVALID_CODE for a wrong code, 409 when the account has no authenticator, 429 TOTP_LOCKED_OUT when it is locked out after repeated wrong codes"
            ],
            [
              "POST",
              "/auth/step-up/reauth",
              "Start a provider re-auth ({ type: 'oauth', provider } or { type: 'sso', orgId }) → { url, state, expiresAt }; the only step-up an account with no password has"
            ],
            [
              "POST",
              "/auth/step-up/reauth/callback",
              "Exchange that flow's { code, state } → { stepUpToken, expiresAt, method: 'reauth' }"
            ],
            [
              "POST",
              "/auth/device/code + /auth/device/token",
              "The CLI's step-up: ask with { step_up: true }, and the browser approval's own step-up is returned as step_up_token on the approved poll — so pipeline-manager auth pat needs no password"
            ]
          ]
        },
        {
          "type": "text",
          "content": "GET /user/profile reports which factors the account has (authFactors: hasPassword, passkeyCount, hasTotp, providers). The /auth/step-up endpoints share ONE per-user budget of 5 attempts/minute; the password path adds the sign-in password lockout on top, and TOTP its own per-account lockout, because a 6-digit code is small enough that a request limiter alone is not the real bound. See Authentication → step-up."
        },
        {
          "type": "text",
          "content": "Internal routes are not part of this API"
        },
        {
          "type": "text",
          "content": "A handful of endpoints exist ONLY for service-to-service calls and are closed to every user token, including a superadmin's: every internal contract (/internal/* and /<service>/internal/* — e.g. the entity-event ingest POST /compliance/internal/events/entity, the org-onboarding hook POST /compliance/internal/subscriptions/auto-subscribe, and the entitlement sync legs /compliance/internal/entitlements/:orgId and /reports/internal/retention-sync/:orgId), plus the quota usage counters (POST /quotas/:orgId/{increment,decrement}), billing's quota legs (PUT /quotas/entitlement-sync/:orgId, GET /quotas/:orgId/own-usage) and the audit ingest (POST /audit/events). The gateway does not route an internal path segment at all — /api/<service>/internal/* answers 404 from outside."
        },
        {
          "type": "text",
          "content": "They require a token signed by one of a named set of internal services, so there is no credential a client can hold that reaches them — a request with any user token or access key gets 403 INSUFFICIENT_PERMISSIONS. (POST /plugins/toolchain/initial-default is refused the same way, but is reachable through the gateway for the deploy scripts' own deploy-bootstrap service token.) They are listed below only so the surface is complete. See Authentication → internal routes."
        }
      ],
      "anchor": "authentication",
      "subAnchors": [
        "internal-routes-are-not-part-of-this-api"
      ]
    },
    {
      "id": "endpoints",
      "title": "Endpoints",
      "blocks": [
        {
          "type": "note",
          "content": "Every endpoint below is permission-gated. Reads need the resource's :read permission and writes its :write/:manage (operator endpoints need a system-org-only permission such as orgs:read/orgs:manage, held in the system org; a few — the super-admin grants, direct MFA reset and break-glass impersonation — need the super-admin flag) — a Role that drops a :read is refused at the API, not just in the UI. Each service publishes its resolved route table (method, path, permissions, step-up, feature flag, audit action) and a test fails on any route that lacks its gate; see Permissions → route coverage."
        },
        {
          "type": "text",
          "content": "The one exception is the public key set, which carries no tenant data and must answer before any credential exists:"
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/.well-known/jwks.json",
              "The ES256 public keys user tokens are verified against. Unauthenticated, cacheable (10 min), served both at the root and under /api. Rotation adds a second kid for one overlap window."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Pipeline Service"
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/pipelines",
              "List pipelines (filterable, paginated)"
            ],
            [
              "GET",
              "/pipelines/find",
              "Find one pipeline by query"
            ],
            [
              "GET",
              "/pipelines/identity",
              "pipelines:read: { organization }, the organization identity the caller's pipelines are created under — the org's slug, a team's <root-slug>-<team-slug> (naming). The create forms show it read-only. 503 when platform cannot answer"
            ],
            [
              "GET",
              "/pipelines/:id",
              "Get by ID. Also answers registration: { registered, lastDeployed, stackName, region, hasEvents, identityMismatch } — registered: false with hasEvents: false is a pipeline never deployed; with hasEvents: true it reported before and has no registration now. Omitted when the registry read fails"
            ],
            [
              "POST",
              "/pipelines",
              "Create pipeline. organization (top-level and in props) may be omitted: it is always the caller's org identity (GET /pipelines/identity), and a different one is refused with 400 PIPELINE_ORGANIZATION_MISMATCH. The project (its resolved value) must start with a letter or digit, hold only letters, digits, -, _ and ., and be short enough for the derived CodePipeline name (<organization>-<project>-pipeline, at most 100 characters; the stack name is truncated to 128): 400 PIPELINE_NAME_INVALID with details.field and details.maxLength; an explicit pipelineName must be a CodePipeline name. A project whose slot (non-alphanumerics → _, lowercased) holds a pipeline with a different project (spring-boot vs spring_boot) is 409 PIPELINE_PROJECT_COLLISION; a slot that already holds a pipeline is 409 PIPELINE_ALREADY_EXISTS (details.pipelineId) unless ?upsert=true; visibility defaults to org on a new pipeline, while an ?upsert=true that omits it (like isActive and remediationUpgrades) keeps the stored value; props.synth.source must be deployable — a codestar source needs a valid AWS CodeConnections connectionArn — else 400 PIPELINE_SOURCE_INVALID (details.field; also on update and bulk); ?upsert=true that would change a registered (or connector-deploying) pipeline's names is 409 PIPELINE_IDENTITY_FROZEN. A plugin reference with publisher that isn't installed, is blocked by the org's consumption policy or can't resolve → 400 TEMPLATE_CONTRACT_VIOLATION with the per-step reasons (details.steps); the plugin contract is checked for listed versions too. A step on a security plugin that sets failureBehavior warn or ignore → 400 FAILURE_BEHAVIOR_NOT_ALLOWED, and one whose env sets a scan threshold weaker than the plugin's floor (policyEnv) → 400 SCAN_THRESHOLD_BELOW_FLOOR, both with details.steps (see Failure behavior of security steps; also on update, bulk create and bulk update)"
            ],
            [
              "PUT",
              "/pipelines/:id",
              "Update pipeline (same plugin-reference checks as create). The organization is fixed (400 PIPELINE_ORGANIZATION_MISMATCH; omitted in props, the stored one is kept) and so is the project (400 PIPELINE_PROJECT_IMMUTABLE, case aside). Once the pipeline has a registry row, or while a connector deploy of it is in flight, any change to its CodePipeline or stack name — a rename, a {{ … }} project resolving differently — is 409 PIPELINE_IDENTITY_FROZEN (details.current, details.next, details.lock): a new stack would be deployed and the old one orphaned. A security step's run policy is checked as on create: 400 FAILURE_BEHAVIOR_NOT_ALLOWED or SCAN_THRESHOLD_BELOW_FLOOR"
            ],
            [
              "DELETE",
              "/pipelines/:id",
              "Delete pipeline"
            ],
            [
              "POST",
              "/pipelines/validate",
              "Run every create-time check and write nothing (the CLI's create --dry-run, the console's automatic Check). 200 { valid, problems, warnings, normalized, slot, preview, diff?, deploys, deploysTag?, quota? } (a body that fails the schema or a name check answers just { valid: false, problems, warnings }); each problem/warning has a stage (schema, name, source, operations, template, contract, plugin, compliance, quota). Operations metadata the deploy would fail on (a bad schedule, KMS or SNS ARN, retention or variables) is an operations problem (details.code: PIPELINE_OPERATIONS_INVALID, details.key); an unknown notification event name, or an alarm or event setting with no topic, is an operations warning. A source that cannot deploy is a source problem (details.code: PIPELINE_SOURCE_INVALID, details.field) reported next to the contract and compliance problems; a token-less github source is a source warning (it reads the deploy account's github-token secret). A taken slot is slot.taken plus a name warning (details.code: PIPELINE_ALREADY_EXISTS, details.pipelineId, details.deleted). Every plugin reference create refuses (not installed, blocked by the consumption policy, an unmet contract, a BuildImage or self-pinned managed step, a warn/ignore failure behavior or a below-floor scan threshold on a security step) is a contract problem with create's per-step reasons (details.steps; details.code is FAILURE_BEHAVIOR_NOT_ALLOWED or SCAN_THRESHOLD_BELOW_FLOOR for the last two); a reference that resolves to nothing at all — which create allows, since a draft may name a plugin it is about to create — is a plugin problem (details.code: PLUGIN_RESOLUTION_FAILED, details.step, details.plugin, details.version), because the deploy would fail on it, so valid is false. Update mode, ?id=<pipelineId>: the body is an update (what PUT /pipelines/:id takes) and the answer is { valid, problems, warnings } with that update's own checks — the write checks with the pipeline's id (template, contract, plugin), what the update would refuse the caller (access: a public pipeline without pipelines:publish, details.code: INSUFFICIENT_PERMISSIONS with details.permission: pipelines:publish; an Apply election for plugin security fixes the organization does not allow, PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED) and its identity (name: PIPELINE_PROJECT_IMMUTABLE, PIPELINE_NAME_INVALID, PIPELINE_IDENTITY_FROZEN once registered); no slot, quota or compliance leg; 404 for a pipeline the caller's org does not hold. The Ask assistant attaches it to a pipeline edit draft as validation"
            ],
            [
              "POST",
              "/pipelines/bulk/create",
              "Create up to the bulk cap in one request ({ pipelines: [...] }; ?upsert=true as single create). The status reflects the outcome: 201 every item saved, 207 some failed, 422 none saved. The per-item body { created, updated, failed, items, errors } is in data on 201/207 and in the error envelope's details on 422; an item refused for its plugin steps has code (TEMPLATE_CONTRACT_VIOLATION, FAILURE_BEHAVIOR_NOT_ALLOWED or SCAN_THRESHOLD_BELOW_FLOOR) and details.steps in its errors entry. PUT /pipelines/bulk/update checks its one shared payload and refuses the whole request with the same codes"
            ],
            [
              "GET",
              "/pipelines/providers",
              "List AI providers: { providers, default, window }. providers lists the Platform model; default is the Platform model while it can serve, otherwise null (name a provider and a key); window is { state, message, resumesAt, closesAt }"
            ],
            [
              "POST",
              "/pipelines/generate",
              "AI-generate pipeline from prompt (consumes aiCalls quota). Every generate route's JSON response and done event also carry draftId, the single-use id the draft's outcome is reported under (POST /ask-agent/draft-outcome); it is omitted when one could not be issued, and the draft is served either way"
            ],
            [
              "POST",
              "/pipelines/generate/stream",
              "Stream AI generation as SSE (consumes aiCalls quota). Every generate route also names the plugins its draft uses that the org does not have: missingPlugins on a JSON answer, a missing-plugins event before [DONE] on a stream. Every AI stream sends a : keepalive comment every SSE_KEEPALIVE_MS"
            ],
            [
              "POST",
              "/pipelines/generate/from-url",
              "Analyze Git URL + generate pipeline as one JSON response — no plugin auto-creation; used by the Ask agent's propose_pipeline_from_repo (consumes aiCalls quota). Same body and source rules as the stream below"
            ],
            [
              "POST",
              "/pipelines/analyze/from-url",
              "Repository analysis ONLY ({ gitUrl, repoToken?, repoRead?, runnerId?, region?, connectionArn?, branch?, subdirectory? } → { analysis }, read modes as for the stream): no model call, no aiCalls slot, persists nothing (pipelines:write + ai_generation). Used by the Ask agent's propose_plugin_from_repo"
            ],
            [
              "POST",
              "/pipelines/generate/from-url/stream",
              "Analyze Git URL + stream pipeline (consumes aiCalls quota); ends with a missing-plugins PROPOSAL — nothing is created by the stream. Body { gitUrl, provider, model, apiKey?, repoToken?, branch?, subdirectory?, repoRead?, runnerId?, region?, runOnPush?, connectionArn? }: the branch is branch, else the URL's /tree/<branch> (GitLab /-/tree/, Bitbucket /src/), else the default branch; the directory is subdirectory ('' = root), else the URL's. The analysis reads that directory's listing (and the root's, for a subdirectory) and a bounded set of build files (package.json scripts, buildspec.yml/.yaml, Dockerfile, .gitlab-ci.yml, bitbucket-pipelines.yml, up to 3 .github/workflows/*.yml; at most 8 files, each response capped at 128 KiB and summarized to 6,000 characters), fenced in the prompt as untrusted data and never logged. The analyzed event adds branch, subdirectory, inspected (false for a self-hosted host or repoRead: 'skip', answered from the URL alone), visibility (public / private / unknown, from the host's own flag) and filesRead (paths only). repoRead says how a repository that can't be read anonymously is read: stored_token — the org's stored GitHub token, read inside the target AWS account by an account connector (inspect_repository; github.com only; runnerId / region pick it, else the usable connector and its first region) — connection — through the CodeConnections connection connectionArn (required), any provider: an account connector (runnerId picks it, the connection's own region is where it's read) clones it in a short CodeBuild job, streamed as inspecting events (data.state: starting → queued → running → succeeded), and that connection is also the generated source's; or skip (from the URL alone); never together with repoToken. The final props' synth.source is always set by the service to { type: 'codestar', options: { repo, branch, trigger: runOnPush === false ? 'NONE' : 'AUTO', connectionArn? } }. A URL carrying credentials (https://user:token@…) is refused (400) — only SSH's git@ user is accepted. A private or missing repository is the error event with code REPOSITORY_NOT_ACCESSIBLE, and a used-up provider request limit (a 429, or GitHub's 403 with no requests remaining) is REPOSITORY_RATE_LIMITED (429 on the JSON routes; details.resetAt when the host says), never mistaken for a private repository — for both, on github.com read without repoRead, details.storedToken says whether the stored token could read it: { available: true } or { available: false, reason }; a renamed or moved repository is REPOSITORY_MOVED (400); a read through a connection that doesn't happen is REPOSITORY_CONNECTION_READ_FAILED (409 before the stream starts, else the error event) with details.reason (and refusal); a stored-token read that can't run is REPOSITORY_STORED_TOKEN_UNAVAILABLE (409 before the stream starts, else the error event) with details.reason"
            ],
            [
              "POST",
              "/pipelines/generate/missing-plugins",
              "Create the placeholder plugins the user confirmed from a missing-plugins proposal ({ plugins: string[] }; plugins:write; each name re-checked server-side; no AI call; per-org cap PIPELINE_PLACEHOLDER_CONFIRMS_PER_MIN). A placeholder is a lint-clean plugin-base image tagged with the placeholder keyword; a runner deploy of a pipeline using one succeeds with a warnings entry naming it"
            ],
            [
              "GET",
              "/pipelines/registry",
              "List deployed-stack registrations (pipelineId, pipelineName, stackName, region, lastDeployed, identityMismatch, and `runner: { id, label } \\",
              "null — null for another org's list) for the caller's org — no ARNs, no account id. ?limit= (default 10, max 1000) + ?offset= page it; the answer is { registry: [...], pagination: { total, limit, offset, hasMore } }, ordered lastDeployed desc then id, so page until hasMore is false. ?orgId= names the org: your own always works, another org only for a system admin (403 INSUFFICIENT_PERMISSIONS otherwise). This is what pipeline-manager audit stacks` reads"
            ],
            [
              "GET",
              "/pipelines/:pipelineId/register-runners",
              "pipelines:read: what the Register deployment dialog offers — { pipelineId, available, unavailableReason, runners: [{ id, label, isOwn, ownerOrgName, regions, health }], registered, hasEvents, linkedRunnerId }. Every connector the org can use, deploys enabled or not (registering only links); runners is empty when not available; linkedRunnerId is set only while the link is linked (a connector whose probe missed is not reported). Labels only — no account id or connector URL"
            ],
            [
              "POST",
              "/pipelines/registry",
              "Upsert registry entry (deploy hook; tenant-guarded). Body { pipelineId, region?, steps?, runnerId?, pipelineName?, stackName? }: the project and organization are the pipeline record's, and the EXPECTED names are derived from it (deployedPipelineNames); pipelineName / stackName are the names ACTUALLY deployed (the CLI's synth), defaulting to the expected ones (the dashboard's dialog sends none). The actual names are recorded; when they differ the row's identityMismatch: { expected, actual } says so, and the answer carries it too — account connectors address the expected names and can't operate such a deployment. Optional runnerId (the dashboard's Register deployment dialog) names the account connector to link it through: the link probe asks only that connector, which still links only when it finds the pipeline's tag, and a miss never replaces a working link to another connector; a connector the org can't use is a 400. The answer is { registry, identityMismatch, runnerLink }: runnerLink is checking while the probe runs (poll GET /pipelines/:pipelineId/runner-link), linked when it already was, null when no probe ran; the outcome is audited pipeline.runner.link.refresh with details.trigger: 'registration'. A deployed pipeline with no entry also registers itself on its first pipeline event, through the internal POST /pipelines/internal/registry/first-event (reporting only) — see DORA metrics → Registration"
            ],
            [
              "GET",
              "/pipelines/runners",
              "org_settings:write: the org's account connectors — { available, unavailableReason, platformEgressIps, own, inherited, signingKey, defaultRunnerId, defaultExplicit, latestRunnerVersion }. latestRunnerVersion is the version the org's own connectors upgrade to: the pipelineManager of its effective managed toolchain release, when a stable x.y.z, else null. Each connector carries latestVersion (its OWNING org's target), updateAvailable (latestVersion newer than version), upgradeAvailableAt (ISO: that release's publish time + 24 h, may be past; null with no update or an unknown time), upgrade (its latest RunnerUpgradeDto, any state; own connectors only, null on an inherited one) and upgradeInstructions ({ command, selfUpgradeAvailable } — the guided setup-account command and whether the connector reports upgrade:1; own connectors with an update available only, else null)"
            ],
            [
              "POST",
              "/pipelines/runners/:id/upgrade",
              "Self-upgrade one of the org's own connectors to the org's target (org_settings:write, MFA session (aal2), step-up; body {} — the server picks the version). 202 { requestId, status, fromVersion, targetVersion, stage, errorCode, requestedAt, finishedAt, reused } after one synchronous delivery (status requested → running once the connector answered, or failed when it refused; reused: true returns the upgrade already in flight). Refused, before anything is stored or signed, in this order: 404 NOT_FOUND (not your connector); 409 RUNNER_REVOKED, RUNNER_PENDING (no URL yet), RUNNER_ACCOUNT_CHANGED, RUNNER_UNREACHABLE, RUNNER_UPGRADE_UNSUPPORTED (no upgrade:1: set up without --self-upgrade), RUNNER_UPGRADE_TARGET_UNKNOWN, RUNNER_UP_TO_DATE (details.targetVersion), RUNNER_UPGRADE_TOO_NEW (details.targetVersion, details.upgradeAvailableAt), RUNNER_BUSY (a deploy, undeploy or connection inspection in flight); 429 RUNNER_UPGRADE_RATE_LIMITED (3 per org per hour, failing closed; a reused or refused request spends no slot). Also RUNNERS_UNAVAILABLE and the signing-key codes, as every connector write. Audited pipeline.runner.upgrade.request (refusals with outcome failure)"
            ],
            [
              "POST",
              "/pipelines/runners/upgrades",
              "Upgrade all: self-upgrade several of the org's own connectors behind ONE step-up (org_settings:write, MFA session (aal2), step-up). A step-up token is single-use (its jti is consumed by the first request), so one confirmation for several connectors needs this one route. Body { runnerIds }: 1-20 connector ids, none repeated; the body is strict, so an unknown field is 400 VALIDATION_ERROR, as is an empty, too long or repeating list. 200 { results }, one per requested id in request order: { runnerId, ok: true, upgrade: { requestId, status, fromVersion, targetVersion, stage, errorCode, requestedAt, finishedAt, reused } }, or { runnerId, ok: false, code, message, details? } where code is what POST /pipelines/runners/:id/upgrade would answer for that connector (NOT_FOUND, RUNNER_UP_TO_DATE, RUNNER_UPGRADE_RATE_LIMITED, …). The connectors are requested one at a time in that order, so the org's 3-per-hour limit is spent in the listed order. A missing or unreadable org signing key refuses the whole request with its code (RUNNER_KEY_MISSING / RUNNER_KEY_UNREADABLE), as the single route does; RUNNERS_UNAVAILABLE as every connector write. Audited pipeline.runner.upgrade.request once per connector (a refusal with outcome failure and details.reason), each with details.bulk: true and the batch's shared details.batchId"
            ],
            [
              "GET",
              "/pipelines/runners/:id/upgrade",
              "org_settings:write (no step-up): the connector's latest upgrade as { requestId, status, fromVersion, targetVersion, stage, errorCode, requestedAt, finishedAt }, or null when it was never upgraded. Own connectors only (404 NOT_FOUND otherwise). status is requested, running, succeeded or failed; stage the job's last reported stage (starting, resolving, verifying, rendering, validating, updating_stack, updating_code, done); errorCode a result code on a failed one. The dashboard polls it every 5 s while requested or running"
            ],
            [
              "GET",
              "/pipelines/admin/runners",
              "System org + orgs:read (MFA session): the Runner fleet page — every non-revoked connector of every org. Query: `outdated=true\\",
              "false, upgrade=running\\",
              "failed (an upgrade requested or running / the latest upgrade failed), health=healthy\\",
              "unreachable, limit (1-200, default 50), offset (default 0); filters AND together; a bad value is 400 VALIDATION_ERROR. 200 { runners, total, limit, offset, summary }: each row { id, orgId, orgName, label, version, latestVersion, outdated, capabilities, health, status, lastDeliveryAt, awsHomeRegion, upgrade: { status, targetVersion, errorCode, finishedAt } \\",
              "null }, latestVersion / outdated measured against each owning org's OWN target; total counts the filtered rows; summary { total, outdated, upgrading, failedUpgrades, unreachable }` covers the whole fleet whatever the filter. Never a Function URL or an AWS account id"
            ],
            [
              "GET",
              "/pipelines/:id/security-reports",
              "The latest scanner report per (tool, stage), their summed counts and latestAt; each report carries its own createdAt, so a slot the pipeline stopped refreshing is visible"
            ],
            [
              "DELETE",
              "/pipelines/:id/security-reports?tool=<tool>[&stage=<stage>]",
              "Remove ONE report slot — a scanner the pipeline dropped or a stage it renamed, whose last counts would otherwise feed the scorecard forever (pipelines:write; audited pipeline.security_report.delete; 404 when the slot is empty; an omitted stage names the stage-less slot)"
            ],
            [
              "GET",
              "`/pipelines/step-exemptions[?status=pending\\",
              "active\\",
              "all]`",
              "The org's scan-step exemptions across its pipelines, newest first, at most 200 (the approver queue): pending (awaiting a decision, unexpired), active (approved, unexpired) or all (default); each as below plus pipelineName and project. Another status is 400 VALIDATION_ERROR (pipelines:read)"
            ],
            [
              "GET",
              "/pipelines/:id/step-exemptions[?active=true]",
              "The pipeline's scan-step exemptions (the break-glass for a failing security step), newest first, each with its status (pending, approved, rejected, revoked, expired) and active. Each carries the plugin it was granted for (pluginName, pluginVersion, pluginDigest). ?active=true answers only the approved, unexpired ones as synth applies them (stepKey, plugin, pluginName, pluginVersion, pluginDigest, expiresAt, requestedBy, approvedBy, approval); a sole_member approval is re-checked against the account first and revoked once the account has a second seat, an invitation or a team (pipelines:read)"
            ],
            [
              "POST",
              "/pipelines/:id/step-exemptions",
              "Ask to exempt ONE security step: { stepKey, reason, days } (stepKey is <stageName>/<alias ?? name>, reason 10–2000 characters, days 1–14). 400 STEP_EXEMPTION_NOT_ALLOWED for a step not in the pipeline or not a security step; 409 STEP_EXEMPTION_EXISTS when the step already has a pending or approved one; 403 STEP_EXEMPTION_HUMAN_REQUIRED for a service account or an access key (a person must ask). Records the plugin, version and image digest the step resolves to (pipelines:write)"
            ],
            [
              "PUT",
              "/pipelines/:id/step-exemptions/:exemptionId/review",
              "Approve or reject a pending request: `{ decision: 'approved' \\",
              "'rejected', rejectionReason? }. Two-person rule: the requester can't approve their own (403 STEP_EXEMPTION_SELF_APPROVE) unless they are an admin and the sole member of a single-seat account with no teams and no pending invitation (approval: 'sole_member'). An approval re-checks the request: 409 STEP_EXEMPTION_STALE when the step is gone, no longer a security step, or runs another plugin, version or image (a rejection needs no re-check). 409 STEP_EXEMPTION_NOT_PENDING once decided, revoked or lapsed. A requester withdraws their own request with DELETE, below (compliance:write`, aal2, step-up)"
            ],
            [
              "DELETE",
              "/pipelines/:id/step-exemptions/:exemptionId",
              "Revoke a pending or approved exemption (how a requester withdraws theirs); the step blocks again from the next synth / run. An execution already running keeps it until its expiry at the latest: the exempted step's build enforces the expiry itself (pipelines:write)"
            ],
            [
              "GET",
              "/pipelines/scorecard",
              "reports:read + advanced_reporting. Org maturity roll-up over a PAGE of the org's own pipelines (system samples and a parent's shared pipelines are not graded), most recently updated first. ?offset= (default 0), ?limit= (1..ORG_SCORECARD_MAX_PIPELINES, default that cap), ?project=, ?pipelineName=, and the scoring window ?from=/?to=/?tz= (default the trailing 30 days). rollup.pagination = { offset, limit, total, hasMore, nextOffset }; the aggregate stats cover the page. A computed page is reused per viewer for ORG_SCORECARD_CACHE_SECONDS (default 300 s) (computedAt says when)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin Service"
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/plugins",
              "List plugins (filterable, paginated). name is a substring match; nameMatch=exact matches the whole name"
            ],
            [
              "GET",
              "/plugins/find",
              "Find one plugin by query, including publisher (verifies the image signature first — 409 IMAGE_VERIFICATION_FAILED if it doesn't verify). Same resolution and { plugin, warnings } answer as /plugins/lookup, but with the full plugin record"
            ],
            [
              "GET",
              "/plugins/:id",
              "Get by ID"
            ],
            [
              "GET",
              "/plugins/:id/sbom",
              "Download the plugin image's SPDX JSON SBOM, read from its signed attestation (404 no image, 409 IMAGE_VERIFICATION_FAILED)"
            ],
            [
              "POST",
              "/plugins",
              "Upload plugin (ZIP multipart). Optional metadata part: a JSON object of catalog edits (see Catalog metadata); absent ⇒ every detected value is accepted. Execution-contract keys in it → 400. Optional publishRequest=true (needs plugins:publish and visibility=public): once the build completes, submit a new-listing / new-version publish request for the version as the uploader (Plugin Publishing). Optional setupLoad=true (the setup catalog loader): for a system-org build, an image the scan gates refuse is kept for promotion instead of removed; ignored for any other org (Scan gates). A version whose category would move the plugin into or out of security (any other version of that name, a re-upload of the same version included) → 409 PLUGIN_CATEGORY_LOCKED; a spec with failureBehavior warn/ignore on a security plugin → 400 FAILURE_BEHAVIOR_NOT_ALLOWED. The 201/202 response carries warnings (strings) when the plugin looks like a scanner (name or keywords) but its category isn't security"
            ],
            [
              "POST",
              "/plugins/inspect",
              "Dry-run parse of a plugin ZIP: every catalog field with its detected value, source (spec / readme / dockerfile / derived) and validation error. Builds and stores nothing; same zip limits as upload; rate limited; plugins:write"
            ],
            [
              "POST",
              "/plugins/lookup",
              "Find plugin by validated filter body (POST for URL-length safety). The endpoint synth resolves plugins through. Without publisher: own org → parent org's shared plugin → the Official listing pipeline-builder/<name> through the org's install (explicit, else implicit). With publisher: only that publisher's listing, only through an install (403 PLUGIN_NOT_INSTALLED / PLUGIN_BLOCKED_BY_POLICY, 409 PLUGIN_UNAVAILABLE otherwise). A listing's version range is the install's, narrowed by filter.version; yanked listing versions never resolve. Verifies the image signature (and, for a listing, the signed tier and publisher) and returns imageDigest, which synth pins CodeBuild to; 409 IMAGE_VERIFICATION_FAILED otherwise. Answer: { plugin, warnings } — plugin is the resolved record a pipeline build needs, without the fields no build reads (readmeMd, readmeHtml, changelog, scanSummary, dockerfile, icon, uploadedIcon; /plugins/find returns them), and carries publisher, publisherTier, listingId, imageRepository, source (org \\",
              "listing) and install (explicit \\",
              "implicit \\",
              "null); warnings may list PLUGIN_SHADOWS_LISTING, PLUGIN_SECRETS_WITHHELD, LISTING_UNMAINTAINED, PLUGIN_DEPRECATED, PLUGIN_YANKED, PLUGIN_ADVISORY and the vulnerability grades (VULN_KEV, VULN_FLAGGED, VULN_CRITICAL_FIXABLE, VULN_HIGH_FIXABLE, UNSCANNED, SCAN_STALE, COMPLIANCE_VULN_RULE, VULN_ACCEPTED), which synth prints; each warning carries a severity (info \\",
              "warning \\",
              "error \\",
              "critical) and the answer its loudest severity. Vulnerability state never refuses a lookup. An optional context: { pipelineId, stepKeys } (the step labels: synth or <stage>/<alias ?? name>) records the answer per step for the pipeline's security view, applies the pipeline's active risk acceptances (accepted findings drop to info VULN_ACCEPTED), and notifies its owners (N32) at error or louder"
            ],
            [
              "PUT",
              "/plugins/:id",
              "Update a version's descriptive catalog fields (summary, description, displayName, category, keywords, license, links, icon, changelog, readme) and operational flags (visibility, isActive, isDefault, lifecycle, criticality, labels, links, owner). Execution-contract keys (commands, env, secrets, computeType, …) → 400; they change only with a new version. Catalog edits on a frozen or listed version → 409 PLUGIN_VERSION_FROZEN. A category that moves the plugin into or out of security → 409 PLUGIN_CATEGORY_LOCKED (details.from, details.to): a plugin's security status is fixed per name. Deactivating (isActive: false) an in-use version answers 200 with warnings: [{ code: 'PLUGIN_VERSION_IN_USE', severity: 'warning', pipelineCount, orgCount, pipelines }] (never a refusal) and the affected orgs are notified (N14)"
            ],
            [
              "POST",
              "/plugins/:id/deprecate",
              "{ deprecated?: boolean, message?: string } — deprecate (or un-deprecate) a version: it keeps resolving with a warning and AI selection stops offering it"
            ],
            [
              "POST",
              "/plugins/:id/yank",
              "{ reason } — stop a version resolving for ranges, latest and the default (an exact pin still resolves, with a warning); yanking the default promotes the next. A listed version → 409 (yank it through the ecosystem). An in-use version answers 200 with warnings: [{ code: 'PLUGIN_VERSION_IN_USE', severity: 'warning', pipelineCount, orgCount, pipelines }] (never a refusal) and the affected orgs are notified (N14)."
            ],
            [
              "POST",
              "/plugins/:id/unyank",
              "{ reason?: string } — reverse a yank: the version resolves for ranges and latest again (its lifecycle returns to deprecated if it is deprecated, else production). It does NOT become the default again. A listed version → 409 PLUGIN_VERSION_FROZEN (unyank it through the ecosystem); a version that isn't yanked → 409"
            ],
            [
              "PUT",
              "/plugins/bulk/update",
              "Bulk-update plugins (strict whitelist of mutable fields). A row that can't take the edit is skipped, not failed: skipped: [{ id, reason, statusCode, code }] with reason frozen (a catalog edit on a frozen version), listed (a catalog edit on a listed version), managed_toolchain (a managed toolchain row) or category_locked (the category would move the plugin into or out of security)"
            ],
            [
              "GET",
              "/plugins/toolchain/org-default",
              "pipelines:read. The caller org's toolchain panel: `{ effective: { releaseVersion, resolvedVia }, orgDefault: { releaseVersion, setBy, setAt, reason } \\",
              "null, inheritedFrom, canary: { member, releaseVersion, effective }, platformDefault, counts: { pipelines, pinned, behind }, pinnedReleases }. pinnedReleases is [{ releaseVersion, pipelines }]: each release the org's pipelines pin, newest first, at most 100 (a pin that is not a MAJOR.MINOR.PATCH version is counted in counts.pinned` but never listed)"
            ],
            [
              "GET",
              "/plugins/toolchain/eligible",
              "pipelines:read. { platformDefault, releases, retiredInUse }. releases: what the caller may pin or set, newest first. retiredInUse: the yanked or deprecated releases the org still runs (its own or inherited default, the platform default, or one of its newest 100 pins), never choosable. Each row is { releaseVersion, status, relation, toolchain: { pipelineManager, awsCdk, cdkAssets, node }, releaseNotes, scan: { scannedAt, criticalFixable, highFixable, kev } }; status is default \\",
              "canary \\",
              "available in releases, deprecated \\",
              "yanked in retiredInUse; relation is newer \\",
              "current \\",
              "older against the platform default"
            ],
            [
              "POST",
              "/plugins/toolchain/releases/:v/deprecate",
              "System org Toolchain console. Deprecate ({}) or un-deprecate ({ deprecated: false }) both halves of a release. Deprecating the current platform default → 409 TOOLCHAIN_DEFAULT_NOT_DEPRECATABLE; promote another release first"
            ],
            [
              "POST",
              "/plugins/bulk/delete",
              "Bulk soft-delete; versions that are frozen, listed or in use are skipped (skipped: [{ id, reason }]), each deleted slot is refunded and deleted defaults are replaced"
            ],
            [
              "DELETE",
              "/plugins/:id",
              "Delete a version. Referenced by any pipeline → 409 PLUGIN_VERSION_IN_USE (reason: 'in_use', no override: the answer names the pipelines, the version's severity and suggestedVersion); published to a listing → 409 PLUGIN_VERSION_IN_USE (reason: 'listed') unless ?force=true with a step-up token; referenced by a pending publish request → 409 PLUGIN_VERSION_FROZEN. Deleting the default promotes the next default; the plugins quota slot is refunded while its period is current; the orgs using the version are notified (N14)"
            ],
            [
              "GET",
              "/plugins/providers",
              "List AI providers: { providers, default, window }. providers lists the Platform model; default is the Platform model while it can serve, otherwise null (name a provider and a key); window is { state, message, resumesAt, closesAt }"
            ],
            [
              "POST",
              "/plugins/generate",
              "AI-generate plugin from prompt (consumes aiCalls quota). Also returns similarPlugins (see below). Every generate route's JSON response and done event also carry draftId, the single-use id the draft's outcome is reported under (POST /ask-agent/draft-outcome)"
            ],
            [
              "POST",
              "/plugins/generate/stream",
              "Stream AI plugin generation as SSE (consumes aiCalls quota)"
            ],
            [
              "POST",
              "/plugins/deploy-generated",
              "Build and deploy AI-generated plugin (plugins:write; per-org burst cap PLUGIN_UPLOAD_RATE_LIMIT_PER_MIN). The Dockerfile and commands are linted first: a broken plugin rule is 422 PLUGIN_LINT_FAILED with details.violations, before anything is reserved"
            ],
            [
              "GET",
              "/plugins/plugin-usage[?name=&publisher=]",
              "Counts pipelines (in caller's org) referencing each plugin (counts: keyed by name for unqualified references and publisher/name for qualified ones) and, per resolved version and image, how many declare and run it (versions). With name (and optional publisher: the resolved identity, none = the org's own plugin) it adds pipelines: [{ id, name, version, stepKeys }] — one entry per live pipeline and the version its config resolves to today, at most 50 — and truncated; another author's private pipeline is left out, as every pipeline read leaves it out. With name, versions covers that plugin only, and the name form also needs pipelines:read (a 403 names it). A repeated, empty or over-long value, or publisher without name, is 400"
            ],
            [
              "GET",
              "/plugins/pipelines/:pipelineId/security",
              "One pipeline's plugin security: per step, the plugin version it runs, its scan state and grade, and open exposures with their triage; and the build image's release, scan and exposures (pipelines:read). 404 for a pipeline of another org, and for another author's private pipeline, as every pipeline read does (a superadmin sees it)"
            ],
            [
              "GET",
              "/plugins/pipelines/:pipelineId/exposures",
              "The pipeline's open plugin-image exposures (pipelines:read); 404 as for /security"
            ],
            [
              "POST",
              "/plugins/pipelines/:pipelineId/exposures/:exposureId/triage",
              "`{ action: 'accept' \\",
              "'false_positive' \\",
              "'reopen', reason?, acceptedUntil? } — accept (a reason and an ISO acceptedUntil required), mark false positive or reopen one exposure (pipelines:write; audited pipeline.vuln.accepted, pipeline.vuln.false_positive, pipeline.vuln.reopened); 404 as for /security`"
            ],
            [
              "GET",
              "/plugins/queue/status",
              "Build queue counts (system org; plugin_queue:manage, aal2)"
            ],
            [
              "GET",
              "/plugins/queue/failed",
              "Failed build jobs (every org's for a system-org plugin_queue:manage holder on an MFA session (aal2); otherwise the caller's own org's, needing plugins:write)"
            ],
            [
              "GET",
              "/plugins/queue/active",
              "The builds still queued (waiting, prioritized, delayed) or running, newest first, paged like /failed and scoped like it: { jobs: [{ id, tier, state, pluginName, version, requestId, buildClass, buildSize, enqueuedAt, startedAt, cancelRequested, orgId? }], pagination } (orgId only for a queue operator)"
            ],
            [
              "POST",
              "/plugins/queue/:jobId/cancel[?tier=]",
              "Cancel one build (scoped like /failed; another org's job reads as 404; ?tier= and 409 AMBIGUOUS_JOB_ID as for retry). Queued: removed, its plugins slot refunded and staged context deleted — 200 { jobId, tier, outcome: 'removed' }. Running: its worker stops it within seconds and it fails as PLUGIN_BUILD_CANCELLED (slot refunded, never retried) — 202 { outcome: 'cancelling' }. Finished: 409 PLUGIN_BUILD_NOT_CANCELLABLE. Audited plugin.build.cancel"
            ],
            [
              "GET",
              "/plugins/queue/dlq",
              "Dead letter queue jobs (scoped like /plugins/queue/failed)"
            ],
            [
              "POST",
              "/plugins/queue/dlq/:jobId/replay",
              "Replay a single DLQ job (scoped like /plugins/queue/failed; another org's job reads as 404)"
            ],
            [
              "DELETE",
              "/plugins/queue/dlq",
              "Purge all DLQ jobs (system org; plugin_queue:manage, aal2, step-up)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin Ecosystem: publishers and publish requests"
        },
        {
          "type": "text",
          "content": "Tenant routes: each only submits a request or narrows the caller's own reach; every decision belongs to the system org (Plugin Publishing)."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/plugins/publisher",
              "The org's publisher (or null), isRootOrg, terms: { currentVersion, accepted }, verifiedEligible, listingsQuota: { used, limit }, publishingEnabled (plugins:read)"
            ],
            [
              "POST",
              "/plugins/publisher",
              "Claim a handle: { handle, displayName, description?, homepageUrl?, termsVersion } → 201 { publisher }. Reserved → 409 PUBLISHER_HANDLE_RESERVED; taken, or the org already has a publisher → 409 DUPLICATE_ENTRY; termsVersion not the terms in force → 403 PUBLISHER_TERMS_REQUIRED; team org → 403 PUBLISHER_ROOT_ORG_REQUIRED (publishers:manage)"
            ],
            [
              "PATCH",
              "/plugins/publisher",
              "{ description?, homepageUrl? } — handle and display name change only through a profile_change request (publishers:manage)"
            ],
            [
              "POST",
              "/plugins/publisher/terms",
              "{ termsVersion } — accept the terms in force (publishers:manage)"
            ],
            [
              "GET",
              "/plugins/publisher/listings",
              "The publisher's listings with their versions and open-request counts (plugins:read)"
            ],
            [
              "GET",
              "/plugins/publisher/insights",
              "{ publisher: { handle, displayName, tier, healthScore, successRate30d }, listings: [{ listingId, name, state, paused, latestVersion, installCount, activeOrgs, successRate30d, healthScore, healthBreakdown, rating, ratingTrend, openReviewReports, openAdvisories, statsUpdatedAt }] } — activeOrgs is k-anonymous ({ count: null, label: '<5' } below 5 orgs); ratingTrend is the monthly average of published reviews over the last 12 months (plugins:read)"
            ],
            [
              "POST",
              "/plugins/publisher/listings/:listingId/pause",
              "{ version? } — pause the listing (no new installs) or one version, at once; unpausing is a request (plugins:publish)"
            ],
            [
              "POST",
              "/plugins/publisher/listings/:listingId/deprecate",
              "{ version, message } — deprecate one of the publisher's own listed versions at once, without review (it only narrows: lookup warns, AI selection skips it, installers are notified (N14)); a message is required; there is no tenant un-deprecate. Answers the listing (plugins:publish)"
            ],
            [
              "GET",
              "/plugins/publisher/advisories",
              "{ advisories } on the publisher's own listings: published and withdrawn ones for any member; a publishers:manage holder also sees the embargoed drafts (plugins:read)"
            ],
            [
              "GET",
              "/plugins/publisher/incoming-transfers",
              "Open transfers offered to the org's publisher, paged (?limit= default 50, max 200; ?cursor=) → { requests, nextCursor } (publishers:manage)"
            ],
            [
              "GET",
              "/plugins/publish-requests",
              "The publisher's requests, newest first; `?status=open\\",
              "decided\\",
              "pending\\",
              "pending_second_approval\\",
              "approved\\",
              "rejected\\",
              "withdrawn, paged (?limit= default 50, max 200; ?cursor=) → { requests, nextCursor }; advisory requests (embargoed drafts) are listed only to a publishers:manage holder (plugins:read`)"
            ],
            [
              "GET",
              "/plugins/publish-requests/draft?pluginId=",
              "The request form for a version: kind (new_listing / new_version), the submit gates, the effective catalog metadata with each field's source (and, for a new version, the live listing's value), and the changed-fields listingUpdateOffer (plugins:publish)"
            ],
            [
              "POST",
              "/plugins/publish-requests",
              "Submit { kind, … }: new_listing / new_version { pluginId, metadata?, securityFixAdvisoryId?, breaking? }, listing_update { listingId, metadata, sources? }, yank { listingId, version, reason, securityFixAdvisoryId? }, unpause { listingId, version? }, transfer { listingId, target: { targetPublisherHandle } }, claim `{ target: { handle } \\",
              "{ listingId } \\",
              "{ name } } (a community listing, by id or name), profile_change { target: { handle?, displayName? } }, advisory { listingId, advisory: { affectedRange, severity, summary, detailsMd?, cveIds?, fixedVersion? } } (a private security-advisory draft only the system org publishes; audited plugin.advisory.create), verify { application: { domain?, notes? } } (eligibility checked automatically: 403 VERIFIED_PLAN_REQUIRED, 409 VERIFIED_DOMAIN_REQUIRED / VERIFIED_OWNER_MFA_REQUIRED, 503 when it can't be checked; details.checks) → 201 { request, autoApproved } (request.executing while an automatic approval is still publishing or retrying). Version kinds pin the image digest and freeze the version. Failing gates → 409 PUBLISH_GATE_FAILED (details.gates); listings limit → 429 QUOTA_EXCEEDED (details.quotaType: listings); stale terms → 403 PUBLISHER_TERMS_REQUIRED; an open request of the same kind for the same target → 409 DUPLICATE_ENTRY (details.requestId); team org → 403 PUBLISHER_ROOT_ORG_REQUIRED; publishing off on the instance → 403 PLUGIN_PUBLISHING_DISABLED. unpause, transfer, claim and profile_change take an optional reason. new_listing / new_version / listing_update / yank / unpause need plugins:publish; the rest publishers:manage`"
            ],
            [
              "POST",
              "/plugins/publish-requests/:id/withdraw",
              "Withdraw an open request (releases the version freeze; discards an advisory draft). Needs the permission that submits the request's kind; a request the platform opened → 403"
            ],
            [
              "POST",
              "/plugins/publish-requests/:id/transfer-response",
              "{ accept } — the receiving publisher accepts (then the system org decides) or declines a transfer (publishers:manage + step-up)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin Ecosystem: installs and consumption policy"
        },
        {
          "type": "text",
          "content": "Org-local: each route acts only on the caller's org and decides only what its pipelines may use. Installing is free on every plan (Plugin Installing)."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/plugins/catalog",
              "The in-app catalog: every listing with the org's install state, resolved version, installable, needsApproval, blocked, the pipeline reference, shadowedBy and its rating / install count / health score; ?q=&category=&installed=, sorted by name and paged (?limit= ≤ 200, default 200; ?offset=) with total and hasMore (plugins:read)"
            ],
            [
              "GET",
              "/plugins/listings/:publisher/:name/install-state",
              "One listing's catalog entry plus its versions (breaking, yanked, paused, deprecated, vulnerability counts) and the caller's canInstall / canManage (plugins:read)"
            ],
            [
              "GET",
              "/plugins/installs",
              "{ installs, policy }: the org's installs (a team's include the root's, marked inherited); `?status=active\\",
              "pending_approval\\",
              "denied\\",
              "all; ?implicit=true adds the implicit Official installs (id: null) (plugins:read`)"
            ],
            [
              "POST",
              "/plugins/installs",
              "{ publisher, name, versionPolicy?, version? } → 201 { install } with status active, or pending_approval when the policy requires approval for the tier and the caller lacks plugin_installs:manage (the org's approvers are told, N11). versionPolicy: pinned \\",
              "patch \\",
              "minor (default) \\",
              "latest; version (an exact version) defaults to the newest usable stable one. Paused listing → 409 PLUGIN_UNAVAILABLE; disallowed tier or blocked listing → 403 PLUGIN_BLOCKED_BY_POLICY; already installed or requested → 409 DUPLICATE_ENTRY (plugins:install)"
            ],
            [
              "PATCH",
              "/plugins/installs/:id",
              "{ versionPolicy?, version? } — upgrade or change the policy of an active install. Crossing a major or breaking version, or widening to latest, on an approval-required tier needs plugin_installs:manage; without it → 403 INSUFFICIENT_PERMISSIONS with details.requestable: true (file a change request instead) (plugins:install)"
            ],
            [
              "GET",
              "/plugins/installs/change-requests",
              "{ changeRequests: [{ installId, listing, from, to, requestedBy, requestedAt, note }] } — the org's install changes waiting for an approver, oldest first (plugin_installs:manage)"
            ],
            [
              "POST",
              "/plugins/installs/:id/change-requests",
              "{ versionPolicy?, version?, note? } → 201 { changeRequest } — request a change the PATCH would refuse without an approver; stored as the install's one pending change and the org's approvers are told (N11). A change that needs no approval → 400 (PATCH it); one already pending → 409 DUPLICATE_ENTRY (plugins:install)"
            ],
            [
              "POST",
              "/plugins/installs/:id/change-requests/approve",
              "Apply the pending change (re-validated now); the requester is told (N12); audited plugin.install.change-approve and plugin.install.upgrade (plugin_installs:manage)"
            ],
            [
              "POST",
              "/plugins/installs/:id/change-requests/reject",
              "{ reason? } — drop the pending change; the requester is told (N12) (plugin_installs:manage)"
            ],
            [
              "DELETE",
              "/plugins/installs/:id",
              "Uninstall, or withdraw a pending request → { removed: true, implicitFallback }. An explicit Official install falls back to the implicit one (implicitFallback: true) unless the policy wants explicit Official installs or blocks it. An in-use version answers 200 with warnings: [{ code: 'PLUGIN_VERSION_IN_USE', severity: 'warning', pipelineCount, orgCount, pipelines }] (never a refusal) and the org's approvers are notified (N14). (plugins:install)"
            ],
            [
              "POST",
              "/plugins/installs/:id/approve",
              "Approve a pending request; the requester is told (N12) (plugin_installs:manage)"
            ],
            [
              "POST",
              "/plugins/installs/:id/deny",
              "{ reason? } — deny a pending request; the requester is told (N12) (plugin_installs:manage)"
            ],
            [
              "GET",
              "/plugins/install-policy",
              "The org's saved policy, the effective one (a team's merged with its root's), inheritsFromRoot, updatedBy, updatedAt and canEdit (plugins:read)"
            ],
            [
              "PUT",
              "/plugins/install-policy",
              "A partial update of `{ allowedTiers, requireApprovalTiers, secretsAllowedTiers, blockOnAdvisory (critical \\",
              "high \\",
              "never), officialInstalls (implicit \\",
              "explicit), warnFixableHigh (integer ≥ 0 or null), blockedListings (≤ 500; { publisher, name } or \"publisher/name\") } — a team's effective policy is the stricter of its own and its root's, field by field, so it can only narrow (plugin_installs:manage` + step-up)"
            ],
            [
              "GET",
              "/plugins/shadowing",
              "{ shadowing, parentOrg }: own-org plugins whose name shadows a listing the org resolves (another publisher's) for unqualified references, and, for a team, its plugins that shadow the parent org's public plugins of the same name (plugins:read)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Install errors: 403 PLUGIN_NOT_INSTALLED (details.reason: not_installed / pending_approval / denied / official_explicit / version_outside_install), 403 PLUGIN_BLOCKED_BY_POLICY (tier / blocked_listing / advisory), 409 PLUGIN_UNAVAILABLE (yanked / suspended / paused / no_version), 409 PLUGIN_NAME_LISTED (an auto-created placeholder can't take a listed name). See Error Handling."
        },
        {
          "type": "text",
          "content": "Plugin security notifications"
        },
        {
          "type": "text",
          "content": "Org-local settings for the plugin security notices: N30 (a build blocked by a scan gate — IMAGE_SCAN_UNAVAILABLE / PLUGIN_VULN_GATE; immediate), N31 (the nightly rescan found new Critical/High findings in a stored or installed version, or a known one newly on CISA KEV; follows notifyRescan and digestMode, deduplicated per version, CVE and KEV status; the org's pipeline writers hear it too when its pipelines run the version and notifyPipelineOwners is on), N32 (a pipeline runs a plugin version graded error or louder; immediate, to pipelines:write holders, deduplicated per pipeline and version for 24 hours) and N33 (a pipeline's risk acceptance lapsed); N32 and N33 follow notifyPipelineOwners. See Plugin Publishing."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/plugins/kept-setup-images",
              "System org (plugins:moderate, aal2): { images: [{ id, pluginName, pluginVersion, imageDigest, imageSource, refusalCode, refusalMessage, refusalFindings, visibility, publishRequest, keptBy, keptAt, expiresAt }] } — gate-refused images from the setup catalog load, kept for promotion, oldest first"
            ],
            [
              "POST",
              "/plugins/kept-setup-images/:id/promote",
              "System org (plugins:moderate, aal2): re-verify the image (signature, signed SBOM), refuse a stale vulnerability DB (503), re-run the floor with the CURRENT waivers / VEX / KEV rules and the post-build compliance rules, and store the version as a passing build would → 201 { plugin: { id, name, version, imageDigest }, messages }. Still refused → 409 with the gate's code and details.findings (the image stays kept); version already exists → 409 CONFLICT; a failed signature check → 409 IMAGE_VERIFICATION_FAILED; an unscannable image → 503 IMAGE_SCAN_UNAVAILABLE; unknown or expired id → 404. Audited plugin.setup_image.promoted / plugin.setup_image.promote_refused"
            ],
            [
              "GET",
              "/plugins/retention/plan",
              "System org (plugins:moderate, aal2): the superseded-version retention DRY RUN — refreshes the declared resolutions of pipelines naming each candidate plugin, then answers { generatedAt, enabled, dryRun: true, keep, noticeDays, batch, maxFraction, plugins: [{ name, listed, marginalBytes, refusedReason?, versions: [{ version, digest, state, rule, deferred?, deprecatedAt?, yankAfter?, notifyOrgIds?, marginalBytes }] }], collected: [], totals: { retirable, deprecate, notice, yank, reverse, refused, refusedPlugins, deferred, marginalBytes, awaitingCollection, stuck }, storage: { measured, incomplete } }. state is keep / deprecate / notice / yank / reverse / refused; rule says why. Per plugin per pass at most floor(PLUGIN_RETENTION_MAX_FRACTION × live versions) (at least one) are newly deprecated, oldest first; the rest keep state: deprecate with deferred: true and wait for a later pass. refused (with refusedReason: resolution_refresh_incomplete) means the plugin's declared-resolution refresh did not finish, so nothing was decided for it. Bytes are null when image-registry could not measure. Changes no version"
            ],
            [
              "POST",
              "/plugins/retention/run",
              "System org (plugins:moderate, aal2, step-up): run one retention pass now, whatever PLUGIN_RETENTION_ENABLED says — deprecate, yank + soft-delete after the notice period, reverse, and hand purged rows' system/<name> images to image-registry — and answer the same report with dryRun: false, each acted-on version's action (deprecated / yanked / reversed / deferred / skipped / failed, with error), and collected: [{ name, version, digest, outcome, rule?, error? }]. Audited plugin.version.retire per stage"
            ],
            [
              "GET",
              "/plugins/tidy/preview",
              "Automatic plugin version tidying, the caller's org (plugins:read): { settings: { autoTidy, staleAfterDays, neverTidy, lastDigestAt }, report: { orgId, generatedAt, dryRun: true, operatorEnabled, mode, staleAfterDays, neverTidy, lastDigestAt, nextDigestAt, versions: [{ pluginId, name, version, state, reason?, lastUsedAt, staleAt, warnedAt?, deactivateAt?, retireAt?, nextDigestAt?, bytes }], totals: { warn, warnQueued, warned, deactivate, deactivated, retire, skipped, reactivate, bytesFreed }, storage: { measured } }, canEdit, canKeep }. state is warn / warn_queued / warned / deactivate / deactivated / retire / skipped / reactivate / clear; a skipped version's reason is managed / never_tidy / only_version / inactive_by_owner / default / latest / frozen / remediation_pending / install_pin / listed_in_use / kev_accepted / in_use. Versions not near stale are left out. Changes nothing"
            ],
            [
              "GET",
              "/plugins/tidy/summary",
              "Automatic tidying's LAST computation, the caller's org (plugins:read), cheap — no planning, no image-registry call: `{ settings: { autoTidy, staleAfterDays, neverTidy, lastDigestAt }, operatorEnabled: boolean, last: { source: 'preview' \\",
              "'run', generatedAt: ISO, mode: 'off' \\",
              "'notify' \\",
              "'on', staleVersions: number, retiring: number, bytesFreed: number \\",
              "null, measured: boolean } \\",
              "null, canEdit: boolean }. Every preview and every real daily run records last (the newest wins); null before either. staleVersions = warn + warnQueued + warned + deactivate + deactivated + retire; retiring = the preview's retire (a run: the versions it retired); bytesFreed is null when unmeasured (a run never measures). canEdit = org_settings:write. Cache-Control: no-store`. Changes nothing"
            ],
            [
              "PUT",
              "/plugins/tidy/settings",
              "org_settings:write: `{ autoTidy?: 'off' \\",
              "'notify' \\",
              "'on', staleAfterDays?: 30–3650 } → { settings }. Audited plugin.tidy.settings.update`"
            ],
            [
              "POST",
              "/plugins/tidy/versions/:id/keep",
              "plugins:write: Keep one of the org's versions — restarts its clock and reactivates it when tidying had deactivated it → { plugin }; 404 for another org's or a deleted version. Audited plugin.tidy.kept"
            ],
            [
              "PUT",
              "/plugins/by-name/:name/never-tidy",
              "plugins:write: { neverTidy: boolean } → { name, neverTidy, settings }; turning it on reactivates the name's tidy-deactivated versions. Audited plugin.tidy.kept"
            ],
            [
              "GET",
              "/plugins/security-notifications",
              "`{ preferences: { recipientMode: 'writers'\\",
              "'users', targetUsers, notifyRescan, notifyPipelineOwners, digestMode: 'immediate'\\",
              "'daily'\\",
              "'weekly', webhookUrl, hasWebhookSecret, externalEmail: { masked, verified, pendingExpiresAt } \\",
              "null, updatedBy, updatedAt, canEdit } } — defaults when the org never saved; the secret and the address are never returned, and webhookUrl is only its host (https://host/…) without org_settings:write (plugins:read`)"
            ],
            [
              "PUT",
              "/plugins/security-notifications",
              "Partial { recipientMode?, targetUsers?, notifyRescan?, notifyPipelineOwners?, digestMode?, webhookUrl? (https, SSRF-checked; '' / null clears it and its secret), webhookSecret? ('' / null clears; omit keeps), externalEmail? ('' / null clears), resendConfirmation? }. writers = the uploader + members holding plugins:write; users needs ≥ 1 of targetUsers (max 100; only active members receive). A new or changed externalEmail starts unverified and gets a single-use 24-hour link at /notifications/confirm?token=…; it receives nothing until confirmed. Answers { preferences }; 400 VALIDATION_ERROR otherwise. Audited plugin.security_notifications.update (org_settings:write)"
            ],
            [
              "POST",
              "/plugins/security-notifications/test",
              "One test notice on every configured channel → `{ result: { relay: 'sent'\\",
              "'queued'\\",
              "'retry_queued'\\",
              "'failed', webhook: { ok, code?, error? } \\",
              "null, externalEmail: 'sent'\\",
              "'pending'\\",
              "'none' } }; audited plugin.security_notifications.test; 5 a minute per org (org_settings:write`)"
            ],
            [
              "POST",
              "/public/plugin-security-notifications/confirm",
              "Anonymous (nginx: POST-only, credentials stripped). { token } → { confirmed: true }; an unknown, used or expired token → 400 VALIDATION_ERROR. Rate limited to 10 a minute per IP; audited plugin.security_notifications.external_email.verify"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The webhook receives { event: 'N30'\\|'N31'\\|'N32'\\|'N33'\\|'N36'\\|'N37'\\|'N38'\\|'N39'\\|'test', type, orgId, plugin, version, subject, text, code?, gated?, failOn?, critical?, high?, findings?, occurredAt, … }, signed X-PB-Timestamp + X-PB-Signature: sha256=<hmac of \"timestamp.body\"> when a secret is set. N30 carries gated (the findings at or above the gate's threshold that broke the floor) and failOn (present only when that threshold is high); N31 carries critical / high (its new findings), imageDigest?, affectedPipelines?, kevNew? and suggestedVersion?; N32 carries pipeline, stepKey, severity, warnings, trigger and suggestedVersion?; N33 carries acceptances; the remediation notices N36–N39 carry remediation (ids, versions, stage and counts only)."
        },
        {
          "type": "text",
          "content": "Plugin Ecosystem: reviews and ratings"
        },
        {
          "type": "text",
          "content": "Signed-in users review listings; writes need a PERSON (requireAssurance({ minAssurance: 1 }): service accounts and access keys → 403 HUMAN_SESSION_REQUIRED), are throttled per user and per org (new reviews also 20 a day per org and per trusted client IP), and are refused with 403 PLUGIN_REVIEWS_DISABLED while PLUGIN_REVIEWS_ENABLED is off. Markdown is rendered server-side (no raw HTML, no images, links rel=\"nofollow ugc noopener\"). See Plugin Installing."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/public/plugins/:publisher/:name/reviews",
              "Anonymous: published reviews, `?sort=helpful\\",
              "recent\\",
              "highest\\",
              "lowest&rating=1..5&cursor=&limit= (default 10, ≤ 50) → { reviews, total, nextCursor }; each review carries author: { displayName } only (author is null once anonymized), verifiedUse, helpfulCount, edited and the publisher reply`. 404 when the listing isn't public"
            ],
            [
              "GET",
              "/plugins/listings/:publisher/:name/review-state",
              "The caller's myReview (with its status and a removal's moderationReason), helpfulReviewIds, reportedReviewIds, canReview / reviewBlockedReason (read_only_session \\",
              "reviews_disabled \\",
              "machine_credential \\",
              "own_publisher), canReply, verifiedUse (plugins:read)"
            ],
            [
              "POST",
              "/plugins/listings/:publisher/:name/reviews",
              "{ rating: 1..5, title? (≤ 120), body? (Markdown ≤ 5000), version? } → 201. One per user per listing (409 DUPLICATE_ENTRY); 403 REVIEW_SELF_PROMOTION from the publisher's own org or a team under it; 429 RATE_LIMIT_EXCEEDED (details.reason: org_daily_limit). Too many links or a burst of unverified reviews → saved as held (plugins:read + person)"
            ],
            [
              "PATCH",
              "/plugins/reviews/:id",
              "The author edits { rating?, title?, body?, version? }; the prior text goes to history; 409 CONFLICT once removed (plugins:read + person)"
            ],
            [
              "DELETE",
              "/plugins/reviews/:id",
              "The author deletes (plugins:read + person)"
            ],
            [
              "PUT / DELETE",
              "/plugins/reviews/:id/helpful",
              "Vote, or unvote, \"helpful\" → { helpfulCount, voted }; not on your own review or your own org's listing; not audited (plugins:read + person)"
            ],
            [
              "POST",
              "/plugins/reviews/:id/report",
              "`{ category: spam \\",
              "abuse \\",
              "off_topic \\",
              "security, reason? (≤ 2000) } → { reported: true }. Three reporters hold the review; a security report holds it at once, notifies the publisher's managers and the moderators privately (N19) and opens a private advisory draft (plugins:read` + person)"
            ],
            [
              "PUT / DELETE",
              "/plugins/reviews/:id/reply",
              "The publisher's one public reply { body } (Markdown ≤ 5000); only managers of the listing's own publisher org (publishers:manage + person)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The catalog (/plugins/catalog) and install state (/plugins/listings/:publisher/:name/install-state → entry) carry rating ({ score, count } or null) and installCount; the public listing detail adds recentRating (the score over the last two minor versions)."
        },
        {
          "type": "text",
          "content": "Plugin Ecosystem: Ecosystem console (system org only)"
        },
        {
          "type": "text",
          "content": "Every route: active org = the system org, plugins:moderate and/or publishers:verify, and an MFA-grade session (aal2); a tenant-org token → 403 SYSTEM_ORG_REQUIRED. See the moderation runbook."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/plugins/ecosystem/overview",
              "Approver standing (approvers.moderate / approvers.verify: Ecosystem Manager holders, eligible and superadmin counts, with belowMinimum < 3 and belowTwoPerson < 2; count: null when platform can't answer), pending counts (pending: { standard, security, secondApproval, verify }), bootstrap-exception state, OFFICIAL_AUTO_APPROVAL_ENABLED, terms version, queued re-sign jobs, and the review queue (reviews.held, reviews.reported)"
            ],
            [
              "GET",
              "/plugins/ecosystem/requests",
              "The queue: `?status=open\\",
              "pending\\",
              "pending_second_approval\\",
              "auto\\",
              "approved\\",
              "rejected\\",
              "withdrawn\\",
              "decided&kind=&lane=&cursor=&limit= (default 200, ≤ 500) → { requests, total, nextCursor }, open statuses oldest first, history newest first; each item carries its SLA, requiresTwoPerson, requiresStepUp, requiredPermission and the caller's conflictOfInterest`"
            ],
            [
              "GET",
              "/plugins/ecosystem/requests/:id",
              "The request plus its review diff: metadata with provenance (user-edited links highlighted), contract / vulnerability / Dockerfile / SBOM deltas against the previous approved version, gates, publisher history, auto-approval verdict. An open request adds approvers (who could still decide it, minus the requester's conflicts); an open Verified application adds eligibility, a live re-check of plan, verified domain and owner MFA"
            ],
            [
              "GET",
              "/plugins/ecosystem/requests/:id/submission-sbom",
              "An anonymous submission's quarantined build: its signed SPDX SBOM as a file download (submission-<id>.spdx.json); 404 when the request isn't a submission or has no quarantined build (plugins:moderate)"
            ],
            [
              "GET",
              "/plugins/ecosystem/requests/:id/submission-scan",
              "A grype scan run now over that SBOM, as a file download (submission-<id>-scan.json) (plugins:moderate)"
            ],
            [
              "POST",
              "/plugins/ecosystem/requests/:id/approve",
              "{ note? } — first approval of a two-person request (→ pending_second_approval, N28) or the only approval (executes). Answers { request, executed }: an execution that outlasts about 20 s carries on in the background (executed: false, executing: \"publishing\"), and one that failed transiently (image-registry down, a timeout, a 5xx) keeps the approval and is retried (executing: \"retrying\", error); a refusal rolls the approval back and answers the error. Step-up for yank, transfer, claim, profile change, Verified and moderation requests. 403 SEPARATION_OF_DUTIES for your own org's request, your own upload or your own first approval"
            ],
            [
              "POST",
              "/plugins/ecosystem/requests/:id/second-approve",
              "The second approval, by a different manager; executes the request, answering as approve does"
            ],
            [
              "POST",
              "/plugins/ecosystem/requests/:id/reject",
              "{ reason } — reject (the publisher is told)"
            ],
            [
              "GET",
              "/plugins/ecosystem/publishers",
              "Publishers with listing counts; ?tier=&suspended=&q="
            ],
            [
              "POST",
              "/plugins/ecosystem/publishers/:id/suspend",
              "{ reason } — suspend at once and re-sign with the lowest trust. An in-use version answers 200 with warnings: [{ code: 'PLUGIN_VERSION_IN_USE', severity: 'warning', pipelineCount, orgCount, pipelines }] (never a refusal) and the affected orgs are notified (N14). (publishers:verify + step-up)"
            ],
            [
              "POST",
              "/plugins/ecosystem/publishers/:id/unsuspend",
              "{ reason? } — opens a two-person moderation request (publishers:verify + step-up)"
            ],
            [
              "POST",
              "/plugins/ecosystem/publishers/:id/tier",
              "`{ tier: verified \\",
              "community, reason } — to Verified: two-person request; to Community: at once, with a re-sign (publishers:verify` + step-up)"
            ],
            [
              "GET",
              "/plugins/ecosystem/listings",
              "Listings with versions; ?state=&publisherId=&q= (plugins:moderate)"
            ],
            [
              "POST",
              "/plugins/ecosystem/listings/:id/state",
              "`{ state: listed \\",
              "unmaintained \\",
              "suspended, reason } — lifting a suspension is a two-person request (suspended → unmaintained answers 409 CONFLICT). Suspending: an in-use listing answers 200 with warnings: [{ code: 'PLUGIN_VERSION_IN_USE', severity: 'warning', pipelineCount, orgCount, pipelines }]` (never a refusal) and the affected orgs are notified (N14). (step-up)"
            ],
            [
              "POST",
              "/plugins/ecosystem/listings/:id/versions/:version/yank",
              "{ reason } — yank at once: stops resolving, removes the public/* tag, tells the publisher (step-up)"
            ],
            [
              "POST",
              "/plugins/ecosystem/listings/:id/versions/:version/unyank",
              "{ reason } — opens a two-person moderation request (step-up). 409 once the image GC collected the version's public/* image (imageCollectedAt) — at the request and again at execution"
            ],
            [
              "POST",
              "/plugins/ecosystem/listings/:id/versions/:version/deprecate",
              "{ deprecated?, message? (≤ 500) } — deprecate a listed version at once (it keeps resolving with a warning; installers get N14), or clear it with deprecated: false → { listing }. Audited plugin.version.deprecate (step-up)"
            ],
            [
              "GET",
              "/plugins/ecosystem/advisories",
              "Every security advisory, `?state=draft\\",
              "published\\",
              "withdrawn&listingId= → { advisories }`"
            ],
            [
              "POST",
              "/plugins/ecosystem/advisories",
              "`{ listingId, affectedRange, severity: critical \\",
              "high \\",
              "medium \\",
              "low, summary (≤ 300), detailsMd?, cveIds?, fixedVersion? } — open a draft as a security-lane advisory request (another manager publishes it by approving the request) → 201 { advisory, request }` (step-up)"
            ],
            [
              "PATCH",
              "/plugins/ecosystem/advisories/:id",
              "Edit a draft's fields → { advisory }; 409 CONFLICT once it is published or withdrawn (step-up)"
            ],
            [
              "POST",
              "/plugins/ecosystem/advisories/:id/withdraw",
              "{ reason } — withdraw a published advisory: lookup stops warning and blocking, and every org told of it hears (N21) → { advisory }; 409 CONFLICT for a draft or an already withdrawn one (step-up)"
            ],
            [
              "GET",
              "/plugins/ecosystem/vuln-rescan",
              "The scheduled vulnerability rescan: { enabled, schedule, timeZone, nextRunAt, expectedBy, running, pending, nextRequestAllowedAt, runs } (the last 10 runs)"
            ],
            [
              "POST",
              "/plugins/ecosystem/vuln-rescan/run",
              "Run now: the next tick starts a manual pass (queued behind a running one) → 202 { queued: true, runningNow }. One per 15 minutes fleet-wide (429 RATE_LIMIT_EXCEEDED with details.nextAllowedAt); 409 CONFLICT while PLUGIN_RESCAN_ENABLED=false. Audited plugin.vuln.rescan.requested (step-up)"
            ],
            [
              "GET",
              "/plugins/ecosystem/flagged-versions",
              "Listed versions needing a moderator → { flagged, staleOrUnscanned }: those a rescan flagged since publishing (oldest flag first) and those whose scan is stale or missing"
            ],
            [
              "POST",
              "/plugins/ecosystem/resign",
              "{ reason } — queue a re-sign of every published image (after a plugin-signing key rotation) → { queued } (the publishers queued) (step-up)"
            ],
            [
              "GET",
              "/plugins/ecosystem/rules",
              "Auto-approval rules with pending changes and today's approval counts"
            ],
            [
              "POST",
              "/plugins/ecosystem/rules",
              "{ name, conditions } — created disabled; its enable waits for a second manager (step-up)"
            ],
            [
              "PATCH",
              "/plugins/ecosystem/rules/:id",
              "{ name?, enabled?, conditions? } — narrowing applies at once; enabling or widening becomes the rule's pendingChange (step-up)"
            ],
            [
              "POST",
              "/plugins/ecosystem/rules/:id/approve-change",
              "{ requestedAt } — apply the pending change you reviewed (its pendingChange.requestedAt from the rule view; a manager other than the proposer; step-up). 409 CONFLICT (details.reviewedRequestedAt / currentRequestedAt) when the proposer replaced it after you read it: reload and review the current proposal"
            ],
            [
              "DELETE",
              "/plugins/ecosystem/rules/:id",
              "Delete a rule (step-up)"
            ],
            [
              "GET / PUT / DELETE",
              "/plugins/ecosystem/reserved-names[/:name]",
              "Reserved handles / listing names; PUT body { reason?, publisherId? }; PUT and DELETE need step-up"
            ],
            [
              "GET",
              "/plugins/ecosystem/reviews",
              "The review moderation queue: ?queue=open (default: held reviews plus reviews with unresolved reports) or removed; each item has the listing, author display name and user id (never the org), holdReason (reports \\",
              "burst \\",
              "filter \\",
              "security \\",
              "moderator), its reports and the publisher reply (plugins:moderate)"
            ],
            [
              "POST",
              "/plugins/ecosystem/reviews/:id/hold",
              "{ reason } — take a published review out of the directory and the score"
            ],
            [
              "POST",
              "/plugins/ecosystem/reviews/:id/release",
              "{ note? } — publish a held review (N15 to the publisher) or clear a published one's reports; resolves its reports"
            ],
            [
              "POST",
              "/plugins/ecosystem/reviews/:id/remove",
              "{ reason } — remove for good; the author is told why (N18) (step-up)"
            ],
            [
              "POST",
              "/plugins/ecosystem/reviews/:id/remove-reply",
              "{ reason } — delete the publisher's reply (step-up)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Ask Agent Service"
        },
        {
          "type": "text",
          "content": "The docs-grounded assistant (how-to answers) and its agent (read tools plus reviewable drafts). Every route needs one of pipelines:read, plugins:read or templates:read; the answering routes also need the ai_generation feature and AI enabled for the org. Questions (POST /ask-agent, /ask-agent/stream, /ask-agent/agent/stream) are rate limited per org (ASK_RATE_LIMIT_PER_MIN, default 30 a minute), counted only once the entitlement check has passed, so a refused request does not use up the org's bucket; every route costs one apiCalls except GET /ask-agent/availability, which the panel reads on every open and which is free (quota-exempt). Ask answers only with the Platform model — never an organization's saved key, never a key the caller sends. Each answer reserves an aiCalls slot (the Platform model's weight; nothing for an impersonation session): kept once the request is sent to the provider (an abort, timeout or provider error afterwards does not refund), refunded only when the call failed before the send."
        },
        {
          "type": "text",
          "content": "The three answering routes take one body: { query (1–6000 chars), history?: [{ role: 'user' | 'assistant', content (1–8000) }] (≤ 20 entries, ≤ 32000 chars in all; an entry takes only role and content), repoToken? (agent only, ≤ 500; handed to the repository tools, never shown to the model) }. Any other field — provider, model, apiKey, providerRegion, repoToken on the two how-to routes, or anything else — is a 400 VALIDATION_ERROR naming it. Before anything is reserved, all three refuse in one order, the same order availability reports: 503 ASK_DISABLED when the deployment turned Ask off (ASK_AGENT_ENABLED=false) or has no Platform model; then 403 AI_DISABLED when the organization switched AI off; then 503 ASK_SCHEDULED_OFF outside Ask's own window (ASK_AGENT_SCHEDULE_) or the Platform model's (PLATFORM_MODEL_SCHEDULE_), with details.resumesAt the first instant both windows are open; help topics are what remains. A turn refused by the aiCalls reservation (429 QUOTA_EXCEEDED, AI_MEMBER_SHARE_EXCEEDED or AI_TOKEN_BUDGET_EXCEEDED, or 503 when the quota service is unreachable) is audited as a failure with that code and metered quota_denied."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/ask-agent/availability",
              "{ available: true, closesAt? }, or `{ available: false, reason: 'disabled-by-deployment' \\",
              "'disabled' \\",
              "'ask-scheduled-off' \\",
              "'platform-model-disabled' \\",
              "'scheduled-off', message, resumesAt? } — asked when the panel opens. The reasons, in order of precedence (the answering routes refuse in the same order): disabled-by-deployment means the deployment turned Ask off (ASK_AGENT_ENABLED=false); platform-model-disabled means this deployment has no Platform model (PLATFORM_MODEL_ENABLED is not true) — a deployment setting like the first, so the panel treats it as Ask turned off; disabled means the organization switched AI off; ask-scheduled-off means outside Ask's own window (ASK_AGENT_SCHEDULE_*); scheduled-off means outside the Platform model's window. For the two window reasons, resumesAt is the first instant BOTH windows are open (absent when they do not overlap in the coming week), and the message says so. Ask answers only with the Platform model, so in every case no provider or key lets a question through and the panel offers help topics only. closesAt is present while a scheduled window is open: the earlier close of Ask's window and the Platform model's (the panel re-reads availability then). A configuration-only read: no model and no quota service is contacted (the panel reads the org's AI calls itself). Capped per user too (ASK_AVAILABILITY_RATE_LIMIT_PER_MIN`, default 30 a minute)"
            ],
            [
              "POST",
              "/ask-agent",
              "Body { query, history? } only (the how-to routes take no repoToken or context). One JSON answer, grounded on the product docs (the operator-only docs, such as environment variables and the staff runbooks, only for a superadmin): { text, sources: [{ id, title?, url? }], incomplete? } (the docs it cited; incomplete: 'length' when the answer was cut at the output cap). Refusals as above. Audited ask.query"
            ],
            [
              "POST",
              "/ask-agent/stream",
              "The same answer as SSE: { type: 'sources' }, then { type: 'token', data } deltas, then { type: 'done', data: { servedBy: { provider, model }, usage, incomplete? } } and [DONE] (incomplete: 'length': cut at the output cap; servedBy is always the Platform model). Refusals as above; a window closing mid-stream ends with { type: 'error', message }. Audited ask.query"
            ],
            [
              "POST",
              "/ask-agent/agent/stream",
              "Body { query, history?, repoToken?, context? }; `context: { page: 'pipeline' \\",
              "'pipeline-run' \\",
              "'plugin' \\",
              "'template' \\",
              "'installs' \\",
              "'compliance' \\",
              "'settings' \\",
              "'billing' \\",
              "'toolchain' \\",
              "'audit' \\",
              "'reports' \\",
              "'plugin-build' \\",
              "'notifications' \\",
              "'publisher' \\",
              "'deployments', entityId?: UUID } is the page the panel is on: told to the model as one line and never trusted for access (an unknown field in it is a 400). Each turn also gives the model the caller's role, plan, features and permissions from the verified token, and the instance's billing switch, or that it is unknown when platform's /config could not be read (never an email, name or id), and offers only the tools the caller can use, naming for each hidden tool the first permission, plan feature or service it needs. A tool that cannot read answers unavailable: { kind: 'forbidden' \\",
              "'signed_out' \\",
              "'not_found' \\",
              "'plan' \\",
              "'disabled' \\",
              "'rate_limited' \\",
              "'unreachable' \\",
              "'error', permission?, feature?, retryAfterSec? } (signed_out: the peer rejected the caller's session with a 401, so the user should sign in again; not a missing permission). One agent turn as SSE: token, tool-call ({ toolName }), tool-error ({ toolName }: the tool threw; the turn goes on, the model is told only that the step failed and its bounded code — never the error's text — and the audit row's toolErrors names the tool and that code), sources (one event per docs lookup, explain_capability or explain_error call), proposal (one event per draft — a turn can draft several, and a declined one carries error; a draft pipeline, plugin or template, or a change, for the user to review, with its draftId — the agent writes nothing; the client applies a draft through the owning service; a pipeline change carries validation, the update Check POST /pipelines/validate?id= runs on exactly what Apply sends, and a pipeline drafted from a template carries the instantiate route's pluginWarnings), then done (with incomplete: 'length'",
              "'step-limit' when the answer was cut at the output cap or the turn ran out of steps while still calling tools) and [DONE]. list_pipelines and list_templates take optional name, project (pipelines) and keyword filters (≤ 128 characters), so a named item beyond the first page is found. A generating tool declines, before it claims or charges anything, when the turn has too little time left to finish a draft; a delegated draft's timeout is bounded by what is left of the turn, and a template draft gets the pipeline output cap (AI_MAX_OUTPUT_TOKENS). Tools run as the caller, with the caller's own token and permissions; what the model reads of one tool result is redacted and capped at 32,000 characters (marked truncated, with a prompt to narrow the query), and text other members wrote (a pipeline's description and keywords) is quoted as data. Each generating tool reserves its own aiCalls slot on top of the turn's, and a delegated draft is generated on the Platform model too (the turn names it; no key is ever forwarded). Refusals as above. Audited ask.agent.turn`"
            ],
            [
              "POST",
              "/ask-agent/feedback",
              "Rate limited per user (30 a minute). `{ kind: 'answer' \\",
              "'answer-reason' \\",
              "'help-search-miss', rating?: 'up' \\",
              "'down' (required for an answer), reason?: 'wrong' \\",
              "'outdated' \\",
              "'unanswered' (required for an answer-reason: the optional reason after a thumbs-down, its own record so the vote counts once), sources?: string[] (doc ids, ≤ 20) } → { recorded: true }. Carries no free text by construction. An answer rating and a reason are audited ask.feedback; a rating is counted in ask_feedback_total{rating,grounded,prompt_version} and a reason in ask_feedback_reason_total{reason,prompt_version}`"
            ],
            [
              "POST",
              "/ask-agent/draft-outcome",
              "`{ feature: 'agent' \\",
              "'pipeline-generate' \\",
              "'plugin-generate', outcome: 'accepted' \\",
              "'edited_accepted' \\",
              "'discarded', draftId } → { recorded: true } — counts what happened to a reviewable draft, per org and feature only. draftId is the single-use id the generation returned with the draft (~1 h, bound to org + user + feature): reused → 409, unknown / forged / expired / another user's → 400, store unavailable → 503; the quota service could not record it → 503 SERVICE_UNAVAILABLE with Retry-After: 5 and the draft id given back, so send the same outcome again (it is counted once however many times it lands); an org that switched AI off → 403 AI_DISABLED (the same gate as /agent/stream). Not audited (it must never be attributable to a person). Free: outside the apiCalls quota and the per-org Ask rate limit; capped per user (ASK_DRAFT_OUTCOME_RATE_LIMIT_PER_MIN`, default 20 a minute)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Compliance Service"
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "POST",
              "/compliance/scans",
              "Trigger a scan of the caller's whole org: { target, dryRun? } (strict body — any other field, e.g. a filter, is a 400). 201 with a new scan, or 200 with the in-flight scan of the same target and kind"
            ],
            [
              "POST",
              "/compliance/exemptions",
              "Request an exemption"
            ],
            [
              "POST",
              "/compliance/exemptions/bulk",
              "Bulk-create up to 500 exemptions in one call"
            ],
            [
              "PUT",
              "/compliance/exemptions/:id/review",
              "Approve/reject an exemption (requester cannot self-approve)"
            ],
            [
              "PUT",
              "/compliance/exemptions/:id/expiry",
              "Extend an approved, unlapsed exemption: { expiresAt } later than the current one (requester cannot extend their own)"
            ],
            [
              "POST",
              "/compliance/scan-schedules",
              "Create a cron-driven scan schedule (cron validated at insert time)"
            ],
            [
              "POST",
              "`/compliance/validate/{plugin\\",
              "pipeline}`",
              "Internal (service principals only — plugin and pipeline call it while creating or updating the entity): live compliance check. Callers fail closed, with a per-attempt timeout of COMPLIANCE_VALIDATE_TIMEOUT_MS (default 4s) and retries"
            ],
            [
              "POST",
              "`/compliance/validate/{plugin\\",
              "pipeline}/dry-run`",
              "Same evaluation, no audit/notify side-effects (compliance:read; service principals pass)"
            ],
            [
              "GET",
              "/compliance/notification-preferences",
              "Read the org's notification preference (defaults when unset)"
            ],
            [
              "PUT",
              "/compliance/notification-preferences",
              "Update notification preference (compliance:write; webhook secret never returned)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Quota Service"
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/quotas",
              "Caller's org quotas (every type, incl. automationCalls) plus periodDays (QUOTA_RESET_DAYS); each type's summary carries its own periodDays (cpuCredits rolls monthly) (quotas:read)"
            ],
            [
              "GET",
              "/quotas/all",
              "All orgs' quotas (orgs:read, system org + MFA). ?limit= 1–1000 (default 100) and ?offset= 0-based, clamped to MAX_PAGE_OFFSET (default 100 000) — deep paging past that is refused-by-clamp rather than turned into an unbounded collection scan; ?includeDeleted=true adds soft-deleted orgs"
            ],
            [
              "GET",
              "/quotas/at-risk?threshold=80",
              "Orgs ≥ threshold% (1–100, default 80) on any pooled quota dimension — the complete set, cached per threshold (orgs:read, system org + MFA)"
            ],
            [
              "GET",
              "/quotas/storage/breakdown",
              "The caller's org registry storage split by team (quotas:read, own org only) → `{ orgId, used: number \\",
              "null, limit: number, own: number \\",
              "null, teams: [{ orgId, name, slug?, bytes: number \\",
              "null }], truncated: boolean }. used is the figure the storage cap is enforced on (the pool total for a pooled org, else own); limit -1 = unlimited; null = could not be measured. teams is every descendant of the caller (all depths; a team sees only its own subtree, never its parent or siblings), sorted by bytes desc (unmeasured last) then name; [] for a flat org or leaf team; at most 200 are read, truncated: true` past that. Measured even when unlimited — readings come from the registry's cached background snapshot"
            ],
            [
              "GET",
              "/quotas/:orgId/at-risk?threshold=80",
              "The same for one org's own dimensions (pooled for a team) (quotas:read)"
            ],
            [
              "GET",
              "/quotas/:orgId",
              "Specific org quotas (orgId in URL — auth scoped; the id is matched case-insensitively and canonicalized to lowercase for the lookup)"
            ],
            [
              "GET",
              "/quotas/:orgId/usage",
              "\"What used this\": the usage ledger grouped by `groupBy=principal\\",
              "route\\",
              "pipeline\\",
              "day\\",
              "feature\\",
              "model over from/to (ISO; default the current period, max 400 days), optional type; format=csv downloads it (quotas:read). Every group carries tokensIn/tokensOut (AI calls); feature groups add feature, model groups model + keySource` (one row per model × key source). A pool root sees its whole account, a team its own usage"
            ],
            [
              "GET",
              "/quotas/:orgId/ai-usage",
              "The AI assistant usage report: AI calls, units and tokens per `interval=day\\",
              "week bucket (tz, weekStart), caller type, feature and team, plus the acceptance rate of AI drafts; from/to (default the last 30 days, max 400), format=csv; includeDescendants=true rolls up the account's teams for a reports:rollup holder only. Never per person (quotas:read`)"
            ],
            [
              "GET",
              "/quotas/:orgId/own-usage",
              "Internal (callers: billing): the org's OWN, unpooled counters — the per-team usage breakdown; storageBytes.used is the org's own measured registry namespace"
            ],
            [
              "GET",
              "/quotas/:orgId/notice-settings",
              "The account's 80% / 100% quota-notice settings, its offers consent (offersEnabled) and its optional AI controls (aiCallsPerMemberPct, aiTokenBudget; null = off) (quotas:read; a team reads its root's). The webhook URL is shown in full only to a caller who could change it, otherwise as its host"
            ],
            [
              "PUT",
              "/quotas/:orgId/notice-settings",
              "{ enabled?, offersEnabled?, webhookUrl?, aiCallsPerMemberPct?, aiTokenBudget? } — opt out of notices / opt out of expansion offers / set the quota.threshold webhook (https://, public address) / set or clear (null) the optional AI controls: per-member share of aiCalls (1–100 %) and per-period platform-key token budget (billing:manage, root org only). Setting a webhook on an account with no signing secret mints one and returns it ONCE as webhookSigningSecret; clearing the webhook clears it. Every delivery is signed (X-PB-Timestamp, X-PB-Signature; see verifying a signed webhook); settings.webhookSigned says so. See API Quotas → AI calls"
            ],
            [
              "POST",
              "/quotas/:orgId/notice-webhook-secret",
              "Rotate the quota.threshold webhook's signing secret → { settings, webhookSigningSecret } (shown once; the old secret stops verifying). 400 when no webhook is set (billing:manage, root org only). Audited quota.notice_settings.update with webhookSecretRotated: true"
            ],
            [
              "GET",
              "/quotas/:orgId/:type",
              "Single quota type status"
            ],
            [
              "PUT",
              "/quotas/:orgId",
              "Update tier/limits (quotas:manage, system org + MFA)"
            ],
            [
              "PUT",
              "/quotas/entitlement-sync/:orgId",
              "Internal (callers: billing): the billing → quota entitlement sync. Body: tier / quotas (as PUT /quotas/:orgId) plus a required occurredAt (ISO); a push older than the last one applied answers 200 { skipped: true } and writes nothing"
            ],
            [
              "POST",
              "/quotas/:orgId/reset",
              "Reset usage counters, all or { quotaType } (quotas:manage, system org + MFA; + step-up, service principals exempt)"
            ],
            [
              "POST",
              "/quotas/:orgId/increment",
              "Internal (service-to-service only, no user token): reserve usage (amount capped at 1000/call; 429 when it does not fit), or a metered batch (meter: true, amount ≤ 1 000 000, admitted partially — never a 429). Also carries AI token reports (report: true) and draft outcomes (draftOutcome), which move no counter"
            ],
            [
              "POST",
              "/quotas/:orgId/decrement",
              "Internal (service-to-service only, no user token): roll back a reserve"
            ],
            [
              "POST",
              "/quotas/internal/:orgId/offers-opt-out",
              "Internal (callers: billing): an offer email's one-click unsubscribe — sets the account root's offersEnabled to false (never on) → { offersEnabled: false }. Audited quota.notice_settings.update with via: 'email-unsubscribe'"
            ],
            [
              "GET",
              "/quotas/internal/:orgId/profile",
              "Internal (callers: billing): the pooled per-dimension usage profile (used, limit, ratio, projected, resetAt, periodDays) plus noticesEnabled / offersEnabled and rootOrgId, for expansion offers"
            ],
            [
              "POST",
              "/quotas/internal/orgs/:orgId/purge",
              "Internal (callers: platform): the org-purge cascade leg. Audited org.data.purge"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Pooled (account) limits and the 503 refusal. For an org → team hierarchy the binding cap is the ROOT's, counted against the whole subtree; a team's own limits are seeded -1 precisely because only the root's pooled cap is meant to apply. So when the pooled cap cannot be resolved (a hierarchy read fails), the quota service does NOT fall back to the team's own row — that would be unlimited, not degraded. It serves the last-known root cap for up to QUOTA_POOL_FALLBACK_TTL_MS (default 60s) and otherwise answers 503 SERVICE_UNAVAILABLE (\"Quota is temporarily unenforceable for organization …\"), which reads and increments alike surface. A root or flat org is unaffected: its own row carries real limits, so enforcement continues there. Every such event increments quota_pool_resolution_failed_total{quota_type,outcome} with outcome = cached | denied | own_limits — alert on denied."
        },
        {
          "type": "text",
          "content": "Message Service"
        },
        {
          "type": "text",
          "content": "Base path /api/messages. Reads require messages:read; writes require messages:write — except contacting support, which every member may do with messages:read (see below). Announcements (broadcast, recipientOrgId: \"*\") are system-admin only."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description",
            "Permission"
          ],
          "rows": [
            [
              "GET",
              "/messages",
              "Inbox (root messages), paginated + viewer-scoped. Filters (all three list routes): ?search= (subject/content), isRead, priority, channel, `sentBy=me\\",
              "org\\",
              "others, senderUserId, counterpartyOrgId, and hidden=true` for the rows this org removed from its inbox",
              "messages:read"
            ],
            [
              "GET",
              "/messages/conversations \\",
              "/announcements",
              "Conversations / announcements views",
              "messages:read"
            ],
            [
              "GET",
              "/messages/unread/count",
              "Unread count for the caller (a message your org sent to another org starts read for your org)",
              "messages:read"
            ],
            [
              "GET",
              "/messages/deleted",
              "Recently deleted messages (paginated), for the restore UI",
              "messages:read"
            ],
            [
              "GET",
              "/messages/recipients/orgs",
              "{ orgs: [{ orgId, name, isTeam }] } — every org in the caller's account the compose picker may offer",
              "messages:write"
            ],
            [
              "GET",
              "/messages/:id \\",
              "/:id/thread",
              "A message / its full thread (viewer-scoped)",
              "messages:read"
            ],
            [
              "POST",
              "/messages",
              "Send a conversation or announcement. The support and notifications channels are reserved (403 for a member; sysadmins and services only) — support goes through POST /messages/support",
              "messages:write"
            ],
            [
              "POST",
              "/messages/support",
              "Contact support: a conversation to the support desk. Body is subject, content, optional priority / attachmentIds — no recipient: the server forces recipientOrgId to the system support org and channel to support, and ignores any recipientOrgId / recipientUserId / messageType / channel in the body. Opens a support case when the sender is a designated support contact or the account has a one-time incident to spend; the message lands either way. See Support",
              "messages:read"
            ],
            [
              "POST",
              "/messages/:id/reply",
              "Reply to a thread. On an announcement it starts a new support conversation instead (see below)",
              "messages:write"
            ],
            [
              "PATCH",
              "/messages/:id",
              "Edit a sent message's content (author only; 404 otherwise). Audited message.update",
              "messages:write"
            ],
            [
              "POST",
              "/messages/attachments",
              "Upload one attachment (multipart file) → returns its id",
              "messages:write"
            ],
            [
              "POST",
              "/messages/support/attachments",
              "The same upload for a support request or case reply",
              "messages:read"
            ],
            [
              "GET",
              "/messages/attachments/usage",
              "Storage the caller's org holds in attached files: { count, bytes, deleted: { count, bytes } } (numbers). count/bytes are files this org uploaded on LIVE messages; deleted those on soft-deleted messages, freed when the messages are purged. Pending uploads are excluded (reaped after MESSAGE_ATTACHMENT_PENDING_TTL_HOURS). Viewer-scoped like the inbox, so another member's private message is not counted. Cache-Control: private, no-store",
              "messages:read"
            ],
            [
              "GET",
              "/messages/attachments/:id",
              "Download an attachment (auth-gated, inherits message visibility); ?thumb=1 serves the downscaled image thumbnail, falling back to the original",
              "messages:read"
            ],
            [
              "GET",
              "/messages/:id/attachments",
              "List a message's attachment metadata",
              "messages:read"
            ],
            [
              "DELETE \\",
              "POST",
              "/messages/:id[/restore]",
              "Soft-delete / restore (restore + step-up)",
              "messages:write"
            ],
            [
              "POST",
              "/messages/:id/purge",
              "Permanently delete an already soft-deleted message (+ step-up); 404 for a live one. Audited message.purge",
              "messages:write"
            ],
            [
              "POST",
              "/messages/delete",
              "Bulk soft-delete { ids } (≤ 200). Same per-row rule as DELETE /messages/:id — a non-admin's own root messages only — so refused / missing ids come back in refused / notFound rather than failing the call; one message.delete audit row per deleted message",
              "messages:write"
            ],
            [
              "POST",
              "/messages/hide",
              "Remove from THIS org's inbox — a view change, not a delete. Body is the list filters (an empty body = the whole tab) and/or ids (≤ 200), AND-ed with visibility. A removed message leaves the inbox lists only: it still opens, replies, downloads and deletes by id",
              "messages:read"
            ],
            [
              "POST",
              "/messages/unhide",
              "Put { ids } back into this org's inbox (the undo of /hide)",
              "messages:read"
            ],
            [
              "POST",
              "/messages/read",
              "Set this org's read state on { ids, isRead }. true also marks each thread's replies read; false clears the root only",
              "messages:read"
            ],
            [
              "PUT",
              "/messages/:id/read \\",
              "/:id/thread/read",
              "Mark one message / a whole thread read for this org",
              "messages:read"
            ],
            [
              "POST",
              "/messages/notifications/ticket",
              "{ ticket } — a single-use, org-bound ticket for the notification stream (429 RATE_LIMIT_EXCEEDED past the per-org cap, 503 SERVICE_UNAVAILABLE past the total cap; both with Retry-After)",
              "messages:read"
            ],
            [
              "GET",
              "/messages/notifications?ticket=",
              "The org's notification SSE stream; the ticket is the credential (401 when missing, used or expired)",
              "ticket"
            ],
            [
              "GET",
              "/messages/support/cases",
              "The org's own support cases (?limit= default 100, max 1000; ?cursor= → hasMore, nextCursor); never shows the assigned engineer",
              "messages:read"
            ],
            [
              "GET",
              "/messages/support/cases/export",
              "The same cases as CSV, metadata only (no message bodies), up to MESSAGE_SUPPORT_EXPORT_MAX_CASES (default 5000; X-Export-Truncated: true past it)",
              "messages:read"
            ],
            [
              "GET",
              "/messages/support/contacts",
              "The org's designated support contacts (user ids), for the transfer picker",
              "messages:read"
            ],
            [
              "POST",
              "/messages/support/:id/reply",
              "Reply on a support case — the case's author or current contact (staff reply as staff)",
              "messages:read"
            ],
            [
              "PATCH",
              "/messages/support/:id/status",
              "{ status } — a tenant participant may set open / awaiting_customer / closed (reopening a closed case is staff only); staff (support_cases:write, system org + MFA) may set any status. Audited support.case.status",
              "messages:read"
            ],
            [
              "PATCH",
              "/messages/support/:id/transfer",
              "{ tenantContact } — hand the case to another designated support contact of its org (author or current contact only). Audited support.case.transfer",
              "messages:read"
            ],
            [
              "PATCH",
              "/messages/support/:id/satisfaction",
              "{ satisfaction: 1–5, comment? } — rate a resolved or closed case (409 before that); tenant participants only, not audited",
              "messages:read"
            ],
            [
              "GET",
              "/messages/support/queue",
              "Staff queue: every open case across all tenants, longest-waiting first (?limit=, ?cursor=)",
              "support_cases:write (system org + MFA)"
            ],
            [
              "PATCH",
              "/messages/support/:id/severity \\",
              "/:id/assign",
              "Staff: { severity } / { assignedTo } (a non-blank user id ≤ 255 characters, or null to release). Audited support.case.severity / support.case.assign",
              "support_cases:write (system org + MFA)"
            ],
            [
              "PATCH",
              "/messages/support/bulk",
              "Staff: `{ threadIds (≤ 100), action: 'assign' \\",
              "'close', assignedTo? } → { moved, requested }`; one audit row per moved case",
              "support_cases:write (system org + MFA)"
            ],
            [
              "GET \\",
              "POST \\",
              "DELETE",
              "/messages/support/:id/notes[/:noteId]",
              "Staff-only internal notes on a case ({ content } ≤ 5000), never shown to the tenant. Audited support.case.note",
              "support_cases:write (system org + MFA)"
            ],
            [
              "GET \\",
              "POST \\",
              "PATCH \\",
              "DELETE",
              "/messages/support/canned[/:id]",
              "The system-wide canned-reply library ({ title ≤ 200, body ≤ 5000 }). Audited support.canned.write",
              "support_content:write (system org + MFA)"
            ],
            [
              "POST",
              "/messages/internal/notify",
              "Internal (callers: billing, compliance, pipeline, platform, quota, reporting): drop a system-authored message into an org's inbox (optionally one user) → { id }. Audited message.notify.internal",
              "service"
            ],
            [
              "GET",
              "/messages/internal/offers/frustration/:orgId",
              "Internal (callers: billing): { signal } — whether the org's recent support text reads as frustrated; read only when the org's AI is on, from cases updated in the window (with their replies), with a low-CSAT or overdue-response rule ahead of the model and a 24-hour cache per evidence; degrades to no signal, never a failure",
              "service"
            ],
            [
              "POST",
              "/messages/internal/offers/notices/recall",
              "Internal (callers: billing): { recipientOrgId, ids: uuid[1..100] } → { recalled } — deletes the named system notification rows of a withdrawn or expired offer (only unanswered ones). Audited message.notify.recalled",
              "service"
            ],
            [
              "DELETE",
              "/messages/internal/org/:orgId/attachments",
              "Internal (callers: platform): reclaim a purged org's attachment blobs. Audited message.org.purge",
              "service"
            ],
            [
              "POST",
              "/messages/internal/orgs/:orgId/purge",
              "Internal (callers: platform): the org-purge cascade leg. Audited org.data.purge",
              "service"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Contacting support: reaching support is self-service, so POST /messages/support is gated on messages:read — the same authority the inbox needs — rather than messages:write. A read-only member can therefore file a request although they cannot send ordinary messages. The route is safe at that floor because the recipient is not a caller input: it is always the system support org, on the reserved support channel. Everything else (validation, attachment linking, the SSE ping, the send rate limit) matches POST /messages; announcements, broadcasts and per-user targeting do not apply. Attachments for it are uploaded through POST /messages/support/attachments, also messages:read; the general POST /messages/attachments remains messages:write."
        },
        {
          "type": "text",
          "content": "Replying to an announcement: announcements are one-way. A member's POST /messages/:id/reply on an announcement does not add a row to the broadcast's thread, which every org can open. It starts a new conversation between the member's org and the system support org on the support channel, with the subject Re: <announcement subject>. The member's text comes first, and the announcement (its subject, when it went out, and an excerpt) is quoted below it. The 201 returns that new conversation, and its id is the thread to follow. Attachments link to it. No support case is opened. Support staff answer in that thread. A system-org reply on the announcement itself is refused with 400."
        },
        {
          "type": "text",
          "content": "Per-user direct messages: a conversation POST /messages may include recipientUserId (a member of recipientOrgId) to target a single user — only that user (plus the sender org and system org) can see the message and its replies/attachments. Omit it for an org-wide message. recipientUserId is rejected on announcements/broadcasts."
        },
        {
          "type": "text",
          "content": "Attachments flow: POST /messages/attachments first (one call per file, ≤ MESSAGE_ATTACHMENT_MAX_MB, MIME allow-listed), then pass the returned ids as attachmentIds on POST /messages or /:id/reply. Blobs live in S3-compatible storage (RustFS); see Environment Variables → Messaging & Attachments."
        },
        {
          "type": "text",
          "content": "Organization & Access Service"
        },
        {
          "type": "text",
          "content": "Base path /api/organization (and /api/invitation). Management endpoints enforce fine-grained permissions via requirePermission('resource:action') — a user passes if their effective permissions (the union of the Roles assigned to them) include it, or they're a super-admin. The required permission is in the last column; the few endpoints still marked system admin require the global super-admin flag instead, and Roles & Permissions says why each one does."
        },
        {
          "type": "text",
          "content": "Cross-tenant permissions such as orgs:manage are system-org-only: they cannot be granted inside a tenant, and the route additionally requires that the caller's active org be the system org and that their session be MFA-grade."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description",
            "Permission"
          ],
          "rows": [
            [
              "GET",
              "/organization",
              "Caller's active organization",
              "— (auth)"
            ],
            [
              "POST",
              "/organization",
              "Create an organization or nested team",
              "org_settings:write"
            ],
            [
              "GET",
              "/organization/:id",
              "Get an organization, with a page of its member roster (?membersLimit= 1–500, default 100; ?membersOffset=) — memberCount is always the full total. For a sysadmin it also carries the hierarchy: parentOrgId, parentOrgName and teams: [{ orgId, orgName }] (live teams)",
              "— (own org / managed team / sysadmin)"
            ],
            [
              "PUT",
              "/organization/:id",
              "Update an organization's name and/or description (+ step-up). The only route that edits the description. The slug is set once, at creation (2–20 lowercase letters and digits, starting with a letter, no hyphens; generated from the name, Acme Corp → acmecorp, with a numeric suffix on collision) and never changes — it names the org's pipelines (their organization identity) and connector prefixes: a body slug that differs is 400 ORG_SLUG_IMMUTABLE (the same slug is a no-op)",
              "orgs:manage"
            ],
            [
              "DELETE",
              "/organization/:id",
              "Soft-delete an organization (+ step-up): recovery snapshot, purgeAfter retention window, sessions cut → 202 { deletedAt, purgeAfter, snapshotId }. The window is max(ORG_DELETION_RETENTION_DAYS, SOFT_DELETE_RETENTION_DAYS) — the org must outlive the rows its cascade tombstones. At purge, platform removes its own data and hands every other service's share to its durable cascade outbox (one retried, dead-letter-alerted leg per service, written in the hard delete's own transaction). Refused (400) while it has live teams",
              "orgs:manage"
            ],
            [
              "POST",
              "/organization/:id/restore",
              "Restore a soft-deleted org inside its window (+ step-up). A parent admin may restore its own team; a team restore needs its parent live and still team-capable (409) and room in the account's pooled seats (409), and re-syncs the root's tier + entitlements. A team deleted by a platform operator (a takedown) can be restored only by the platform (403 ORG_RESTORE_PLATFORM_DELETED)",
              "org_settings:write (own org / managed team)"
            ],
            [
              "POST",
              "/organization/:id/move",
              "Reparent (+ step-up). Body `{ parentOrgId: string \\",
              "null }: a team to another eligible root (team/enterprise tier), a team out as a standalone root (null), or a root with no teams (live or pending deletion) in under a root. Refuses self-parenting, cycles, nesting two deep, an ineligible/missing destination and a no-op (400/404), a move over the destination's seat cap (409), a competing move that landed first (409 ORG_MOVE_CONFLICT — every structural check is re-asserted inside the transaction and the write is conditional on the parent this request read, so of two interleaved moves exactly one commits), and nesting a root that still has a billable subscription (409, cancel it first; 503 if billing can't confirm). Re-syncs tier, entitlements and quota seeding for the new account (a team takes the root's tier + entitlements with -1 quotas; a new root starts on the default tier, since no subscription follows it, with that tier's quota preset and no entitlements) and invalidates every session scoped to the org → { organization }` (the detail DTO with hierarchy)",
              "orgs:manage"
            ],
            [
              "PATCH",
              "/organization/:id/tier",
              "Change pricing tier (+ step-up)",
              "orgs:manage"
            ],
            [
              "GET",
              "/organization/:id/export",
              "GDPR data export (+ step-up) — a single JSON blob carrying every Postgres table and every Mongo collection the delete cascade removes (invitations, audit events, IdP config + group mappings, domains, join requests, SAML SLO sessions, members' org-scoped personal access keys (hash stripped), MFA-reset and impersonation requests, members' per-org preferences, service accounts + keys with the key hash stripped, memberships, Role assignments and Roles). The same artifact is captured as the recovery snapshot at soft-delete time; failed names any store that could not be read and truncated any that hit its cap",
              "org_settings:write"
            ],
            [
              "PATCH",
              "/organization/:id/transfer-owner",
              "Transfer ownership (+ step-up on an aal: 2 session)",
              "org_settings:write"
            ],
            [
              "GET",
              "/organization/:id/members",
              "List members",
              "— (member)"
            ],
            [
              "GET",
              "/organization/:id/members/:userId/exists",
              "Active-membership probe ({ isMember }) — internal, used by the message service to reject a per-user DM to a non-member",
              "— (service / member)"
            ],
            [
              "POST \\",
              "DELETE \\",
              "PATCH",
              "`/organization/:id/members[/bulk-add\\",
              "/:userId[/activate\\",
              "deactivate]]`",
              "Add a member (bulk-add: one user to several teams of the org's subtree at once) / remove / (de)activate a member",
              "members:manage"
            ],
            [
              "GET",
              "/organization/:id/teams",
              "List live descendant teams (soft-deleted teams are excluded here, from /:id/member/:memberId/teams and from /:id/descendants)",
              "— (member)"
            ],
            [
              "GET",
              "/organization/deleted-summary",
              "Read-only \"recently deleted\" counts for the caller's org across every service → { retentionDays: number, resources: [{ resource, status, count, capped, soonestPurgeAt }] }. resource is one of pipeline, template, plugin, compliance-rule, compliance-policy, message, dashboard, alert-rule, alert-destination, team, in that order. Each is counted through its own service's list-deleted route on the caller's token, and included only when the caller holds that route's permission (pipelines:read, templates:read, plugins:read, compliance:read ×2, messages:read, dashboards:read, observability:read ×2, org_settings:write for teams; superadmin: all) — a resource the caller cannot see, or whose source answers 401/403, is omitted. status: 'unavailable' (count 0, soonestPurgeAt null) when that source timed out (DELETED_SUMMARY_SOURCE_TIMEOUT_MS, default 3 s), failed or answered an unreadable body; the response itself never fails for one source. count stops at 500 with capped: true (\"at least\"). soonestPurgeAt (ISO or null) is the earliest purgeAfter among the counted rows, else deletedAt + retentionDays. Cache-Control: private, no-store",
              "signed in, org member; per-resource permissions as listed"
            ],
            [
              "GET",
              "/organization/:id/teams/deleted",
              "Soft-deleted teams of :id still inside their retention window → { teams: [{ orgId, orgName, deletedAt, purgeAfter, deletedByPlatform, restorable }] }, newest first. Restore with POST /organization/:teamId/restore. restorable is false for a team a platform operator deleted (a takedown) unless the viewer is a platform admin",
              "org_settings:write (admin of :id)"
            ],
            [
              "DELETE",
              "/organization/:id/teams/:teamId",
              "A parent admin soft-deletes one of its own teams (+ step-up) — the same snapshot + retention window as the sysadmin delete → 202 { deletedAt, purgeAfter, snapshotId }. 404 unless the team's direct parent is :id. The team leaves the live scope at once: its members stop counting against pooled seats and it drops out of team lists and rollups",
              "org_settings:write (admin of :id)"
            ],
            [
              "GET",
              "/organization/:id/roles",
              "List Roles (permission sets) + members. Every Role without ?limit=; with it (1–100, plus ?offset=) one page, members loaded for that page only. Always returns pagination.total",
              "— (member)"
            ],
            [
              "POST",
              "/organization/:id/roles",
              "Create a custom Role",
              "roles:manage"
            ],
            [
              "PUT \\",
              "DELETE",
              "/organization/:id/roles/:roleId",
              "Update / delete a custom Role",
              "roles:manage"
            ],
            [
              "POST \\",
              "DELETE",
              "/organization/:id/roles/:roleId/members[/:userId]",
              "Add / remove a Role member",
              "roles:manage"
            ],
            [
              "GET",
              "/organization/:id/service-accounts[/:accountId]",
              "List (or read) the org's service accounts with their roles + key metadata — never a secret",
              "service_accounts:manage"
            ],
            [
              "POST \\",
              "PATCH \\",
              "DELETE",
              "/organization/:id/service-accounts[/:accountId]",
              "Create / update (description, roles, token budget, disabled) / delete a service account. Delete removes every key with it. Re-enabling or deleting an account is refused with 403 (RL_ASSIGN_EXCEEDS_CEILING / RL_REQUIRES_SUPERADMIN) when its Roles exceed the caller's own authority; disabling is not",
              "service_accounts:manage + step-up"
            ],
            [
              "POST",
              "/organization/:id/service-accounts/:accountId/keys",
              "Issue a pb_sa_… key — returned once ({ key, accessKey }); optional ipAllowlist and scope (one capability instead of the account's Roles: reporting:ingest, registry:push, scim), max 365 days, 5 active keys per account. Refused with 403 when the account's Roles exceed the caller's own authority",
              "service_accounts:manage + step-up"
            ],
            [
              "POST",
              "/organization/:id/service-accounts/provision-key",
              "Find-or-create an account by name, issue it a key, and retire its oldest key at the 5-key cap — one step-up for all of it (pipeline-manager infra store-token). Body { accountName, description?, role?, scope?, key: { name, expiresIn } }; role (a seed bundle, e.g. pipeline_automation) is granted only to a NEW account, never to an existing one. 201 { organizationId, serviceAccount: { id, name, created }, key, accessKey: { id, expiresAt, scope }, retiredKeyIds }; 409 SA_BUILTIN_ROLE_MISSING when the org lacks that built-in Role. Audited as the same create / key-create / key-revoke events the individual routes write (details)",
              "service_accounts:manage + step-up"
            ],
            [
              "DELETE",
              "/organization/:id/service-accounts/:accountId/keys/:keyId",
              "Revoke one key — it stops working fleet-wide within 5 minutes. Deliberately not step-up gated, so a compromised key can be killed immediately",
              "service_accounts:manage"
            ],
            [
              "GET \\",
              "POST",
              "/organization/:id/idp/group-mappings",
              "List / create an IdP group → Role mapping. SSO sign-in grants the mapped Roles (and creates the membership). Refused for a google config — Google issues no group claims",
              "roles:manage (+ sso entitlement)"
            ],
            [
              "PUT \\",
              "DELETE",
              "/organization/:id/idp/group-mappings/:mappingId",
              "Update / delete a mapping. Roles it granted fall away at each member's next sign-in; Roles assigned by hand are never removed",
              "roles:manage (+ sso entitlement)"
            ],
            [
              "GET \\",
              "PUT \\",
              "PATCH \\",
              "DELETE",
              "/organization/:id/idp",
              "Read / upsert / patch / remove the org's own SSO connection — OIDC or SAML, selected by protocol. A write that leaves the selected protocol unable to sign anyone in is refused (400). The client secret is write-only; the SAML entity ID, SSO/SLO URLs, signing certificates, attribute mapping and the samlSignAuthnRequests / samlEncryptAssertions switches are returned in full (all public), with ssoRequired and the lastTest result. allowedEmailDomains must be DNS-verified domains of the org (400 IDP_DOMAIN_NOT_VERIFIED). PATCH { ssoRequired: true } needs an enabled connection, a verified domain and a successful test of the current settings (409); any connection change clears lastTest. Writes require an MFA-grade session and a step-up earned by a passkey or authenticator code",
              "org_idp:write (+ sso entitlement)"
            ],
            [
              "GET",
              "/organization/:id/idp/sp-info",
              "The values to register AT the IdP, computed from the deployment's public URL and SP keys: { sp: { entityId, acsUrl, metadataUrl, sloUrl, oidcRedirectUri, signingCertificate, encryptionCertificate } }. Available before any connection exists",
              "org_idp:write (+ sso entitlement)"
            ],
            [
              "POST",
              "/organization/:id/idp/metadata/import",
              "Parse an IdP SAML metadata document — { xml } or { url } (fetched under the SSRF guard: https, no private addresses, no redirects, 5 s, 512 KB) — into { metadata: { entityId, ssoUrl, sloUrl?, certificates, wantsSignedRequests } }. Saves nothing",
              "org_idp:write (+ sso entitlement)"
            ],
            [
              "POST",
              "/organization/:id/idp/test",
              "Start a test connection (dry run) → { url, state } for a popup. Works before the connection is enabled",
              "org_idp:write (+ sso entitlement)"
            ],
            [
              "POST",
              "/organization/:id/idp/test/complete",
              "{ state, code?, error? } → { report }: ok / reason, asserted email / name / groups, the role mappings that would apply. Creates no session, user or membership; only the admin who started the test can collect it. Recorded as lastTest and audited sso.test",
              "org_idp:write (+ sso entitlement)"
            ],
            [
              "GET \\",
              "PATCH",
              "/organization/:id/mfa-policy",
              "Read / change the org's two-factor requirement: requireMfa, a graceDays count the deadline is computed from server-side (0–90, default 14), and idpEnforcesMfa — the org's statement that its own IdP requires a second factor, which is what makes an SSO sign-in count as aal: 2. Enforced when a token is ISSUED, not per route: past the grace period a single-factor session is refused with 401 MFA_REQUIRED. The read returns both the org's own setting and what a parent org imposes (inheritedFrom + inheritedFromName, the parent's id and name, when a parent's requirement applies), plus enrolment: { members, enrolled } — how many ACTIVE members hold a passkey or a confirmed authenticator app, so an admin choosing a grace period can see how many people it would refuse (someone holding both factors counts once). Also adminActionsRequireMfa — the separate \"administrative actions require MFA\" policy (read returns adminActionsRequireMfa, adminActionsOwn, adminActionsInheritedFrom[Name]); turning it ON signs every other member of the org and its teams out so the org_admin_aal claim applies at once, while turning it off lets each token pick it up at its next refresh (sessionsRefreshed in the response). The write is step-up gated; LOOSENING anything (requirement off, admin-actions policy off, idpEnforcesMfa on) also needs an aal: 2 session (401 MFA_REQUIRED otherwise), while tightening does not. Refused (409 MFA_BOOTSTRAP_STILL_OPEN) for the system org while the bootstrap-admin exception is still open",
              "org_settings:write"
            ],
            [
              "GET \\",
              "PATCH",
              "/organization/:id/setup-guide",
              "Read / change whether an org admin has dismissed the one-time \"finish setting up your org\" guide → { dismissedAt, dismissedBy, topLevel } (ISO timestamp / user id, null while the guide is still offered; topLevel is false for a team). PATCH { dismissed: boolean }: true stamps when and by whom (idempotent — dismissing again keeps the first stamp), false clears both so the guide is offered again. A UI preference, not a control: no step-up. Audited as org.setup_guide.update",
              "org_settings:write"
            ],
            [
              "GET \\",
              "POST",
              "/organization/:id/mfa-resets",
              "Two-person MFA reset. GET lists pending (first) and recent requests for the org and its teams. POST { userId, reason } requests a reset of an active member's second factors (owner/admin; aal: 2 + step-up). 409 MFA_RESET_SELF / MFA_RESET_ALREADY_PENDING, 403 MFA_RESET_PLATFORM_ADMIN, 404 MFA_RESET_NOT_MEMBER",
              "members:manage"
            ],
            [
              "POST",
              "/organization/:id/mfa-resets/:requestId/approve",
              "Approve, { graceHours? } (1–168, default 72): removes every passkey, the authenticator app and the recovery codes, ends every session, and grants the member a per-user enrolment grace. A DIFFERENT owner/admin of the org or an ancestor, or a sysadmin (403 MFA_RESET_SECOND_PERSON_REQUIRED for the requester or the member); 410 MFA_RESET_EXPIRED after 24h. aal: 2 + second-factor step-up",
              "members:manage"
            ],
            [
              "POST",
              "/organization/:id/mfa-resets/:requestId/deny",
              "Deny (or, by its requester, withdraw), { note? }. No step-up — it only removes a pending action",
              "members:manage"
            ],
            [
              "POST",
              "/admin/users/:id/mfa-reset",
              "A sysadmin's DIRECT MFA reset, { reason, graceHours? } — the single-person path for an org with no second admin; same effect as an approved request, audited as auth.mfa.direct_reset. aal: 2 + second-factor step-up",
              "sysadmin"
            ],
            [
              "GET \\",
              "PATCH",
              "/organization/:id/impersonation-policy",
              "Read / change whether platform operators may view as this org's members (open, consent, denied) and allowSelfApproval. Returns the EFFECTIVE policy (strictest across the org and its ancestors) with the org's own setting; when a parent's stricter policy applies, inheritedFrom + inheritedFromName name it. The write is step-up gated",
              "org_impersonation:write"
            ],
            [
              "GET",
              "/admin/orgs/:orgId/kms-config",
              "Whether the org has its own per-org KMS config (configured, keyId), and whether an earlier change's connector-key re-wrap is still pending (runnerRewrapPending); the wrapped master is never returned",
              "org_kms:write + system admin"
            ],
            [
              "PUT \\",
              "DELETE",
              "/admin/orgs/:orgId/kms-config",
              "Set ({ keyId, ciphertextBase64 }) / clear the org's per-org KMS config — DELETE falls the org back to the shared master. Both re-encrypt the org's platform secrets under the incoming provider and re-wrap its connector signing keys → { configured, keyId?, …counts } (DELETE on an org with no config answers 200 { configured: false } and changes nothing). ?reencrypt=false skips only the platform-secret re-encrypt (those secrets become unreadable; the connector keys are still re-wrapped). 409 when a stored secret cannot be decrypted under the current provider, or while an earlier change's connector-key re-wrap is still pending (retry it with …/runner-keys/reencrypt first) — nothing is changed; 500 when the config was saved but the re-encrypt (or the connector-key re-wrap) failed mid-flight — audited as a failure. MFA session (aal2) + step-up by passkey or authenticator code",
              "org_kms:write + system admin"
            ],
            [
              "POST",
              "/admin/orgs/:orgId/kms-config/runner-keys/reencrypt",
              "Retry a KMS change's failed connector-signing-key re-wrap: re-wraps the org's connector keys reading them under the current config, then the outgoing config the failed change recorded, then the shared provider. Safe to repeat; 409 when no re-wrap is pending; 500 (record kept) when it fails again. MFA session (aal2) + step-up by passkey or authenticator code",
              "org_kms:write + system admin"
            ],
            [
              "POST",
              "/admin/orgs/:orgId/kms-config/test",
              "Dry-run a proposed config (the CMK exists, the platform can decrypt it, the wrapped master is well-formed). Saves nothing",
              "org_kms:write + system admin"
            ],
            [
              "GET",
              "/organization/ai-config",
              "The org's AI settings → { providers, aiEnabled, inherited }. providers[p] is the org's OWN key slot: { configured, hint?, region?, readable?, setAt?, setBy?, lastReadAt? } (readable: false = the saved key no longer decrypts, e.g. a revoked per-org KMS key — re-save it; lastReadAt is recorded at most once an hour). aiEnabled is the EFFECTIVE switch: false when the org or any parent org turned AI off. inherited (teams): { aiDisabledBy?, providers: { [p]: { fromOrgId, region? } } } — the parent's switch and the parent keys a team's AI calls use when it holds none of its own",
              "— (auth)"
            ],
            [
              "PUT",
              "/organization/ai-config",
              "Save provider keys (`provider: key \\",
              "null), regions['amazon-bedrock'], and/or aiEnabled (+ step-up). Unknown fields → 400 VALIDATION_ERROR; a key with whitespace, a control character or under 20 characters → 400 ORG_AI_KEY_INVALID; aiEnabled: true on a team whose parent has AI off → 409 ORG_AI_DISABLED_BY_PARENT. A save reaches every AI service at once (Redis orgai:v:<orgId>; without Redis, within ORG_AI_ACCESS_TTL_MS / ORG_AI_KEY_TTL_MS`)",
              "org_settings:write"
            ],
            [
              "POST",
              "/organization/ai-config/test",
              "Test a key with one minimal provider call (8s bound): { provider, apiKey?, region?, model? } — apiKey omitted tests the key the org would use (its own, else its parent's); model defaults to the provider's first catalog model; region (Amazon Bedrock) to the saved one. → 200 { ok: true, provider, model }; a malformed typed key → 400, refused exactly as saving it (ORG_AI_KEY_INVALID, or the Amazon Bedrock ABSK… rule); 422 AI_KEY_INVALID (the provider refused the key, or it cannot use the model); 502 AI_PROVIDER_UNAVAILABLE (unreachable, throttling, failing); 404 no saved key; 409 ORG_AI_KEY_UNREADABLE. The Platform model is not testable here. No step-up (nothing is stored); 10 a minute per org; audited ai.key.test",
              "org_settings:write"
            ],
            [
              "POST",
              "/invitation/send",
              "Invite one or many addresses (emails[], max 100); reports each",
              "invitations:manage"
            ],
            [
              "GET",
              "/invitation",
              "List invitations",
              "invitations:manage"
            ],
            [
              "DELETE \\",
              "POST",
              "/invitation/:invitationId[/resend]",
              "Revoke / resend an invitation",
              "invitations:manage"
            ]
          ]
        },
        {
          "type": "text",
          "content": "SCIM 2.0 (/api/scim/v2)"
        },
        {
          "type": "text",
          "content": "Base path /api/scim/v2 — driven by the customer's identity provider, not by the dashboard. Authenticated ONLY by a service-account key carrying the scim scope (Authorization: Bearer pb_sa_…); a user token is refused. No org id appears in any path: the org is the key's own. Media type application/scim+json; failures are RFC 7644 …:2.0:Error documents with a string status and, where the RFC defines one, a scimType. Rate-limited per organization in its own bucket. Full behaviour — seats, verified domains, session revocation, the post-downgrade asymmetry — in SCIM 2.0 provisioning."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/scim/v2/ServiceProviderConfig, /ResourceTypes, /Schemas",
              "Discovery documents (what a validator fetches first)"
            ],
            [
              "GET",
              "/scim/v2/Users",
              "List members. filter supports userName eq, externalId eq, active eq, emails.value eq; pages with startIndex (1-based) + count (default 100, max 200)"
            ],
            [
              "POST",
              "/scim/v2/Users",
              "Provision a member. 409 uniqueness if already a member; 400 invalidValue at an unverified email domain; 403 naming the seat limit when the account is full"
            ],
            [
              "GET \\",
              "PUT \\",
              "PATCH",
              "/scim/v2/Users/:id",
              "Read / replace / patch. active:false deactivates the membership, drops the roles the directory granted, and revokes every session immediately. userName is write-once (400 mutability)"
            ],
            [
              "DELETE",
              "/scim/v2/Users/:id",
              "Deactivate + revoke sessions (the membership row is kept). Idempotent; 204"
            ],
            [
              "GET",
              "/scim/v2/Groups[/:id]",
              "List directory groups (the group → Role mapping rows), or read one. filter: displayName eq, externalId eq"
            ],
            [
              "POST \\",
              "PUT \\",
              "PATCH",
              "/scim/v2/Groups[/:id]",
              "Create / replace / patch a group and its members. SCIM never sets a group's roles — that stays a roles:manage decision in the dashboard"
            ],
            [
              "DELETE",
              "/scim/v2/Groups/:id",
              "Remove the group; its members lose the roles it mapped to (hand-granted roles stay). 204"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The full permission catalog (pipelines:write, pipelines:publish, plugins:publish, compliance:write, billing:manage, reports:rollup, org_settings:write, …) lives in @pipeline-builder/api-core (types/permissions.ts). Custom Roles grant a subset of the org-assignable permissions (registry:* are never org-assignable and are rejected — :read/:write are system-org-only, :purge is Super-Admin-only) that is also bounded by the author's own permissions (a permission ceiling — you can't grant what you don't hold); a member's effective permissions are the union of the Roles assigned to them, and :read permissions are enforced. Managing Roles is gated by roles:manage. See Roles & Permissions for the full catalog, built-in bundles, and enforcement."
        },
        {
          "type": "text",
          "content": "Account & Sessions"
        },
        {
          "type": "text",
          "content": "Base path /api/user (and /api/auth). These are the caller's own account — no capability applies; a few writes require a step-up token (X-Step-Up-Token, from POST /auth/step-up)."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description",
            "Gate"
          ],
          "rows": [
            [
              "POST",
              "/auth/sso/discover",
              "Login-page hint: { email } → { sso: boolean, required: boolean } — does an enabled, entitled IdP serve the domain, and does its org require SSO. Deliberately reports nothing else (not the owner break-glass exemption either) — it is unauthenticated, so returning the org id or provider would make it a tenant-enumeration oracle. Answers on the DOMAIN, so an address with no account looks identical to one with; a bootstrap-admin address always answers false (SSO refuses superadmins, and hiding their password field would close both paths)",
              "— (pre-auth)"
            ],
            [
              "POST",
              "/auth/sso/start",
              "Start per-org SSO from an EMAIL: { email } → { url, state }, the same pair the by-org route returns. For the sign-in form, which knows the address and not the tenant — the serving org is resolved server-side, so discovery never has to hand out an org id. Works whether the org requires SSO or only offers it. 404 SSO_NOT_AVAILABLE when no enabled, entitled IdP serves the domain",
              "— (pre-auth)"
            ],
            [
              "POST",
              "/auth/sso/logout",
              "SP-initiated SAML single logout for the caller's OWN current session → { redirectUrl }: a signed LogoutRequest to the IdP's SLO URL when the session came from a SAML sign-in and the IdP has one, else null. Call before /auth/logout, follow after",
              "— (auth)"
            ],
            [
              "GET",
              "/auth/sso/:orgId/authorize",
              "Start per-org SSO → { url, state }. Serves both protocols: the org's protocol decides whether url is an OIDC authorization request or a SAML AuthnRequest, and the caller just redirects to it",
              "— (pre-auth; enabled + sso-entitled)"
            ],
            [
              "POST",
              "/auth/sso/:orgId/callback",
              "OIDC leg: { code, state } → the same { accessToken } + refresh cookie password login returns",
              "the IdP's code + the state"
            ],
            [
              "GET",
              "/auth/sso/:orgId/saml/metadata",
              "SAML service-provider metadata (XML) for the IdP administrator: entity ID, ACS URL (HTTP-POST), SLO URL (HTTP-Redirect + HTTP-POST), WantAssertionsSigned, AuthnRequestsSigned per the org's switch, the SP signing certificate and — only when the org enabled encrypted assertions — the encryption certificate. Works before the connection does and leaks nothing",
              "— (public)"
            ],
            [
              "GET \\",
              "POST",
              "/auth/sso/:orgId/saml/slo",
              "SAML single logout endpoint (HTTP-Redirect / HTTP-POST). A signed IdP LogoutRequest revokes that NameID's sessions in the org (in bounded batches, at most SAML_SLO_MAX_SESSIONS, 1000, per request — the rest lapse with their refresh window and the cap is recorded on the audit event) and is answered with a signed LogoutResponse; a signed LogoutResponse to ours lands the browser on sign-in. Unsigned, forged, replayed or foreign-issuer messages are refused",
              "the IdP's signature"
            ],
            [
              "POST",
              "/auth/sso/:orgId/saml/acs",
              "SAML Assertion Consumer Service — the IdP posts SAMLResponse + RelayState here. Verifies the signature, issuer, audience and validity window, refuses IdP-initiated and replayed assertions, provisions JIT membership, then redirects to /auth/sso/:orgId/saml with a one-time handoff (or an error code). Never returns tokens",
              "the assertion + the RelayState"
            ],
            [
              "POST",
              "/auth/sso/:orgId/saml/complete",
              "Redeem that handoff, { handoff } → the same { accessToken } + refresh cookie password login returns. Single-use and org-bound; the session is minted here, so it records the redeeming browser",
              "the handoff itself"
            ],
            [
              "POST",
              "/auth/password/reset-request",
              "Forgot password, { email } → always 200 with the same message, whether or not an email went out (no account enumeration). Mints a single-use link (/auth/reset-password?token=<64 hex>, AUTH_PASSWORD_RESET_TOKEN_TTL_MS, 1 h) stored only as a SHA-256; a new request supersedes the previous link. No link for an unknown address, a password-less (social/SSO-only) account, or an identity under an org's \"SSO required\" policy. Limited to 3 per address and 20 per IP per 15 min (429 RATE_LIMIT_EXCEEDED). Audited user.password.reset.request",
              "— (pre-auth)"
            ],
            [
              "POST",
              "/auth/password/reset",
              "Set a new password with the emailed token, { token, newPassword } → 200 { accessKeysRevoked }. Ends every session (tokenVersion bump + every refresh slot) and revokes every access key; the next sign-in still asks for the second factor. 400 PASSWORD_RESET_TOKEN_INVALID (unknown, expired or used), 400 PASSWORD_UNCHANGED, 400 PASSWORD_TOO_SHORT_FOR_ORG / PASSWORD_BREACHED (the link stays usable), 403 SSO_REQUIRED. Audited user.password.reset",
              "the token itself"
            ],
            [
              "POST",
              "/auth/refresh",
              "Rotate a session's token pair — a device's, or a machine credential's (until its fixed end). The browser presents the pb_refresh cookie (empty body); a CLI/machine caller posts { refreshToken }. A concurrent refresh with the immediately-previous token within 30 s gets the current pair instead of revoking the session",
              "refresh cookie or body token, + X-Pb-Client"
            ],
            [
              "POST",
              "/auth/logout",
              "End the current session's slot and clear the refresh cookie",
              "— (auth), + X-Pb-Client"
            ],
            [
              "POST",
              "/auth/switch-org",
              "Re-scope the current session to { organizationId } (same slot, same assurance). Returns { accessToken, expiresIn } only — no refresh token, no cookie change: the slot records the org and its next refresh renews there. Allowed with a membership there or admin authority inherited from a parent org — a parent admin holding team_access:open in that parent can open its teams as admin with no roster entry (see Authentication → parent-admin access). 403 otherwise; a token with no session slot (an exchanged access key, an impersonation session) answers 403 SESSION_SLOT_REQUIRED",
              "— (auth)"
            ],
            [
              "GET",
              "/user/organizations",
              "Orgs the caller can switch into: membership rows (organizationId, organizationName, slug, role, isActive, joinedAt, parentOrgId, parentOrgName, tier, childOrgCount, roleNames, requiresMfa), then one viaAncestor: true row (role: 'admin') per live team of an org they administer but aren't a member of",
              "— (auth)"
            ],
            [
              "GET",
              "/user/password-policy",
              "The minimum length a NEW password of the caller's must meet — the strictest effective policy across every org they belong to (the bar /user/change-password enforces): { minLength, maxLength }. The org's own policy endpoint needs org_settings:write; this one is for the person changing their password",
              "— (auth)"
            ],
            [
              "POST",
              "/user/generate-token",
              "Mint a stored machine credential ({ expiresIn?, scope?, permissions? }, max 365 d). From a person: opens a new machine session with that scope (or permission subset). From a machine token: renews that session in place under its stored scope, never past its fixed end. Returns { accessToken, refreshToken, expiresIn } — the refresh token is the stored credential (always in the body); the access token stays short-lived and renews through /auth/refresh. An exchanged access key or impersonation token is refused (403 SESSION_SLOT_REQUIRED)",
              "— (auth); + step-up when opening a new credential (renewal is ungated)"
            ],
            [
              "GET",
              "/user/tokens",
              "The caller's token-issuance history, newest first: { tokens: [{ id, createdAt, expiresAt, status }] } where status is active, expired, or revoked (a later sign-out-everywhere)",
              "— (auth)"
            ],
            [
              "GET",
              "/user/sessions",
              "Signed-in devices (sessions) and stored machine credentials (machineSessions), each with client summary, last IP, amr, scope, created / last-used; the caller's own session is flagged current",
              "— (auth)"
            ],
            [
              "DELETE",
              "/user/sessions/:id",
              "Revoke one session — a device is signed out, a machine credential stops renewing. The current session is refused (use logout)",
              "+ step-up"
            ],
            [
              "GET",
              "/user/export",
              "The caller's own data as one JSON download: account (no secrets), memberships with org names, access-key and passkey metadata, sessions, per-org preferences, domain-join requests, and the audit events where they are actor or target (newest 10,000; truncated when capped). Audited user.export",
              "+ step-up"
            ],
            [
              "GET",
              "/user/account/deletion",
              "What deleting the account would do: `{ canDelete, orgsDeleted: [{ orgId, name }], blockedBy: [{ orgId, name, reason: 'other-members' \\",
              "'has-teams' \\",
              "'system-org', otherMembers }] }`",
              "— (auth)"
            ],
            [
              "DELETE",
              "/user/account",
              "Delete the account. An org the caller owns and is the only member of is soft-deleted with it (recovery snapshot, purge after the retention window) and named in { orgsDeleted: [{ orgId, name, purgeAfter }] }; an owned org with any other member, or with teams, refuses 400 USER_OWNER_HAS_ORGS (transfer first). 409 RL_LAST_PRIVILEGED_MEMBER, 502 when an org's snapshot fails (nothing deleted)",
              "+ step-up"
            ],
            [
              "PATCH",
              "/user/profile",
              "Update { username?, email? } → { user }. Changing the sign-in email needs a step-up (it is where a password reset is sent) and clears isEmailVerified; the old address is emailed a notice of the change. A username edit, or re-sending the current address, needs neither",
              "— (auth); + step-up when email changes"
            ],
            [
              "POST",
              "/user/change-password",
              "{ currentPassword, newPassword } → { accessKeysRevoked }: ends every session and revokes every access key",
              "+ step-up"
            ],
            [
              "POST",
              "/user/tokens/revoke-all",
              "Sign out everywhere: bump tokenVersion, clear every slot of both kinds, revoke the user's access keys. A person's own session gets a fresh session in the response (an access-key or impersonation caller gets none)",
              "+ step-up"
            ],
            [
              "POST \\",
              "GET \\",
              "DELETE",
              "/user/keys[/:id]",
              "Create / list / revoke an access key. Create returns the raw pb_pat_… key once ({ key, accessKey }); the listing only ever shows pb_pat_…last4, plus scope, expiry, last use, where it was created, and the never-used / expiring-soon flags",
              "create: + step-up (and, under the org's \"administrative actions require MFA\" policy, an aal: 2 person — no machine credential)"
            ],
            [
              "POST",
              "/auth/key/rotate",
              "Self-rotation for unattended machines: mint a sibling pb_sa_… key on the presented key's account ({ key, name?, expiresIn? } → { key, keyId, previousKeyId, expiresAt, scope, prunedKeyIds }), inheriting its scope, IP allowlist and lifetime. The presented key stays live — retire it afterwards. Pre-auth; same gates and limiters as the exchange; pb_pat_… keys refused",
              "the key itself"
            ],
            [
              "POST",
              "/auth/key/revoke",
              "Retire a sibling key ({ key, keyId }) with the live key that replaced it → { revoked: true, alreadyRevoked }. Revoking the presented key is refused (400 SELF_REVOKE_REFUSED) so a rotator cannot destroy its own credential, and so is a sibling issued after it (403 NEWER_SIBLING_REFUSED); revoking an already-revoked key is idempotent success",
              "the key itself"
            ],
            [
              "POST",
              "/auth/token/exchange",
              "Trade an access key ({ key }) — a person's pb_pat_… or a service account's pb_sa_… — for a 5-minute token_use: api_key JWT ({ accessToken, expiresIn, keyId }). Pre-auth — the key is the credential. A service-account key additionally checks the account is enabled, its org live, the presenting address within the key's IP allowlist, and its own exchange budget. Rate-limited per key and per IP; every outcome audited, and every refusal answers the same 401",
              "the key itself"
            ],
            [
              "POST",
              "/auth/device/code",
              "Open a device authorization (RFC 8628). Body { step_up?: true }. Returns the RFC shape: { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval }. Pre-auth — the caller has no identity yet",
              "— (rate-limited per IP)"
            ],
            [
              "POST",
              "/auth/device/token",
              "The waiting device's poll, { device_code }. Answers { access_token, refresh_token, token_type, expires_in } (plus step_up_token / step_up_expires_at when the flow asked for one) once approved, else HTTP 400 with the RFC's { error }: authorization_pending, slow_down (with a widened interval), access_denied, expired_token. Single-use",
              "the device code itself"
            ],
            [
              "GET",
              "/auth/device/authorize?user_code=…",
              "What the signed-in user is being asked to approve: { request: { userCode, client, ip, requestedAt, expiresAt, stepUpRequested } } — never the device code. 404 unrecognised, 410 expired, 409 already decided",
              "— (auth, per-user limit)"
            ],
            [
              "POST",
              "/auth/device/approve",
              "Grant the waiting device a session, { userCode }. The CLI session inherits this session's org, amr, aal, auth_time and the passkey it was earned with. Only your own interactive session can approve: an access-key, scoped, permission-restricted, impersonation or machine-credential token answers 403 INTERACTIVE_SESSION_REQUIRED",
              "+ step-up"
            ],
            [
              "POST",
              "/auth/device/deny",
              "Refuse the waiting device, { userCode }. Its next poll gets access_denied",
              "— (auth)"
            ],
            [
              "POST",
              "/auth/webauthn/register/options",
              "Begin enrolling a passkey → { ceremonyId, options } (residentKey: required, userVerification: required, existing credentials in excludeCredentials)",
              "+ step-up, interactive session"
            ],
            [
              "POST",
              "/auth/webauthn/register/verify",
              "Store it: { ceremonyId, response, name } → { passkey, recoveryCodes? } — the account's recovery codes ride along, once, when this passkey is its FIRST second factor. 409 when that authenticator is already registered. Not step-up gated again — the ceremony it consumes was minted by the gated call, bound to the user and single-use",
              "— (auth), interactive session"
            ],
            [
              "GET",
              "/auth/webauthn/credentials",
              "The caller's passkeys: name, added, last used, synced flag. Never the public key",
              "— (auth)"
            ],
            [
              "PATCH",
              "/auth/webauthn/credentials/:id",
              "Relabel one, { name } (≤ 64 chars)",
              "— (auth), interactive session"
            ],
            [
              "DELETE",
              "/auth/webauthn/credentials/:id",
              "Revoke one. 409 when it is the account's only way in (no password, no linked provider, no other passkey)",
              "+ step-up, interactive session"
            ],
            [
              "POST",
              "/auth/webauthn/login/options",
              "A sign-in challenge for a discoverable credential → { ceremonyId, options }. Body `{ mode: 'autofill' \\",
              "'button' } (strict): a button challenge lives WEBAUTHN_LOGIN_BUTTON_TTL_MS (5 min), an autofill one WEBAUTHN_CHALLENGE_TTL_MS (2 min); options.timeout says which. 503 WEBAUTHN_BUSY` when the pending-ceremony store is full. Public, names no user, and has its own per-IP limiter (browser autofill asks on every page load)",
              "— (pre-auth)"
            ],
            [
              "POST",
              "/auth/webauthn/login/verify",
              "Sign in, { ceremonyId, response } → the same { accessToken } + refresh cookie password login returns. Every failure answers one opaque 401, except an SSO-enforced account, which gets the same 403 SSO_REQUIRED password login gives (the assertion already proved who the caller is)",
              "the assertion itself"
            ],
            [
              "GET",
              "/auth/totp/status",
              "Whether the caller has an authenticator app: { totp: { enabled, pending, activatedAt, lastUsedAt, recoveryCodesRemaining, recoveryCodesTotal, recoveryGeneratedAt, lockedUntil } }. Never the secret",
              "— (auth)"
            ],
            [
              "POST",
              "/auth/totp/enrol",
              "Mint a secret → { secret, otpauthUri } (SHA-1 / 6 digits / 30 s — fixed, for authenticator compatibility). The secret is returned once and stored encrypted at rest, HKDF-bound to the user. 409 when an enrolment is already active (disable first), 403 when the address is SSO-enforced — the org's IdP owns its factors",
              "+ step-up, interactive session"
            ],
            [
              "POST",
              "/auth/totp/activate",
              "Confirm it with a code, { code } → { recoveryCodes } — the account's ten recovery codes, shown once and stored only as hashes, when this is its FIRST second factor; an empty list when a passkey already minted the set. Not step-up gated again — it confirms the secret the gated call minted, and the code is the proof",
              "— (auth), interactive session"
            ],
            [
              "DELETE",
              "/auth/totp",
              "Turn it off — taking the recovery codes with it when no passkey remains. 409 when it would leave no way to sign in",
              "+ step-up, interactive session"
            ],
            [
              "GET \\",
              "POST",
              "/auth/recovery-codes",
              "The account's recovery codes — ONE set, shared by passkeys and the authenticator app. GET → { recoveryCodes: { remaining, total, generatedAt } }; POST replaces the whole set → { recoveryCodes } (every previous code stops working; 409 RECOVERY_CODES_NO_FACTOR without a second factor)",
              "POST: + step-up, interactive session"
            ],
            [
              "POST",
              "/auth/mfa/verify",
              "Second leg of a password sign-in, { challengeId, code } → the same { accessToken } + refresh cookie password login returns, with mfa added to amr. A recovery code works here too. A WRONG code does not burn the challenge (a typo must not cost a password entry); a correct one spends it, so one handle yields at most one session. Every failure answers one opaque 401 INVALID_CREDENTIALS, except an unknown or spent challenge (401 TOTP_INVALID_CHALLENGE, so the sign-in page can send the person back to the password field) and an SSO-enforced account (403 SSO_REQUIRED, as password login gives)",
              "the challenge + the code"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Access tokens carry an explicit identity — principalType, token_use, amr, aal, auth_time — which services enforce; see Authentication → Token claims."
        },
        {
          "type": "text",
          "content": "X-Pb-Client names the calling client on every request: web (the browser app) receives its refresh token as an HttpOnly cookie and never in the body, any other value keeps the JSON body flow. /auth/refresh and /auth/logout reject a request that omits the header with 403 CLIENT_TYPE_REQUIRED — it is the CSRF proof that makes the ambient cookie safe. Every session-issuing endpoint (login, OAuth/SSO callback, tokens/revoke-all) applies the same split; switch-org issues no refresh token at all (access token only), and /user/generate-token and the device-flow poll always return theirs in the body (they serve machines and CLIs, never the browser). See Authentication → Where the refresh token lives."
        },
        {
          "type": "text",
          "content": "Image Registry Service"
        },
        {
          "type": "text",
          "content": "Registry administration, under /api/admin. Every route is listed in the route index; the GC status view is described here."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/api/admin/gc/status",
              "registry:purge + MFA session (aal2), like POST /api/admin/gc (which also takes a step-up for a real, non-dry run); not audited; Cache-Control: no-store. The GC configuration and its recent runs, manual and scheduled → `{ scheduler: { enabled: boolean, intervalHours: number, maxAgeDays: number }, protectedTags: string[], lastRun: GcRun \\",
              "null, lastPreview: GcRun \\",
              "null, runs: GcRun[] }. lastRun is the newest real (non-dry) run, lastPreview the newest dry run (its candidates are the images past retention when it ran), runs the newest 20, newest first. GcRun is { id, trigger: 'manual' \\",
              "'scheduled', prefix, dryRun, maxAgeDays, startedAt, finishedAt, by: { id, email? }, reposScanned, candidates, manifestsDeleted, companionsDeleted, bytesFreed: number \\",
              "null, outcome: 'success' \\",
              "'partial' \\",
              "'failed' \\",
              "'aborted', error? }; a scheduled sweep is one run (prefix: 'org-*', by.id: 'system') summing its namespaces. bytesFreed is the drop in the namespace's storage rollup across a manual real run — references go at once, disk blobs at the registry's blob-gc — and null for dry runs, scheduled sweeps and failed measurements. The newest 50 runs are kept (Redis; per pod without it). 503 SERVICE_UNAVAILABLE` when the history cannot be read"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Common Query Parameters"
        },
        {
          "type": "table",
          "headers": [
            "Parameter",
            "Type",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "limit",
              "int",
              "10",
              "Page size (1-MAX_PAGE_LIMIT, default cap 1000)"
            ],
            [
              "offset",
              "int",
              "0",
              "Records to skip"
            ],
            [
              "sortBy",
              "string",
              "createdAt",
              "Sort field"
            ],
            [
              "sortOrder",
              "asc/desc",
              "desc",
              "Sort direction"
            ],
            [
              "visibility",
              "private/org/public",
              "—",
              "Narrow to one sharing rung (within what you can already see)"
            ],
            [
              "isActive",
              "boolean",
              "—",
              "Filter by active status"
            ],
            [
              "isDefault",
              "boolean",
              "—",
              "Filter by default status"
            ]
          ]
        }
      ],
      "anchor": "endpoints",
      "subAnchors": [
        "pipeline-service",
        "plugin-service",
        "plugin-ecosystem-publishers-and-publish-requests",
        "plugin-ecosystem-installs-and-consumption-policy",
        "plugin-security-notifications",
        "plugin-ecosystem-reviews-and-ratings",
        "plugin-ecosystem-ecosystem-console-system-org-only",
        "ask-agent-service",
        "compliance-service",
        "quota-service",
        "message-service",
        "organization-access-service",
        "scim-2-0-api-scim-v2",
        "account-sessions",
        "image-registry-service",
        "common-query-parameters"
      ]
    },
    {
      "id": "route-index",
      "title": "Route index",
      "blocks": [
        {
          "type": "text",
          "content": "Every route of every service listed below (Pipeline, Plugin, Ask Agent, Compliance, Quota, Message, Platform, Billing, Image Registry, Ops Center and Reporting), generated from the route-table snapshots each service's route-coverage test writes — so no route can be missing here, even when the tables above don't describe it yet. Requires is everything the route demands of the caller (or = any one of; + = all of). Probes (/health, /ready, /metrics, /warmup) and the internal-only routes are left out. Regenerate with npm run generate:api-reference in frontend/; a test fails when it is stale."
        },
        {
          "type": "text",
          "content": "Pipeline Service — every route"
        },
        {
          "type": "text",
          "content": "97 routes, from frontend/src/generated/route-table/pipeline.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "GET",
              "/pipeline-templates",
              "templates:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipeline-templates",
              "templates:write",
              "apiCalls",
              "pipeline_template.create"
            ],
            [
              "DELETE",
              "/pipeline-templates/:id",
              "templates:write",
              "apiCalls",
              "pipeline_template.delete"
            ],
            [
              "GET",
              "/pipeline-templates/:id",
              "templates:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/pipeline-templates/:id",
              "templates:write",
              "apiCalls",
              "pipeline_template.update"
            ],
            [
              "POST",
              "/pipeline-templates/:id/instantiate",
              "templates:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipeline-templates/:id/purge",
              "templates:write; step-up",
              "apiCalls",
              "pipeline_template.purge"
            ],
            [
              "POST",
              "/pipeline-templates/:id/restore",
              "templates:write; step-up",
              "apiCalls",
              "pipeline_template.restore"
            ],
            [
              "GET",
              "/pipeline-templates/deleted",
              "templates:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipeline-templates/plugin-check",
              "templates:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines",
              "pipelines:write",
              "apiCalls",
              "pipeline.create, pipeline.update, pipeline.remediation-upgrades.update"
            ],
            [
              "DELETE",
              "/pipelines/:id",
              "pipelines:write",
              "apiCalls",
              "pipeline.delete"
            ],
            [
              "GET",
              "/pipelines/:id",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/pipelines/:id",
              "pipelines:write",
              "apiCalls",
              "pipeline.update, pipeline.remediation-upgrades.update"
            ],
            [
              "POST",
              "/pipelines/:id/plugin-upgrades/preview",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/:id/purge",
              "pipelines:write; step-up",
              "apiCalls",
              "pipeline.purge"
            ],
            [
              "GET",
              "/pipelines/:id/remediation-upgrades",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/:id/remediation-upgrades/:upgradeId/apply",
              "pipelines:write",
              "apiCalls",
              "pipeline.plugin.upgraded"
            ],
            [
              "POST",
              "/pipelines/:id/remediation-upgrades/:upgradeId/dismiss",
              "pipelines:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/:id/restore",
              "pipelines:write; step-up",
              "apiCalls",
              "pipeline.restore"
            ],
            [
              "GET",
              "/pipelines/:id/scorecard",
              "pipelines:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/:id/scorecard/history",
              "pipelines:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/pipelines/:id/security-reports",
              "pipelines:write",
              "apiCalls",
              "pipeline.security_report.delete"
            ],
            [
              "GET",
              "/pipelines/:id/security-reports",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/:id/security-reports",
              "pipelines:write; scope reporting:ingest",
              "apiCalls",
              "pipeline.security_report.upload"
            ],
            [
              "GET",
              "/pipelines/:id/step-exemptions",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/:id/step-exemptions",
              "pipelines:write",
              "apiCalls",
              "pipeline.step_exemption.request"
            ],
            [
              "DELETE",
              "/pipelines/:id/step-exemptions/:exemptionId",
              "pipelines:write",
              "apiCalls",
              "pipeline.step_exemption.revoke"
            ],
            [
              "PUT",
              "/pipelines/:id/step-exemptions/:exemptionId/review",
              "compliance:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.step_exemption.approve, pipeline.step_exemption.reject"
            ],
            [
              "POST",
              "/pipelines/:id/template-review",
              "pipelines:write",
              "apiCalls",
              "pipeline.update"
            ],
            [
              "GET",
              "/pipelines/:pipelineId/deploy-targets",
              "pipelines:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/:pipelineId/deploys",
              "pipelines:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.deploy.request"
            ],
            [
              "GET",
              "/pipelines/:pipelineId/deploys/:requestId",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/:pipelineId/deploys/:requestId/cancel",
              "pipelines:write",
              "apiCalls",
              "pipeline.deploy.cancel"
            ],
            [
              "GET",
              "/pipelines/:pipelineId/deploys/latest",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/:pipelineId/executions",
              "pipelines:write",
              "apiCalls",
              "pipeline.execution.start"
            ],
            [
              "POST",
              "/pipelines/:pipelineId/executions/:executionId/stop",
              "pipelines:write",
              "apiCalls",
              "pipeline.execution.cancel"
            ],
            [
              "GET",
              "/pipelines/:pipelineId/register-runners",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/:pipelineId/run-requests/:requestId",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/:pipelineId/runner-link",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/:pipelineId/runner-link/refresh",
              "pipelines:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.link.refresh"
            ],
            [
              "GET",
              "/pipelines/:pipelineId/source-options",
              "pipelines:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/admin/orgs/:orgId/runner-signing-key/revoke",
              "system org; orgs:manage; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.key.system_revoke"
            ],
            [
              "GET",
              "/pipelines/admin/runner-deliveries",
              "system org; orgs:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/pipelines/admin/runner-deliveries",
              "system org; orgs:manage; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.deliveries.pause, pipeline.runner.deliveries.resume"
            ],
            [
              "GET",
              "/pipelines/admin/runner-signing-keys",
              "system org; orgs:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/admin/runners",
              "system org; orgs:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/analyze/from-url",
              "pipelines:write; feature ai_generation",
              "apiCalls",
              "pipeline.repository.analyze"
            ],
            [
              "POST",
              "/pipelines/bulk/create",
              "pipelines:write; feature bulk_operations",
              "apiCalls",
              "pipeline.create, pipeline.update, pipeline.remediation-upgrades.update"
            ],
            [
              "POST",
              "/pipelines/bulk/delete",
              "pipelines:write; feature bulk_operations",
              "apiCalls",
              "pipeline.delete"
            ],
            [
              "PUT",
              "/pipelines/bulk/update",
              "pipelines:write; feature bulk_operations",
              "apiCalls",
              "pipeline.update, pipeline.remediation-upgrades.update"
            ],
            [
              "GET",
              "/pipelines/deleted",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/deploy-targets",
              "pipelines:write",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/find",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/generate",
              "pipelines:write; feature ai_generation",
              "apiCalls",
              "pipeline.ai.generate"
            ],
            [
              "POST",
              "/pipelines/generate/from-url",
              "pipelines:write; feature ai_generation",
              "apiCalls",
              "pipeline.ai.generate, pipeline.repository.analyze"
            ],
            [
              "POST",
              "/pipelines/generate/from-url/stream",
              "pipelines:write; feature ai_generation",
              "apiCalls",
              "pipeline.ai.generate, pipeline.repository.analyze"
            ],
            [
              "POST",
              "/pipelines/generate/missing-plugins",
              "plugins:write; feature ai_generation",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/generate/stream",
              "pipelines:write; feature ai_generation",
              "apiCalls",
              "pipeline.ai.generate"
            ],
            [
              "GET",
              "/pipelines/identity",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/plugin-upgrades/apply",
              "pipelines:write",
              "apiCalls",
              "pipeline.plugin.upgraded"
            ],
            [
              "GET",
              "/pipelines/providers",
              "pipelines:read; feature ai_generation",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/registry",
              "pipelines:read; decided per request",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/registry",
              "pipeline_registry:write",
              "apiCalls",
              "pipeline.registry.register, pipeline.runner.link.refresh"
            ],
            [
              "DELETE",
              "/pipelines/registry/:id",
              "pipeline_registry:write",
              "apiCalls",
              "pipeline.registry.deregister"
            ],
            [
              "GET",
              "/pipelines/runner/deploys/:requestId/pipeline",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/pipelines/runner/deploys/:requestId/plugin-lookup",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/pipelines/runner/deploys/:requestId/progress",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/pipelines/runner/deploys/:requestId/registry",
              "no bearer token",
              "—",
              "pipeline.registry.register"
            ],
            [
              "POST",
              "/pipelines/runner/deploys/:requestId/result",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/pipelines/runner/deploys/:requestId/session",
              "no bearer token",
              "—",
              "pipeline.deploy.grant_reuse"
            ],
            [
              "GET",
              "/pipelines/runner/deploys/:requestId/step-exemptions",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/pipelines/runner/runners/:runnerId/jwks.json",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/pipelines/runners",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/runners",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.register"
            ],
            [
              "DELETE",
              "/pipelines/runners/:id",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.revoke"
            ],
            [
              "PATCH",
              "/pipelines/runners/:id",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.update"
            ],
            [
              "POST",
              "/pipelines/runners/:id/confirm-account",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.confirm-account"
            ],
            [
              "GET",
              "/pipelines/runners/:id/pipelines",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/runners/:id/test",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.test"
            ],
            [
              "GET",
              "/pipelines/runners/:id/upgrade",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/runners/:id/upgrade",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.upgrade.request"
            ],
            [
              "DELETE",
              "/pipelines/runners/default",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.default.clear"
            ],
            [
              "PUT",
              "/pipelines/runners/default",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.default.set"
            ],
            [
              "POST",
              "/pipelines/runners/signing-key",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.key.generate"
            ],
            [
              "POST",
              "/pipelines/runners/signing-key/finish",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.key.finish"
            ],
            [
              "PUT",
              "/pipelines/runners/signing-key/mode",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.key.mode"
            ],
            [
              "POST",
              "/pipelines/runners/signing-key/revoke",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.key.revoke"
            ],
            [
              "DELETE",
              "/pipelines/runners/signing-key/rotate",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.key.cancel"
            ],
            [
              "POST",
              "/pipelines/runners/signing-key/rotate",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.key.rotate"
            ],
            [
              "POST",
              "/pipelines/runners/upgrades",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "pipeline.runner.upgrade.request"
            ],
            [
              "GET",
              "/pipelines/scorecard",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/scorecard/history",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/source-options",
              "pipelines:write",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/pipelines/step-exemptions",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/pipelines/validate",
              "pipelines:write",
              "apiCalls",
              "—"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin Service — every route"
        },
        {
          "type": "text",
          "content": "183 routes, from frontend/src/generated/route-table/plugin.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "GET",
              "/logs/:requestId",
              "no bearer token; SSE build-log stream; authorized by a short-lived ?ticket= from POST /logs/ticket, not a bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/logs/ticket",
              "signed in",
              "—",
              "—"
            ],
            [
              "GET",
              "/plugins",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins",
              "plugins:write",
              "apiCalls",
              "plugin.upload"
            ],
            [
              "DELETE",
              "/plugins/:id",
              "plugins:write",
              "apiCalls",
              "plugin.delete"
            ],
            [
              "GET",
              "/plugins/:id",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/plugins/:id",
              "plugins:write",
              "apiCalls",
              "plugin.update"
            ],
            [
              "POST",
              "/plugins/:id/deprecate",
              "plugins:write",
              "apiCalls",
              "plugin.version.deprecate"
            ],
            [
              "GET",
              "/plugins/:id/findings",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/:id/purge",
              "plugins:write; step-up",
              "apiCalls",
              "plugin.purge"
            ],
            [
              "POST",
              "/plugins/:id/restore",
              "plugins:write; step-up",
              "apiCalls",
              "plugin.restore"
            ],
            [
              "GET",
              "/plugins/:id/sbom",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/:id/unyank",
              "plugins:write",
              "apiCalls",
              "plugin.version.unyank"
            ],
            [
              "POST",
              "/plugins/:id/yank",
              "plugins:write",
              "apiCalls",
              "plugin.version.yank"
            ],
            [
              "POST",
              "/plugins/bulk/delete",
              "plugins:write; feature bulk_operations",
              "apiCalls",
              "plugin.bulk.delete"
            ],
            [
              "PUT",
              "/plugins/bulk/update",
              "plugins:write; feature bulk_operations",
              "apiCalls",
              "plugin.bulk.update"
            ],
            [
              "DELETE",
              "/plugins/by-name/:name",
              "plugins:write; step-up",
              "apiCalls",
              "plugin.delete-all"
            ],
            [
              "GET",
              "/plugins/by-name/:name/delete-jobs/:jobId",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/by-name/:name/delete-preview",
              "plugins:write",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/plugins/by-name/:name/never-tidy",
              "plugins:write",
              "apiCalls",
              "plugin.tidy.kept"
            ],
            [
              "POST",
              "/plugins/by-name/:name/purge",
              "plugins:write; step-up",
              "apiCalls",
              "plugin.purge-all"
            ],
            [
              "PUT",
              "/plugins/by-name/:name/remediation-level",
              "plugins:write",
              "apiCalls",
              "plugin.remediation_level.update"
            ],
            [
              "POST",
              "/plugins/by-name/:name/restore",
              "plugins:write; step-up",
              "apiCalls",
              "plugin.restore-all"
            ],
            [
              "GET",
              "/plugins/catalog",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/deleted",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/deploy-generated",
              "plugins:write",
              "apiCalls",
              "plugin.deploy"
            ],
            [
              "GET",
              "/plugins/ecosystem/advisories",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/ecosystem/advisories",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.advisory.create"
            ],
            [
              "PATCH",
              "/plugins/ecosystem/advisories/:id",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.advisory.update"
            ],
            [
              "POST",
              "/plugins/ecosystem/advisories/:id/withdraw",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.advisory.withdraw"
            ],
            [
              "GET",
              "/plugins/ecosystem/flagged-versions",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/ecosystem/listings",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/ecosystem/listings/:id/state",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.listing.state.change, plugin.request.submit, plugin.request.approve"
            ],
            [
              "POST",
              "/plugins/ecosystem/listings/:id/versions/:version/deprecate",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.version.deprecate"
            ],
            [
              "POST",
              "/plugins/ecosystem/listings/:id/versions/:version/unyank",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.request.submit, plugin.request.approve"
            ],
            [
              "POST",
              "/plugins/ecosystem/listings/:id/versions/:version/yank",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.version.yank"
            ],
            [
              "GET",
              "/plugins/ecosystem/overview",
              "system org; plugins:moderate or publishers:verify; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/ecosystem/publishers",
              "system org; plugins:moderate or publishers:verify; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/ecosystem/publishers/:id/suspend",
              "system org; publishers:verify; MFA session (aal2); step-up",
              "apiCalls",
              "publisher.suspend"
            ],
            [
              "POST",
              "/plugins/ecosystem/publishers/:id/tier",
              "system org; publishers:verify; MFA session (aal2); step-up",
              "apiCalls",
              "publisher.tier.change, plugin.request.submit, plugin.request.approve"
            ],
            [
              "POST",
              "/plugins/ecosystem/publishers/:id/unsuspend",
              "system org; publishers:verify; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.request.submit, plugin.request.approve"
            ],
            [
              "GET",
              "/plugins/ecosystem/requests",
              "system org; plugins:moderate or publishers:verify; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/ecosystem/requests/:id",
              "system org; plugins:moderate or publishers:verify; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/ecosystem/requests/:id/approve",
              "system org; plugins:moderate or publishers:verify; MFA session (aal2)",
              "apiCalls",
              "plugin.request.approve, plugin.listing.publish, plugin.listing.update, plugin.listing.unpause, plugin.version.yank, publisher.verify.approve, publisher.tier.change, publisher.transfer.approve, publisher.profile-change.approve, plugin.advisory.publish, plugin.submission.claim"
            ],
            [
              "POST",
              "/plugins/ecosystem/requests/:id/reject",
              "system org; plugins:moderate or publishers:verify; MFA session (aal2)",
              "apiCalls",
              "plugin.request.reject, publisher.verify.reject, publisher.transfer.reject, publisher.profile-change.reject, plugin.submission.reject"
            ],
            [
              "POST",
              "/plugins/ecosystem/requests/:id/second-approve",
              "system org; plugins:moderate or publishers:verify; MFA session (aal2)",
              "apiCalls",
              "plugin.request.second-approve, plugin.listing.publish, plugin.version.unyank, publisher.unsuspend, publisher.tier.change, plugin.listing.state.change, plugin.submission.approve"
            ],
            [
              "GET",
              "/plugins/ecosystem/requests/:id/submission-sbom",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/ecosystem/requests/:id/submission-scan",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/ecosystem/reserved-names",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/plugins/ecosystem/reserved-names/:name",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "ecosystem.reserved-name.update"
            ],
            [
              "PUT",
              "/plugins/ecosystem/reserved-names/:name",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "ecosystem.reserved-name.update"
            ],
            [
              "POST",
              "/plugins/ecosystem/resign",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "registry.image.resign"
            ],
            [
              "GET",
              "/plugins/ecosystem/reviews",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/ecosystem/reviews/:id/hold",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "plugin.review.hold"
            ],
            [
              "POST",
              "/plugins/ecosystem/reviews/:id/release",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "plugin.review.release"
            ],
            [
              "POST",
              "/plugins/ecosystem/reviews/:id/remove",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.review.remove"
            ],
            [
              "POST",
              "/plugins/ecosystem/reviews/:id/remove-reply",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.review.reply.delete"
            ],
            [
              "GET",
              "/plugins/ecosystem/rules",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/ecosystem/rules",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "ecosystem.auto-approval-rule.create"
            ],
            [
              "DELETE",
              "/plugins/ecosystem/rules/:id",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "ecosystem.auto-approval-rule.delete"
            ],
            [
              "PATCH",
              "/plugins/ecosystem/rules/:id",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "ecosystem.auto-approval-rule.update"
            ],
            [
              "POST",
              "/plugins/ecosystem/rules/:id/approve-change",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "ecosystem.auto-approval-rule.update"
            ],
            [
              "GET",
              "/plugins/ecosystem/vuln-rescan",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/ecosystem/vuln-rescan/run",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.vuln.rescan.requested"
            ],
            [
              "GET",
              "/plugins/find",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/generate",
              "plugins:write; feature ai_generation",
              "apiCalls",
              "plugin.ai.generate"
            ],
            [
              "POST",
              "/plugins/generate/stream",
              "plugins:write; feature ai_generation",
              "apiCalls",
              "plugin.ai.generate"
            ],
            [
              "POST",
              "/plugins/inspect",
              "plugins:write",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/install-policy",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/plugins/install-policy",
              "plugin_installs:manage; step-up",
              "apiCalls",
              "org.plugin-install-policy.update"
            ],
            [
              "GET",
              "/plugins/installs",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/installs",
              "plugins:install",
              "apiCalls",
              "plugin.install.create, plugin.install.request"
            ],
            [
              "DELETE",
              "/plugins/installs/:id",
              "plugins:install",
              "apiCalls",
              "plugin.install.remove"
            ],
            [
              "PATCH",
              "/plugins/installs/:id",
              "plugins:install",
              "apiCalls",
              "plugin.install.upgrade"
            ],
            [
              "POST",
              "/plugins/installs/:id/approve",
              "plugin_installs:manage",
              "apiCalls",
              "plugin.install.approve"
            ],
            [
              "POST",
              "/plugins/installs/:id/change-requests",
              "plugins:install",
              "apiCalls",
              "plugin.install.change-request"
            ],
            [
              "POST",
              "/plugins/installs/:id/change-requests/approve",
              "plugin_installs:manage",
              "apiCalls",
              "plugin.install.change-approve, plugin.install.upgrade"
            ],
            [
              "POST",
              "/plugins/installs/:id/change-requests/reject",
              "plugin_installs:manage",
              "apiCalls",
              "plugin.install.change-reject"
            ],
            [
              "POST",
              "/plugins/installs/:id/deny",
              "plugin_installs:manage",
              "apiCalls",
              "plugin.install.deny"
            ],
            [
              "GET",
              "/plugins/installs/change-requests",
              "plugin_installs:manage",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/kept-setup-images",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/kept-setup-images/:id/promote",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "plugin.setup_image.promoted, plugin.setup_image.promote_refused"
            ],
            [
              "GET",
              "/plugins/listings/:publisher/:name/install-state",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/listings/:publisher/:name/review-state",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/listings/:publisher/:name/reviews",
              "plugins:read; a person (no service account or access key)",
              "apiCalls",
              "plugin.review.create"
            ],
            [
              "POST",
              "/plugins/lookup",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/pipelines/:pipelineId/exposures",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/pipelines/:pipelineId/exposures/:exposureId/triage",
              "pipelines:write",
              "apiCalls",
              "pipeline.vuln.accepted, pipeline.vuln.false_positive, pipeline.vuln.reopened"
            ],
            [
              "GET",
              "/plugins/pipelines/:pipelineId/security",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/plugin-usage",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/providers",
              "plugins:read; feature ai_generation",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/publish-requests",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/publish-requests",
              "plugins:publish or publishers:manage",
              "apiCalls",
              "plugin.request.submit, publisher.verify.request, publisher.transfer.request, plugin.advisory.create"
            ],
            [
              "POST",
              "/plugins/publish-requests/:id/transfer-response",
              "publishers:manage; step-up",
              "apiCalls",
              "publisher.transfer.accept, publisher.transfer.decline"
            ],
            [
              "POST",
              "/plugins/publish-requests/:id/withdraw",
              "plugins:publish or publishers:manage",
              "apiCalls",
              "plugin.request.withdraw"
            ],
            [
              "GET",
              "/plugins/publish-requests/draft",
              "plugins:publish",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/publisher",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/plugins/publisher",
              "publishers:manage",
              "apiCalls",
              "publisher.update"
            ],
            [
              "POST",
              "/plugins/publisher",
              "publishers:manage",
              "apiCalls",
              "publisher.create, publisher.terms.accept"
            ],
            [
              "GET",
              "/plugins/publisher/advisories",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/publisher/incoming-transfers",
              "publishers:manage",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/publisher/insights",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/publisher/listings",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/publisher/listings/:listingId/deprecate",
              "plugins:publish",
              "apiCalls",
              "plugin.version.deprecate"
            ],
            [
              "POST",
              "/plugins/publisher/listings/:listingId/pause",
              "plugins:publish",
              "apiCalls",
              "plugin.listing.pause, plugin.version.pause"
            ],
            [
              "POST",
              "/plugins/publisher/terms",
              "publishers:manage",
              "apiCalls",
              "publisher.terms.accept"
            ],
            [
              "POST",
              "/plugins/queue/:jobId/cancel",
              "decided per request",
              "apiCalls",
              "plugin.build.cancel"
            ],
            [
              "GET",
              "/plugins/queue/active",
              "decided per request",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/plugins/queue/dlq",
              "system org; plugin_queue:manage; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.dlq.purge"
            ],
            [
              "GET",
              "/plugins/queue/dlq",
              "decided per request",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/queue/dlq/:jobId/replay",
              "decided per request",
              "apiCalls",
              "plugin.dlq.replay"
            ],
            [
              "GET",
              "/plugins/queue/failed",
              "decided per request",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/plugins/queue/failed/:jobId",
              "decided per request",
              "apiCalls",
              "plugin.build.dismiss"
            ],
            [
              "POST",
              "/plugins/queue/failed/:jobId/retry",
              "decided per request",
              "apiCalls",
              "plugin.build.retry"
            ],
            [
              "GET",
              "/plugins/queue/status",
              "system org; plugin_queue:manage; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/queue/triage",
              "decided per request",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/remediation-settings",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/plugins/remediation-settings",
              "org_settings:write",
              "apiCalls",
              "plugin.remediation_settings.update"
            ],
            [
              "GET",
              "/plugins/remediations",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/remediations/:id",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/remediations/:id/approve",
              "plugins:write; step-up",
              "apiCalls",
              "plugin.remediation.approved"
            ],
            [
              "GET",
              "/plugins/remediations/:id/export",
              "system org; plugins:write",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/remediations/:id/patch",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/remediations/:id/reject",
              "plugins:write; step-up",
              "apiCalls",
              "plugin.remediation.rejected"
            ],
            [
              "POST",
              "/plugins/remediations/:id/retry",
              "plugins:write; step-up",
              "apiCalls",
              "plugin.remediation.retried, plugin.remediation.started"
            ],
            [
              "GET",
              "/plugins/retention/plan",
              "system org; plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/retention/run",
              "system org; plugins:moderate; MFA session (aal2); step-up",
              "apiCalls",
              "plugin.version.retire"
            ],
            [
              "DELETE",
              "/plugins/reviews/:id",
              "plugins:read; a person (no service account or access key)",
              "apiCalls",
              "plugin.review.delete"
            ],
            [
              "PATCH",
              "/plugins/reviews/:id",
              "plugins:read; a person (no service account or access key)",
              "apiCalls",
              "plugin.review.update"
            ],
            [
              "DELETE",
              "/plugins/reviews/:id/helpful",
              "plugins:read; a person (no service account or access key)",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/plugins/reviews/:id/helpful",
              "plugins:read; a person (no service account or access key)",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/plugins/reviews/:id/reply",
              "publishers:manage; a person (no service account or access key)",
              "apiCalls",
              "plugin.review.reply.delete"
            ],
            [
              "PUT",
              "/plugins/reviews/:id/reply",
              "publishers:manage; a person (no service account or access key)",
              "apiCalls",
              "plugin.review.reply.create, plugin.review.reply.update"
            ],
            [
              "POST",
              "/plugins/reviews/:id/report",
              "plugins:read; a person (no service account or access key)",
              "apiCalls",
              "plugin.review.report, plugin.review.hold"
            ],
            [
              "POST",
              "/plugins/runtime-check",
              "plugins:read",
              "apiCalls",
              "pipeline.runtime_check.flagged"
            ],
            [
              "GET",
              "/plugins/security-notifications",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/plugins/security-notifications",
              "org_settings:write",
              "apiCalls",
              "plugin.security_notifications.update"
            ],
            [
              "POST",
              "/plugins/security-notifications/test",
              "org_settings:write",
              "apiCalls",
              "plugin.security_notifications.test"
            ],
            [
              "GET",
              "/plugins/shadowing",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/storage",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/storage/prune",
              "plugins:write",
              "apiCalls",
              "plugin.version.prune"
            ],
            [
              "GET",
              "/plugins/tidy/preview",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/plugins/tidy/settings",
              "org_settings:write",
              "apiCalls",
              "plugin.tidy.settings.update"
            ],
            [
              "GET",
              "/plugins/tidy/summary",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/tidy/versions/:id/keep",
              "plugins:write",
              "apiCalls",
              "plugin.tidy.kept"
            ],
            [
              "GET",
              "/plugins/toolchain-fixes",
              "system org; plugins:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/toolchain-fixes/:id/approve",
              "system org; toolchain:operate; plugins:write; MFA session (aal2); step-up",
              "apiCalls",
              "toolchain.fix.approved"
            ],
            [
              "GET",
              "/plugins/toolchain-fixes/:id/export",
              "system org; plugins:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/toolchain-fixes/:id/reject",
              "system org; toolchain:operate; plugins:write; MFA session (aal2); step-up",
              "apiCalls",
              "toolchain.fix.rejected"
            ],
            [
              "GET",
              "/plugins/toolchain/affected",
              "system org; toolchain:operate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/toolchain/affected/notify",
              "system org; toolchain:operate; MFA session (aal2); step-up",
              "apiCalls",
              "toolchain.recovery.notify"
            ],
            [
              "GET",
              "/plugins/toolchain/cleanup",
              "system org; toolchain:operate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/toolchain/eligible",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/toolchain/history",
              "system org; toolchain:operate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/plugins/toolchain/org-default",
              "toolchain:manage; step-up",
              "apiCalls",
              "toolchain.org_default.clear"
            ],
            [
              "GET",
              "/plugins/toolchain/org-default",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/plugins/toolchain/org-default",
              "toolchain:manage; step-up",
              "apiCalls",
              "toolchain.org_default.set"
            ],
            [
              "GET",
              "/plugins/toolchain/org-default/history",
              "pipelines:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/toolchain/releases",
              "system org; toolchain:operate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/plugins/toolchain/releases/:v",
              "system org; toolchain:operate; MFA session (aal2); step-up",
              "apiCalls",
              "toolchain.release.delete"
            ],
            [
              "PATCH",
              "/plugins/toolchain/releases/:v",
              "system org; toolchain:operate; MFA session (aal2); step-up",
              "apiCalls",
              "toolchain.release.notes"
            ],
            [
              "GET",
              "/plugins/toolchain/releases/:v/adoption",
              "system org; toolchain:operate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/toolchain/releases/:v/canary",
              "system org; toolchain:operate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/toolchain/releases/:v/default",
              "system org; toolchain:operate; MFA session (aal2); step-up",
              "apiCalls",
              "toolchain.default.set"
            ],
            [
              "GET",
              "/plugins/toolchain/releases/:v/default-preview",
              "system org; toolchain:operate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/plugins/toolchain/releases/:v/deprecate",
              "system org; toolchain:operate; MFA session (aal2); step-up",
              "apiCalls",
              "toolchain.release.deprecate"
            ],
            [
              "PUT",
              "/plugins/toolchain/releases/:v/rollout",
              "system org; toolchain:operate; MFA session (aal2); step-up",
              "apiCalls",
              "toolchain.rollout.update"
            ],
            [
              "POST",
              "/plugins/toolchain/releases/:v/yank",
              "system org; toolchain:operate; MFA session (aal2); step-up",
              "apiCalls",
              "toolchain.release.yank, toolchain.default.restore"
            ],
            [
              "GET",
              "/plugins/vuln-waivers",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/vulnerabilities/:advisoryId",
              "plugins:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/plugins/vulnerabilities/fleet",
              "system org; platform:read or plugins:moderate; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/public/plugin-security-notifications/confirm",
              "no bearer token",
              "—",
              "plugin.security_notifications.external_email.verify"
            ],
            [
              "POST",
              "/public/plugin-submissions",
              "no bearer token",
              "—",
              "plugin.submission.create"
            ],
            [
              "GET",
              "/public/plugin-submissions/challenge",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/public/plugin-submissions/inspect",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/public/plugin-submissions/status",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/public/plugin-submissions/verify",
              "no bearer token",
              "—",
              "plugin.submission.verify"
            ],
            [
              "GET",
              "/public/plugins",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/public/plugins/:publisher/:name",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/public/plugins/:publisher/:name/reviews",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/public/plugins/:publisher/:name/versions/:version/sbom",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/public/plugins/categories",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/public/plugins/sitemap",
              "no bearer token",
              "—",
              "—"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Ask Agent Service — every route"
        },
        {
          "type": "text",
          "content": "6 routes, from frontend/src/generated/route-table/ask-agent.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "POST",
              "/ask-agent",
              "pipelines:read or plugins:read or templates:read; feature ai_generation",
              "apiCalls",
              "ask.query"
            ],
            [
              "POST",
              "/ask-agent/agent/stream",
              "pipelines:read or plugins:read or templates:read; feature ai_generation",
              "apiCalls",
              "ask.agent.turn"
            ],
            [
              "GET",
              "/ask-agent/availability",
              "pipelines:read or plugins:read or templates:read; feature ai_generation",
              "—",
              "—"
            ],
            [
              "POST",
              "/ask-agent/draft-outcome",
              "pipelines:read or plugins:read or templates:read; feature ai_generation",
              "—",
              "—"
            ],
            [
              "POST",
              "/ask-agent/feedback",
              "pipelines:read or plugins:read or templates:read",
              "apiCalls",
              "ask.feedback"
            ],
            [
              "POST",
              "/ask-agent/stream",
              "pipelines:read or plugins:read or templates:read; feature ai_generation",
              "apiCalls",
              "ask.query"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Compliance Service — every route"
        },
        {
          "type": "text",
          "content": "53 routes, from frontend/src/generated/route-table/compliance.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "GET",
              "/compliance/audit",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/compliance/exemptions",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/exemptions",
              "compliance:read",
              "apiCalls",
              "compliance.exemption.request"
            ],
            [
              "DELETE",
              "/compliance/exemptions/:id",
              "compliance:write",
              "apiCalls",
              "compliance.exemption.revoke"
            ],
            [
              "PUT",
              "/compliance/exemptions/:id/expiry",
              "compliance:write",
              "apiCalls",
              "compliance.exemption.approve"
            ],
            [
              "PUT",
              "/compliance/exemptions/:id/review",
              "compliance:write",
              "apiCalls",
              "compliance.exemption.approve, compliance.exemption.reject"
            ],
            [
              "POST",
              "/compliance/exemptions/bulk",
              "compliance:read",
              "apiCalls",
              "compliance.exemption.request"
            ],
            [
              "GET",
              "/compliance/notification-preferences",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/compliance/notification-preferences",
              "compliance:write",
              "apiCalls",
              "compliance.notification-preference.update"
            ],
            [
              "GET",
              "/compliance/policies",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/policies",
              "compliance:write",
              "apiCalls",
              "compliance.policy.create"
            ],
            [
              "DELETE",
              "/compliance/policies/:id",
              "compliance:write",
              "apiCalls",
              "compliance.policy.delete"
            ],
            [
              "GET",
              "/compliance/policies/:id",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/compliance/policies/:id",
              "compliance:write",
              "apiCalls",
              "compliance.policy.update"
            ],
            [
              "POST",
              "/compliance/policies/:id/purge",
              "compliance:write; step-up",
              "apiCalls",
              "compliance.policy.purge"
            ],
            [
              "POST",
              "/compliance/policies/:id/restore",
              "compliance:write; step-up",
              "apiCalls",
              "compliance.policy.restore"
            ],
            [
              "GET",
              "/compliance/policies/deleted",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/compliance/published-rules",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/compliance/rules",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/rules",
              "compliance:write",
              "apiCalls",
              "compliance.rule.create"
            ],
            [
              "DELETE",
              "/compliance/rules/:id",
              "compliance:write",
              "apiCalls",
              "compliance.rule.delete"
            ],
            [
              "GET",
              "/compliance/rules/:id",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/compliance/rules/:id",
              "compliance:write",
              "apiCalls",
              "compliance.rule.update"
            ],
            [
              "GET",
              "/compliance/rules/:id/history",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/rules/:id/purge",
              "compliance:write; step-up",
              "apiCalls",
              "compliance.rule.purge"
            ],
            [
              "POST",
              "/compliance/rules/:id/restore",
              "compliance:write; step-up",
              "apiCalls",
              "compliance.rule.restore"
            ],
            [
              "GET",
              "/compliance/rules/deleted",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/compliance/scan-schedules",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/scan-schedules",
              "compliance:write",
              "apiCalls",
              "compliance.scan-schedule.create"
            ],
            [
              "DELETE",
              "/compliance/scan-schedules/:id",
              "compliance:write",
              "apiCalls",
              "compliance.scan-schedule.delete"
            ],
            [
              "PUT",
              "/compliance/scan-schedules/:id",
              "compliance:write",
              "apiCalls",
              "compliance.scan-schedule.update"
            ],
            [
              "PATCH",
              "/compliance/scan-schedules/:id/active",
              "compliance:write",
              "apiCalls",
              "compliance.scan-schedule.update"
            ],
            [
              "GET",
              "/compliance/scans",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/scans",
              "compliance:write",
              "apiCalls",
              "compliance.scan.create"
            ],
            [
              "GET",
              "/compliance/scans/:id",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/scans/:id/cancel",
              "compliance:write",
              "apiCalls",
              "compliance.scan.cancel"
            ],
            [
              "GET",
              "/compliance/subscriptions",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/subscriptions",
              "compliance:read",
              "apiCalls",
              "compliance.rule.toggle"
            ],
            [
              "DELETE",
              "/compliance/subscriptions/:ruleId",
              "compliance:write",
              "apiCalls",
              "compliance.rule.toggle"
            ],
            [
              "PATCH",
              "/compliance/subscriptions/:ruleId",
              "compliance:read",
              "apiCalls",
              "compliance.rule.toggle"
            ],
            [
              "DELETE",
              "/compliance/subscriptions/:ruleId/pin",
              "compliance:write",
              "apiCalls",
              "compliance.rule.toggle"
            ],
            [
              "POST",
              "/compliance/subscriptions/:ruleId/pin",
              "compliance:write",
              "apiCalls",
              "compliance.rule.toggle"
            ],
            [
              "POST",
              "/compliance/subscriptions/bulk",
              "compliance:read",
              "apiCalls",
              "compliance.rule.toggle"
            ],
            [
              "POST",
              "/compliance/subscriptions/clone",
              "compliance:write",
              "apiCalls",
              "compliance.rule.create"
            ],
            [
              "GET",
              "/compliance/subscriptions/enforced",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/subscriptions/preview",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/subscriptions/preview/impact",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/compliance/templates",
              "compliance:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/templates/apply",
              "compliance:write",
              "apiCalls",
              "compliance.template.apply"
            ],
            [
              "POST",
              "/compliance/validate/pipeline",
              "service principal",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/validate/pipeline/dry-run",
              "compliance:read (service accounts too)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/validate/plugin",
              "service principal",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/compliance/validate/plugin/dry-run",
              "compliance:read (service accounts too)",
              "apiCalls",
              "—"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Quota Service — every route"
        },
        {
          "type": "text",
          "content": "14 routes, from frontend/src/generated/route-table/quota.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "GET",
              "/quotas",
              "quotas:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/quotas/:orgId",
              "quotas:read (service accounts too)",
              "—",
              "—"
            ],
            [
              "PUT",
              "/quotas/:orgId",
              "system org; quotas:manage; MFA session (aal2)",
              "—",
              "quota.limit.update"
            ],
            [
              "GET",
              "/quotas/:orgId/:quotaType",
              "quotas:read (service accounts too)",
              "—",
              "—"
            ],
            [
              "GET",
              "/quotas/:orgId/ai-usage",
              "quotas:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/quotas/:orgId/at-risk",
              "quotas:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/quotas/:orgId/notice-settings",
              "quotas:read",
              "—",
              "—"
            ],
            [
              "PUT",
              "/quotas/:orgId/notice-settings",
              "billing:manage",
              "—",
              "quota.notice_settings.update"
            ],
            [
              "POST",
              "/quotas/:orgId/notice-webhook-secret",
              "billing:manage",
              "—",
              "quota.notice_settings.update"
            ],
            [
              "POST",
              "/quotas/:orgId/reset",
              "system org; quotas:manage; MFA session (aal2); step-up",
              "—",
              "quota.reset"
            ],
            [
              "GET",
              "/quotas/:orgId/usage",
              "quotas:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/quotas/all",
              "system org; orgs:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "GET",
              "/quotas/at-risk",
              "system org; orgs:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "GET",
              "/quotas/storage/breakdown",
              "quotas:read",
              "—",
              "—"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Message Service — every route"
        },
        {
          "type": "text",
          "content": "46 routes, from frontend/src/generated/route-table/message.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "GET",
              "/messages",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages",
              "messages:write",
              "apiCalls",
              "message.announcement.create"
            ],
            [
              "DELETE",
              "/messages/:id",
              "messages:write",
              "apiCalls",
              "message.delete"
            ],
            [
              "GET",
              "/messages/:id",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/messages/:id",
              "messages:write",
              "apiCalls",
              "message.update"
            ],
            [
              "GET",
              "/messages/:id/attachments",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/:id/purge",
              "messages:write; step-up",
              "apiCalls",
              "message.purge"
            ],
            [
              "PUT",
              "/messages/:id/read",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/:id/reply",
              "messages:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/:id/restore",
              "messages:write; step-up",
              "apiCalls",
              "message.restore"
            ],
            [
              "GET",
              "/messages/:id/thread",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/messages/:id/thread/read",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/messages/announcements",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/attachments",
              "messages:write",
              "apiCalls",
              "message.attachment.upload"
            ],
            [
              "GET",
              "/messages/attachments/:id",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/messages/attachments/usage",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/messages/conversations",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/delete",
              "messages:write",
              "apiCalls",
              "message.delete"
            ],
            [
              "GET",
              "/messages/deleted",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/hide",
              "messages:read",
              "apiCalls",
              "message.hide"
            ],
            [
              "GET",
              "/messages/notifications",
              "no bearer token",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/notifications/ticket",
              "messages:read",
              "—",
              "—"
            ],
            [
              "POST",
              "/messages/read",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/messages/recipients/orgs",
              "messages:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/support",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/messages/support/:id/assign",
              "system org; support_cases:write; MFA session (aal2)",
              "apiCalls",
              "support.case.assign"
            ],
            [
              "GET",
              "/messages/support/:id/notes",
              "system org; support_cases:write; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/support/:id/notes",
              "system org; support_cases:write; MFA session (aal2)",
              "apiCalls",
              "support.case.note"
            ],
            [
              "DELETE",
              "/messages/support/:id/notes/:noteId",
              "system org; support_cases:write; MFA session (aal2)",
              "apiCalls",
              "support.case.note"
            ],
            [
              "POST",
              "/messages/support/:id/reply",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/messages/support/:id/satisfaction",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/messages/support/:id/severity",
              "system org; support_cases:write; MFA session (aal2)",
              "apiCalls",
              "support.case.severity"
            ],
            [
              "PATCH",
              "/messages/support/:id/status",
              "messages:read",
              "apiCalls",
              "support.case.status"
            ],
            [
              "PATCH",
              "/messages/support/:id/transfer",
              "messages:read",
              "apiCalls",
              "support.case.transfer"
            ],
            [
              "POST",
              "/messages/support/attachments",
              "messages:read",
              "apiCalls",
              "message.attachment.upload"
            ],
            [
              "PATCH",
              "/messages/support/bulk",
              "system org; support_cases:write; MFA session (aal2)",
              "apiCalls",
              "support.case.assign, support.case.status"
            ],
            [
              "GET",
              "/messages/support/canned",
              "system org; support_content:write; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/support/canned",
              "system org; support_content:write; MFA session (aal2)",
              "apiCalls",
              "support.canned.write"
            ],
            [
              "DELETE",
              "/messages/support/canned/:id",
              "system org; support_content:write; MFA session (aal2)",
              "apiCalls",
              "support.canned.write"
            ],
            [
              "PATCH",
              "/messages/support/canned/:id",
              "system org; support_content:write; MFA session (aal2)",
              "apiCalls",
              "support.canned.write"
            ],
            [
              "GET",
              "/messages/support/cases",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/messages/support/cases/export",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/messages/support/contacts",
              "messages:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/messages/support/queue",
              "system org; support_cases:write; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/messages/unhide",
              "messages:read",
              "apiCalls",
              "message.unhide"
            ],
            [
              "GET",
              "/messages/unread/count",
              "messages:read",
              "—",
              "—"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Platform Service (organizations, access, accounts and sessions) — every route"
        },
        {
          "type": "text",
          "content": "224 routes, from frontend/src/generated/route-table/platform.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "GET",
              "/admin/cascade",
              "system org; platform:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "POST",
              "/admin/cascade/:id/redrive",
              "system org; orgs:manage; MFA session (aal2); step-up",
              "—",
              "admin.cascade.redrive"
            ],
            [
              "GET",
              "/admin/console-check",
              "system org; decided per request; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "POST",
              "/admin/console-session",
              "system org; decided per request; MFA session (aal2)",
              "—",
              "admin.console.session"
            ],
            [
              "POST",
              "/admin/impersonate/:userId",
              "decided per request; MFA session (aal2); step-up",
              "—",
              "admin.impersonate.request, admin.impersonate.start"
            ],
            [
              "POST",
              "/admin/impersonate/:userId/breakglass",
              "decided per request; MFA session (aal2); step-up",
              "—",
              "admin.impersonate.breakglass, admin.impersonate.start"
            ],
            [
              "GET",
              "/admin/impersonate/requests",
              "decided per request",
              "—",
              "—"
            ],
            [
              "POST",
              "/admin/impersonate/requests/:id/decide",
              "decided per request",
              "—",
              "admin.impersonate.approve, admin.impersonate.deny"
            ],
            [
              "POST",
              "/admin/impersonate/requests/:id/redeem",
              "decided per request; MFA session (aal2); step-up",
              "—",
              "admin.impersonate.start"
            ],
            [
              "POST",
              "/admin/impersonate/requests/:id/revoke",
              "decided per request",
              "—",
              "admin.impersonate.revoke"
            ],
            [
              "GET",
              "/admin/org-idp",
              "superadmin; org_idp:write",
              "—",
              "—"
            ],
            [
              "DELETE",
              "/admin/org-idp/:orgId",
              "superadmin; org_idp:write; MFA session (aal2); step-up",
              "—",
              "admin.org-idp.delete"
            ],
            [
              "GET",
              "/admin/org-idp/:orgId",
              "superadmin; org_idp:write",
              "—",
              "—"
            ],
            [
              "PATCH",
              "/admin/org-idp/:orgId",
              "superadmin; org_idp:write; MFA session (aal2); step-up",
              "—",
              "admin.org-idp.upsert"
            ],
            [
              "PUT",
              "/admin/org-idp/:orgId",
              "superadmin; org_idp:write; MFA session (aal2); step-up",
              "—",
              "admin.org-idp.upsert"
            ],
            [
              "GET",
              "/admin/orgs/:orgId/k8s-namespace.yaml",
              "system org; platform:read; MFA session (aal2); step-up",
              "—",
              "—"
            ],
            [
              "DELETE",
              "/admin/orgs/:orgId/kms-config",
              "superadmin; org_kms:write; MFA session (aal2); step-up",
              "—",
              "admin.org.kms-config.delete"
            ],
            [
              "GET",
              "/admin/orgs/:orgId/kms-config",
              "superadmin; org_kms:write",
              "—",
              "—"
            ],
            [
              "PUT",
              "/admin/orgs/:orgId/kms-config",
              "superadmin; org_kms:write; MFA session (aal2); step-up",
              "—",
              "admin.org.kms-config.upsert"
            ],
            [
              "POST",
              "/admin/orgs/:orgId/kms-config/runner-keys/reencrypt",
              "superadmin; org_kms:write; MFA session (aal2); step-up",
              "—",
              "admin.org.kms-config.runner-keys.reencrypt"
            ],
            [
              "POST",
              "/admin/orgs/:orgId/kms-config/test",
              "superadmin; org_kms:write",
              "—",
              "—"
            ],
            [
              "GET",
              "/admin/summary",
              "system org; platform:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "DELETE",
              "/admin/users/:id/grants",
              "superadmin; MFA session (aal2); step-up",
              "—",
              "admin.superadmin.revoke"
            ],
            [
              "POST",
              "/admin/users/:id/grants",
              "superadmin; MFA session (aal2); step-up",
              "—",
              "admin.superadmin.grant"
            ],
            [
              "POST",
              "/admin/users/:id/mfa-reset",
              "superadmin; MFA session (aal2); step-up",
              "—",
              "auth.mfa.direct_reset"
            ],
            [
              "GET",
              "/audit",
              "audit:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/audit/verify",
              "audit:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/auth/device/approve",
              "step-up",
              "—",
              "device.authorize.approve"
            ],
            [
              "GET",
              "/auth/device/authorize",
              "signed in",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/device/code",
              "no bearer token",
              "—",
              "device.authorize.start"
            ],
            [
              "POST",
              "/auth/device/deny",
              "signed in",
              "—",
              "device.authorize.deny"
            ],
            [
              "POST",
              "/auth/device/token",
              "no bearer token",
              "—",
              "device.authorize.expire, user.login"
            ],
            [
              "POST",
              "/auth/key/revoke",
              "no bearer token",
              "—",
              "org.service-account.key.revoke, org.service-account.key.rotate.failed"
            ],
            [
              "POST",
              "/auth/key/rotate",
              "no bearer token",
              "—",
              "org.service-account.key.rotate, org.service-account.key.rotate.failed"
            ],
            [
              "POST",
              "/auth/login",
              "no bearer token",
              "—",
              "user.login, user.login.failed, user.password.change_required"
            ],
            [
              "POST",
              "/auth/logout",
              "signed in",
              "—",
              "user.logout"
            ],
            [
              "POST",
              "/auth/mark-email-verified",
              "signed in",
              "—",
              "user.email.verified"
            ],
            [
              "POST",
              "/auth/mfa/verify",
              "no bearer token",
              "—",
              "user.login, user.login.failed, user.password.change_required, user.mfa.recovery_used"
            ],
            [
              "POST",
              "/auth/oauth/:provider/callback",
              "no bearer token",
              "—",
              "user.login, user.login.failed"
            ],
            [
              "GET",
              "/auth/oauth/:provider/url",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/auth/oauth/providers",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/onboarding/complete",
              "signed in",
              "—",
              "user.onboarding.complete"
            ],
            [
              "GET",
              "/auth/onboarding/domain-orgs",
              "signed in",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/onboarding/join",
              "signed in",
              "—",
              "org.join.auto, org.join.request"
            ],
            [
              "DELETE",
              "/auth/onboarding/join/:orgId",
              "signed in",
              "—",
              "org.join.withdraw"
            ],
            [
              "POST",
              "/auth/password/change-required",
              "no bearer token",
              "—",
              "user.password.change, user.login"
            ],
            [
              "POST",
              "/auth/password/reset",
              "no bearer token",
              "—",
              "user.password.reset"
            ],
            [
              "POST",
              "/auth/password/reset-request",
              "no bearer token",
              "—",
              "user.password.reset.request"
            ],
            [
              "GET",
              "/auth/recovery-codes",
              "signed in",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/recovery-codes",
              "step-up",
              "—",
              "user.mfa.recovery_regenerate"
            ],
            [
              "POST",
              "/auth/refresh",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/register",
              "no bearer token",
              "—",
              "user.register, invitation.accept"
            ],
            [
              "POST",
              "/auth/send-verification",
              "signed in",
              "—",
              "—"
            ],
            [
              "GET",
              "/auth/sso/:orgId/authorize",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/sso/:orgId/callback",
              "no bearer token",
              "—",
              "user.login, user.login.failed, sso.jit.provision, sso.jit.role.change, sso.jit.refused"
            ],
            [
              "POST",
              "/auth/sso/:orgId/saml/acs",
              "no bearer token",
              "—",
              "sso.saml.refused, sso.jit.provision, sso.jit.role.change, user.login.failed"
            ],
            [
              "POST",
              "/auth/sso/:orgId/saml/complete",
              "no bearer token",
              "—",
              "user.login"
            ],
            [
              "GET",
              "/auth/sso/:orgId/saml/metadata",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/auth/sso/:orgId/saml/slo",
              "no bearer token",
              "—",
              "sso.saml.logout"
            ],
            [
              "POST",
              "/auth/sso/:orgId/saml/slo",
              "no bearer token",
              "—",
              "sso.saml.logout"
            ],
            [
              "POST",
              "/auth/sso/discover",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/sso/logout",
              "signed in",
              "—",
              "sso.saml.logout"
            ],
            [
              "POST",
              "/auth/sso/start",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/step-up",
              "signed in",
              "—",
              "user.step-up, user.login.failed"
            ],
            [
              "POST",
              "/auth/step-up/reauth",
              "signed in",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/step-up/reauth/callback",
              "signed in",
              "—",
              "user.step-up, user.login.failed"
            ],
            [
              "POST",
              "/auth/step-up/totp",
              "signed in",
              "—",
              "user.step-up, user.login.failed"
            ],
            [
              "POST",
              "/auth/step-up/webauthn/options",
              "signed in",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/step-up/webauthn/verify",
              "signed in",
              "—",
              "user.step-up, user.login.failed"
            ],
            [
              "POST",
              "/auth/switch-org",
              "signed in",
              "—",
              "org.switch"
            ],
            [
              "POST",
              "/auth/token/exchange",
              "no bearer token",
              "—",
              "user.key.exchange, user.key.exchange.failed"
            ],
            [
              "DELETE",
              "/auth/totp",
              "step-up",
              "—",
              "user.totp.disable"
            ],
            [
              "POST",
              "/auth/totp/activate",
              "signed in",
              "—",
              "user.totp.enrol, user.login.failed"
            ],
            [
              "POST",
              "/auth/totp/enrol",
              "step-up",
              "—",
              "user.totp.enrol"
            ],
            [
              "GET",
              "/auth/totp/status",
              "signed in",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/verify-email",
              "no bearer token",
              "—",
              "user.email.verified"
            ],
            [
              "GET",
              "/auth/webauthn/credentials",
              "signed in",
              "—",
              "—"
            ],
            [
              "DELETE",
              "/auth/webauthn/credentials/:id",
              "step-up",
              "—",
              "user.passkey.remove"
            ],
            [
              "PATCH",
              "/auth/webauthn/credentials/:id",
              "signed in",
              "—",
              "user.passkey.rename"
            ],
            [
              "POST",
              "/auth/webauthn/login/options",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/webauthn/login/verify",
              "no bearer token",
              "—",
              "user.login, user.login.failed"
            ],
            [
              "POST",
              "/auth/webauthn/register/options",
              "step-up",
              "—",
              "—"
            ],
            [
              "POST",
              "/auth/webauthn/register/verify",
              "signed in",
              "—",
              "user.passkey.register"
            ],
            [
              "GET",
              "/config",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/invitation",
              "invitations:manage",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/invitation/:invitationId",
              "invitations:manage",
              "apiCalls",
              "invitation.revoke"
            ],
            [
              "POST",
              "/invitation/:invitationId/resend",
              "invitations:manage",
              "apiCalls",
              "invitation.resend"
            ],
            [
              "GET",
              "/invitation/:token",
              "no bearer token",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/invitation/accept",
              "signed in",
              "apiCalls",
              "invitation.accept"
            ],
            [
              "POST",
              "/invitation/accept-oauth",
              "no bearer token",
              "apiCalls",
              "invitation.accept"
            ],
            [
              "POST",
              "/invitation/send",
              "invitations:manage",
              "apiCalls",
              "invitation.send"
            ],
            [
              "GET",
              "/organization",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization",
              "org_settings:write",
              "apiCalls",
              "org.create"
            ],
            [
              "DELETE",
              "/organization/:id",
              "system org; orgs:manage; MFA session (aal2); step-up",
              "apiCalls",
              "org.soft_delete"
            ],
            [
              "GET",
              "/organization/:id",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/organization/:id",
              "system org; orgs:manage; MFA session (aal2); step-up",
              "apiCalls",
              "org.update"
            ],
            [
              "GET",
              "/organization/:id/authenticator-policy",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/authenticator-policy",
              "org_settings:write; step-up",
              "apiCalls",
              "org.authenticator_policy.update"
            ],
            [
              "GET",
              "/organization/:id/descendants",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/organization/:id/domains",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/domains",
              "org_settings:write",
              "apiCalls",
              "org.domain.add"
            ],
            [
              "DELETE",
              "/organization/:id/domains/:domainId",
              "org_settings:write; step-up",
              "apiCalls",
              "org.domain.delete"
            ],
            [
              "PATCH",
              "/organization/:id/domains/:domainId",
              "org_settings:write; step-up",
              "apiCalls",
              "org.domain.mode"
            ],
            [
              "PATCH",
              "/organization/:id/domains/:domainId/team-sharing",
              "org_settings:write; step-up",
              "apiCalls",
              "org.domain.share"
            ],
            [
              "POST",
              "/organization/:id/domains/:domainId/verify",
              "org_settings:write",
              "apiCalls",
              "org.domain.verify"
            ],
            [
              "GET",
              "/organization/:id/export",
              "org_settings:write; step-up",
              "apiCalls",
              "admin.org.export"
            ],
            [
              "GET",
              "/organization/:id/feature-entitlements",
              "signed in",
              "—",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/identity",
              "org_settings:write",
              "apiCalls",
              "org.update"
            ],
            [
              "DELETE",
              "/organization/:id/idp",
              "org_idp:write; MFA session (aal2); step-up",
              "apiCalls",
              "admin.org-idp.delete"
            ],
            [
              "GET",
              "/organization/:id/idp",
              "org_idp:write",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/idp",
              "org_idp:write; MFA session (aal2); step-up",
              "apiCalls",
              "admin.org-idp.upsert"
            ],
            [
              "PUT",
              "/organization/:id/idp",
              "org_idp:write; MFA session (aal2); step-up",
              "apiCalls",
              "admin.org-idp.upsert"
            ],
            [
              "GET",
              "/organization/:id/idp/group-mappings",
              "roles:manage",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/idp/group-mappings",
              "roles:manage",
              "apiCalls",
              "org.idp.mapping.upsert"
            ],
            [
              "DELETE",
              "/organization/:id/idp/group-mappings/:mappingId",
              "roles:manage",
              "apiCalls",
              "org.idp.mapping.delete"
            ],
            [
              "PUT",
              "/organization/:id/idp/group-mappings/:mappingId",
              "roles:manage",
              "apiCalls",
              "org.idp.mapping.upsert"
            ],
            [
              "POST",
              "/organization/:id/idp/metadata/import",
              "org_idp:write",
              "apiCalls",
              "org.idp.metadata.import"
            ],
            [
              "GET",
              "/organization/:id/idp/sp-info",
              "org_idp:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/idp/test",
              "org_idp:write",
              "apiCalls",
              "sso.test"
            ],
            [
              "POST",
              "/organization/:id/idp/test/complete",
              "org_idp:write",
              "apiCalls",
              "sso.test"
            ],
            [
              "GET",
              "/organization/:id/impersonation-policy",
              "org_impersonation:write",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/impersonation-policy",
              "org_impersonation:write; step-up",
              "apiCalls",
              "org.impersonation_policy.update"
            ],
            [
              "GET",
              "/organization/:id/join-requests",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/organization/:id/join-requests/:reqId",
              "org_settings:write",
              "apiCalls",
              "org.join.reset"
            ],
            [
              "POST",
              "/organization/:id/join-requests/:reqId/:decision",
              "org_settings:write",
              "apiCalls",
              "org.join.approve, org.join.deny"
            ],
            [
              "GET",
              "/organization/:id/member/:memberId/teams",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/organization/:id/members",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/members",
              "members:manage",
              "apiCalls",
              "org.member.add"
            ],
            [
              "DELETE",
              "/organization/:id/members/:userId",
              "members:manage",
              "apiCalls",
              "org.member.remove"
            ],
            [
              "PATCH",
              "/organization/:id/members/:userId/activate",
              "members:manage",
              "apiCalls",
              "org.member.activate"
            ],
            [
              "PATCH",
              "/organization/:id/members/:userId/deactivate",
              "members:manage",
              "apiCalls",
              "org.member.deactivate"
            ],
            [
              "GET",
              "/organization/:id/members/:userId/exists",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/members/bulk-add",
              "members:manage",
              "apiCalls",
              "org.member.add"
            ],
            [
              "GET",
              "/organization/:id/mfa-policy",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/mfa-policy",
              "org_settings:write; step-up",
              "apiCalls",
              "org.mfa_policy.update"
            ],
            [
              "GET",
              "/organization/:id/mfa-resets",
              "members:manage",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/mfa-resets",
              "members:manage; MFA session (aal2); step-up",
              "apiCalls",
              "auth.mfa.reset_requested"
            ],
            [
              "POST",
              "/organization/:id/mfa-resets/:requestId/approve",
              "members:manage; MFA session (aal2); step-up",
              "apiCalls",
              "auth.mfa.reset_approved"
            ],
            [
              "POST",
              "/organization/:id/mfa-resets/:requestId/deny",
              "members:manage",
              "apiCalls",
              "auth.mfa.reset_denied"
            ],
            [
              "POST",
              "/organization/:id/move",
              "system org; orgs:manage; MFA session (aal2); step-up",
              "apiCalls",
              "admin.org.move"
            ],
            [
              "GET",
              "/organization/:id/parent",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/organization/:id/password-policy",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/password-policy",
              "org_settings:write; step-up",
              "apiCalls",
              "org.password_policy.update"
            ],
            [
              "GET",
              "/organization/:id/pipeline-organization",
              "service principal",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/restore",
              "org_settings:write; step-up",
              "apiCalls",
              "org.restore"
            ],
            [
              "GET",
              "/organization/:id/roles",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/roles",
              "roles:manage",
              "apiCalls",
              "org.role.create"
            ],
            [
              "DELETE",
              "/organization/:id/roles/:roleId",
              "roles:manage",
              "apiCalls",
              "org.role.delete"
            ],
            [
              "PUT",
              "/organization/:id/roles/:roleId",
              "roles:manage",
              "apiCalls",
              "org.role.update"
            ],
            [
              "POST",
              "/organization/:id/roles/:roleId/members",
              "roles:manage",
              "apiCalls",
              "org.role.member.add"
            ],
            [
              "DELETE",
              "/organization/:id/roles/:roleId/members/:userId",
              "roles:manage",
              "apiCalls",
              "org.role.member.remove"
            ],
            [
              "PUT",
              "/organization/:id/seat-limit",
              "signed in",
              "apiCalls",
              "admin.org.seatLimit.update"
            ],
            [
              "GET",
              "/organization/:id/seat-usage",
              "signed in",
              "—",
              "—"
            ],
            [
              "GET",
              "/organization/:id/service-accounts",
              "service_accounts:manage",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/service-accounts",
              "service_accounts:manage; MFA session (aal2); step-up",
              "apiCalls",
              "org.service-account.create"
            ],
            [
              "DELETE",
              "/organization/:id/service-accounts/:accountId",
              "service_accounts:manage; step-up",
              "apiCalls",
              "org.service-account.delete"
            ],
            [
              "GET",
              "/organization/:id/service-accounts/:accountId",
              "service_accounts:manage",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/service-accounts/:accountId",
              "service_accounts:manage; step-up",
              "apiCalls",
              "org.service-account.update"
            ],
            [
              "POST",
              "/organization/:id/service-accounts/:accountId/keys",
              "service_accounts:manage; MFA session (aal2); step-up",
              "apiCalls",
              "org.service-account.key.create"
            ],
            [
              "DELETE",
              "/organization/:id/service-accounts/:accountId/keys/:keyId",
              "service_accounts:manage",
              "apiCalls",
              "org.service-account.key.revoke"
            ],
            [
              "POST",
              "/organization/:id/service-accounts/provision-key",
              "service_accounts:manage; MFA session (aal2); step-up",
              "apiCalls",
              "org.service-account.create, org.service-account.key.create, org.service-account.key.revoke"
            ],
            [
              "GET",
              "/organization/:id/session-policy",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/session-policy",
              "org_settings:write; step-up",
              "apiCalls",
              "org.session_policy.update"
            ],
            [
              "GET",
              "/organization/:id/setup-guide",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/setup-guide",
              "org_settings:write",
              "apiCalls",
              "org.setup_guide.update"
            ],
            [
              "GET",
              "/organization/:id/support-contacts",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/:id/support-contacts",
              "org_settings:write",
              "apiCalls",
              "support.contact.designate"
            ],
            [
              "DELETE",
              "/organization/:id/support-contacts/:userId",
              "org_settings:write",
              "apiCalls",
              "support.contact.revoke"
            ],
            [
              "PATCH",
              "/organization/:id/support-contacts/:userId",
              "org_settings:write",
              "apiCalls",
              "support.contact.upgrade, support.contact.downgrade"
            ],
            [
              "GET",
              "/organization/:id/support-usage",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/organization/:id/teams",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/organization/:id/teams/:teamId",
              "org_settings:write; step-up",
              "apiCalls",
              "org.team.delete"
            ],
            [
              "GET",
              "/organization/:id/teams/deleted",
              "org_settings:write",
              "apiCalls",
              "—"
            ],
            [
              "PATCH",
              "/organization/:id/tier",
              "system org; orgs:manage; MFA session (aal2); step-up",
              "apiCalls",
              "admin.org.tier.update"
            ],
            [
              "PATCH",
              "/organization/:id/transfer-owner",
              "org_settings:write; MFA session (aal2); step-up",
              "apiCalls",
              "org.ownership.transfer"
            ],
            [
              "GET",
              "/organization/ai-config",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/organization/ai-config",
              "org_settings:write; step-up",
              "apiCalls",
              "admin.org.ai-config.update"
            ],
            [
              "POST",
              "/organization/ai-config/test",
              "org_settings:write",
              "apiCalls",
              "ai.key.test"
            ],
            [
              "GET",
              "/organization/deleted-summary",
              "decided per request",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/organization/names",
              "service principal",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/organizations",
              "system org; orgs:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "GET",
              "/scim/v2/Groups",
              "scope scim",
              "—",
              "—"
            ],
            [
              "POST",
              "/scim/v2/Groups",
              "scope scim",
              "—",
              "org.scim.group.create, org.scim.refused"
            ],
            [
              "DELETE",
              "/scim/v2/Groups/:id",
              "scope scim",
              "—",
              "org.scim.group.delete, org.scim.refused"
            ],
            [
              "GET",
              "/scim/v2/Groups/:id",
              "scope scim",
              "—",
              "—"
            ],
            [
              "PATCH",
              "/scim/v2/Groups/:id",
              "scope scim",
              "—",
              "org.scim.group.update, org.scim.group.members, org.scim.refused"
            ],
            [
              "PUT",
              "/scim/v2/Groups/:id",
              "scope scim",
              "—",
              "org.scim.group.update, org.scim.group.members, org.scim.refused"
            ],
            [
              "GET",
              "/scim/v2/ResourceTypes",
              "scope scim",
              "—",
              "—"
            ],
            [
              "GET",
              "/scim/v2/Schemas",
              "scope scim",
              "—",
              "—"
            ],
            [
              "GET",
              "/scim/v2/ServiceProviderConfig",
              "scope scim",
              "—",
              "—"
            ],
            [
              "GET",
              "/scim/v2/Users",
              "scope scim",
              "—",
              "—"
            ],
            [
              "POST",
              "/scim/v2/Users",
              "scope scim",
              "—",
              "org.scim.user.create, org.scim.refused"
            ],
            [
              "DELETE",
              "/scim/v2/Users/:id",
              "scope scim",
              "—",
              "org.scim.user.delete, org.scim.refused"
            ],
            [
              "GET",
              "/scim/v2/Users/:id",
              "scope scim",
              "—",
              "—"
            ],
            [
              "PATCH",
              "/scim/v2/Users/:id",
              "scope scim",
              "—",
              "org.scim.user.update, org.scim.user.activate, org.scim.user.deactivate, org.scim.refused"
            ],
            [
              "PUT",
              "/scim/v2/Users/:id",
              "scope scim",
              "—",
              "org.scim.user.update, org.scim.user.deactivate, org.scim.refused"
            ],
            [
              "DELETE",
              "/user/account",
              "step-up",
              "apiCalls",
              "user.delete, org.soft_delete"
            ],
            [
              "GET",
              "/user/account/deletion",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/user/change-password",
              "step-up",
              "apiCalls",
              "user.password.change"
            ],
            [
              "GET",
              "/user/export",
              "step-up",
              "apiCalls",
              "user.export"
            ],
            [
              "POST",
              "/user/generate-token",
              "step-up when it opens a new machine credential",
              "apiCalls",
              "user.token.create"
            ],
            [
              "GET",
              "/user/keys",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/user/keys",
              "step-up",
              "apiCalls",
              "user.key.create"
            ],
            [
              "DELETE",
              "/user/keys/:id",
              "signed in",
              "apiCalls",
              "user.key.revoke"
            ],
            [
              "DELETE",
              "/user/mfa-prompt",
              "signed in",
              "apiCalls",
              "user.mfa.prompt_restored"
            ],
            [
              "POST",
              "/user/mfa-prompt/decline",
              "signed in",
              "apiCalls",
              "user.mfa.prompt_declined"
            ],
            [
              "POST",
              "/user/mfa-prompt/snooze",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/user/organizations",
              "signed in",
              "—",
              "—"
            ],
            [
              "GET",
              "/user/password-policy",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/user/preferences",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/user/preferences",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/user/profile",
              "signed in",
              "—",
              "—"
            ],
            [
              "PATCH",
              "/user/profile",
              "step-up when it changes the sign-in email",
              "apiCalls",
              "user.profile.update"
            ],
            [
              "GET",
              "/user/sessions",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/user/sessions/:id",
              "step-up",
              "apiCalls",
              "user.session.revoke"
            ],
            [
              "GET",
              "/user/tokens",
              "signed in",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/user/tokens/revoke-all",
              "step-up",
              "apiCalls",
              "user.tokens.revoke-all"
            ],
            [
              "GET",
              "/users",
              "members:manage",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/users",
              "members:manage; MFA session (aal2) + step-up (totp or webauthn) when it creates a platform super-admin",
              "apiCalls",
              "admin.user.create"
            ],
            [
              "DELETE",
              "/users/:id",
              "members:manage; MFA session (aal2); step-up",
              "apiCalls",
              "admin.user.delete"
            ],
            [
              "GET",
              "/users/:id",
              "members:manage",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/users/:id",
              "members:manage; MFA session (aal2); step-up",
              "apiCalls",
              "admin.user.update"
            ],
            [
              "PUT",
              "/users/:id/features",
              "members:manage; MFA session (aal2); step-up",
              "apiCalls",
              "admin.user.features.update"
            ],
            [
              "POST",
              "/users/bulk-delete",
              "members:manage; MFA session (aal2); step-up",
              "apiCalls",
              "admin.user.delete"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Billing Service — every route"
        },
        {
          "type": "text",
          "content": "74 routes, from frontend/src/generated/route-table/billing.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "GET",
              "/billing/admin/campaigns",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/admin/campaigns",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.campaign.create"
            ],
            [
              "GET",
              "/billing/admin/campaigns/:id",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "PUT",
              "/billing/admin/campaigns/:id",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.campaign.update"
            ],
            [
              "POST",
              "/billing/admin/campaigns/:id/end",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.campaign.end"
            ],
            [
              "GET",
              "/billing/admin/discounts",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/admin/discounts",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.discount.generate"
            ],
            [
              "DELETE",
              "/billing/admin/discounts/:id",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.discount.revoke"
            ],
            [
              "GET",
              "/billing/admin/discounts/:id",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "PUT",
              "/billing/admin/discounts/:id",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.discount.revoke"
            ],
            [
              "POST",
              "/billing/admin/discounts/:id/apply",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.discount.apply"
            ],
            [
              "POST",
              "/billing/admin/discounts/:id/preview",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/admin/discounts/:id/token",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.discount.issue"
            ],
            [
              "GET",
              "/billing/admin/events",
              "system org; subscriptions:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/admin/offers",
              "system org; subscriptions:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/admin/offers/exclusions",
              "system org; subscriptions:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "DELETE",
              "/billing/admin/offers/exclusions/:orgId",
              "system org; subscriptions:manage; MFA session (aal2)",
              "—",
              "billing.offer.exclusion.cleared"
            ],
            [
              "PUT",
              "/billing/admin/offers/exclusions/:orgId",
              "system org; subscriptions:manage; MFA session (aal2)",
              "—",
              "billing.offer.exclusion.set"
            ],
            [
              "GET",
              "/billing/admin/offers/summary",
              "system org; subscriptions:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/admin/offers/trigger/:orgId",
              "system org; subscriptions:manage; MFA session (aal2)",
              "—",
              "billing.offer.trigger"
            ],
            [
              "POST",
              "/billing/admin/offers/withdraw",
              "system org; subscriptions:manage; MFA session (aal2)",
              "—",
              "billing.offer.withdrawn"
            ],
            [
              "POST",
              "/billing/admin/orgs/:orgId/support-incidents",
              "system org; support_cases:write; MFA session (aal2); step-up",
              "—",
              "billing.support-incident.grant"
            ],
            [
              "GET",
              "/billing/admin/promotions",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/admin/promotions",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.promotion.create"
            ],
            [
              "DELETE",
              "/billing/admin/promotions/:id",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.promotion.revoke"
            ],
            [
              "GET",
              "/billing/admin/promotions/:id",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "PUT",
              "/billing/admin/promotions/:id",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.promotion.update"
            ],
            [
              "POST",
              "/billing/admin/promotions/:id/activate",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.promotion.activate"
            ],
            [
              "POST",
              "/billing/admin/promotions/:id/grant",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "billing.promotion.grant"
            ],
            [
              "POST",
              "/billing/admin/promotions/:id/preview",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/admin/promotions/:id/spend",
              "system org; billing:operate; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/admin/subscriptions",
              "system org; subscriptions:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "PUT",
              "/billing/admin/subscriptions/:id",
              "system org; subscriptions:manage; MFA session (aal2); step-up",
              "—",
              "billing.tier.override, billing.addon.prune"
            ],
            [
              "PUT",
              "/billing/admin/subscriptions/:id/support-floor",
              "system org; subscriptions:manage; MFA session (aal2); step-up",
              "—",
              "billing.support-floor.override"
            ],
            [
              "GET",
              "/billing/admin/summary",
              "system org; subscriptions:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/bundles",
              "billing:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/charges",
              "billing:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/config",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/crossover",
              "billing:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/events",
              "billing:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/invoices",
              "billing:read",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/marketplace/claim",
              "billing:manage",
              "—",
              "billing.subscription.create"
            ],
            [
              "GET",
              "/billing/marketplace/entitlements",
              "billing:read",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/marketplace/resolve",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/marketplace/sns",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/offers",
              "billing:read",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/offers/:id/decline",
              "billing:manage",
              "—",
              "billing.offer.declined"
            ],
            [
              "POST",
              "/billing/offers/:id/dismiss",
              "billing:manage",
              "—",
              "billing.offer.dismissed"
            ],
            [
              "POST",
              "/billing/offers/unsubscribe",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/plan-preview",
              "billing:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/plans",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/plans/:planId",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/portal",
              "billing:manage",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/stripe/webhook",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/subscriptions",
              "billing:read",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/subscriptions",
              "billing:manage",
              "—",
              "billing.subscription.create"
            ],
            [
              "PUT",
              "/billing/subscriptions/:id",
              "billing:manage",
              "—",
              "billing.subscription.update, billing.addon.prune"
            ],
            [
              "POST",
              "/billing/subscriptions/:id/addons",
              "billing:manage",
              "—",
              "billing.addon.add, billing.combo.expired"
            ],
            [
              "DELETE",
              "/billing/subscriptions/:id/addons/:bundleId",
              "billing:manage",
              "—",
              "billing.addon.remove, billing.combo.expired"
            ],
            [
              "POST",
              "/billing/subscriptions/:id/addons/basket",
              "billing:manage",
              "—",
              "billing.addon.add, billing.combo.expired"
            ],
            [
              "POST",
              "/billing/subscriptions/:id/addons/preview",
              "billing:read",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/subscriptions/:id/cancel",
              "billing:manage; step-up",
              "—",
              "billing.subscription.cancel"
            ],
            [
              "POST",
              "/billing/subscriptions/:id/discounts",
              "billing:manage",
              "—",
              "billing.discount.apply"
            ],
            [
              "DELETE",
              "/billing/subscriptions/:id/discounts/:discountId",
              "billing:manage",
              "—",
              "billing.discount.remove"
            ],
            [
              "POST",
              "/billing/subscriptions/:id/discounts/preview",
              "billing:read",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/subscriptions/:id/reactivate",
              "billing:manage",
              "—",
              "billing.subscription.reactivate"
            ],
            [
              "DELETE",
              "/billing/subscriptions/by-org/:orgId",
              "system org; subscriptions:manage; MFA session (aal2); step-up",
              "—",
              "billing.subscription.delete"
            ],
            [
              "GET",
              "/billing/subscriptions/by-org/:orgId/billable",
              "system org; subscriptions:read; MFA session (aal2)",
              "—",
              "—"
            ],
            [
              "POST",
              "/billing/subscriptions/checkout",
              "billing:manage",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/summary",
              "billing:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/summary/allocation",
              "billing:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/summary/usage-by-team",
              "billing:read; feature team_usage_analytics",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/support-incidents",
              "messages:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/billing/usage",
              "billing:read",
              "—",
              "—"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Image Registry Service — every route"
        },
        {
          "type": "text",
          "content": "11 routes, from frontend/src/generated/route-table/image-registry.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "POST",
              "/api/admin/gc",
              "registry:purge; MFA session (aal2); step-up when it it runs a real sweep, not a dry run",
              "apiCalls",
              "registry.gc"
            ],
            [
              "GET",
              "/api/admin/gc/status",
              "registry:purge; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/api/admin/storage/:prefix",
              "system org; registry:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/api/images",
              "system org; registry:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/api/images/:name",
              "registry:purge; MFA session (aal2); step-up",
              "apiCalls",
              "registry.image.delete"
            ],
            [
              "GET",
              "/api/images/:name/blobs/:digest",
              "system org; registry:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/api/images/:name/manifests/:reference",
              "registry:purge; MFA session (aal2)",
              "apiCalls",
              "registry.image.delete"
            ],
            [
              "GET",
              "/api/images/:name/manifests/:reference",
              "system org; registry:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/api/images/:name/tags",
              "system org; registry:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/api/images/copy",
              "system org; registry:read + registry:write; MFA session (aal2)",
              "apiCalls",
              "registry.image.copy"
            ],
            [
              "GET",
              "/token",
              "no bearer token",
              "—",
              "—"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Ops Center Service — every route"
        },
        {
          "type": "text",
          "content": "50 routes, from frontend/src/generated/route-table/ops-center.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "GET",
              "/dashboards",
              "dashboards:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/dashboards",
              "dashboards:write",
              "apiCalls",
              "dashboard.create"
            ],
            [
              "DELETE",
              "/dashboards/:id",
              "signed in",
              "apiCalls",
              "dashboard.delete"
            ],
            [
              "GET",
              "/dashboards/:id",
              "dashboards:read",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/dashboards/:id",
              "signed in",
              "apiCalls",
              "dashboard.update"
            ],
            [
              "POST",
              "/dashboards/:id/clone",
              "dashboards:write",
              "apiCalls",
              "dashboard.clone"
            ],
            [
              "POST",
              "/dashboards/:id/purge",
              "step-up",
              "apiCalls",
              "dashboard.purge"
            ],
            [
              "POST",
              "/dashboards/:id/restore",
              "step-up",
              "apiCalls",
              "dashboard.restore"
            ],
            [
              "GET",
              "/dashboards/deleted",
              "dashboards:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/alert-destinations",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/observability/alert-destinations",
              "observability:write",
              "apiCalls",
              "alert.destination.create"
            ],
            [
              "DELETE",
              "/observability/alert-destinations/:id",
              "observability:write",
              "apiCalls",
              "alert.destination.delete"
            ],
            [
              "PUT",
              "/observability/alert-destinations/:id",
              "observability:write",
              "apiCalls",
              "alert.destination.update"
            ],
            [
              "POST",
              "/observability/alert-destinations/:id/purge",
              "observability:write; step-up",
              "apiCalls",
              "alert.destination.purge"
            ],
            [
              "POST",
              "/observability/alert-destinations/:id/restore",
              "observability:write; step-up",
              "apiCalls",
              "alert.destination.restore"
            ],
            [
              "POST",
              "/observability/alert-destinations/:id/signing-secret/rotate",
              "observability:write",
              "apiCalls",
              "alert.destination.secret.rotate"
            ],
            [
              "POST",
              "/observability/alert-destinations/:id/test",
              "observability:write",
              "apiCalls",
              "alert.destination.test"
            ],
            [
              "POST",
              "/observability/alert-destinations/:id/verify/resend",
              "observability:write",
              "apiCalls",
              "alert.destination.verify.resend"
            ],
            [
              "GET",
              "/observability/alert-destinations/all",
              "system org; platform:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/alert-destinations/deleted",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/observability/alert-destinations/verify",
              "no bearer token",
              "apiCalls",
              "alert.destination.verify"
            ],
            [
              "GET",
              "/observability/alert-rules",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/observability/alert-rules",
              "observability:write",
              "apiCalls",
              "alert.rule.create"
            ],
            [
              "DELETE",
              "/observability/alert-rules/:id",
              "observability:write",
              "apiCalls",
              "alert.rule.delete"
            ],
            [
              "PUT",
              "/observability/alert-rules/:id",
              "observability:write",
              "apiCalls",
              "alert.rule.update"
            ],
            [
              "POST",
              "/observability/alert-rules/:id/purge",
              "observability:write; step-up",
              "apiCalls",
              "alert.rule.purge"
            ],
            [
              "POST",
              "/observability/alert-rules/:id/restore",
              "observability:write; step-up",
              "apiCalls",
              "alert.rule.restore"
            ],
            [
              "GET",
              "/observability/alert-rules/deleted",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/alert-rules/materialized.yml",
              "system org; platform:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/observability/alert-webhook",
              "no bearer token",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/alerts",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/catalog",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/observability/client-vitals",
              "signed in",
              "—",
              "—"
            ],
            [
              "POST",
              "/observability/client-vitals/passkey",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/observability/logs",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/logs/context",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/logs/export",
              "logs:export",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/logs/raw",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/logs/volume",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/observability/node-disk-autoexpand",
              "no bearer token",
              "apiCalls",
              "observability.node_disk.autoexpand"
            ],
            [
              "POST",
              "/observability/oncall-ack",
              "no bearer token",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/oncall-status",
              "system org; oncall:manage; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/observability/oncall-test",
              "system org; oncall:manage; MFA session (aal2)",
              "apiCalls",
              "support.oncall.test"
            ],
            [
              "POST",
              "/observability/oncall-webhook",
              "no bearer token",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/observability/postgres-rung",
              "no bearer token",
              "apiCalls",
              "observability.postgres.rung"
            ],
            [
              "POST",
              "/observability/pvc-autoexpand",
              "no bearer token",
              "apiCalls",
              "observability.pvc.autoexpand"
            ],
            [
              "POST",
              "/observability/query/batch",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/observability/silences",
              "observability:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/observability/silences",
              "observability:write",
              "apiCalls",
              "observability.silence.create"
            ],
            [
              "DELETE",
              "/observability/silences/:id",
              "observability:write",
              "apiCalls",
              "observability.silence.delete"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Reporting Service — every route"
        },
        {
          "type": "text",
          "content": "78 routes, from frontend/src/generated/route-table/reporting.json."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Requires",
            "Meters",
            "Audit action"
          ],
          "rows": [
            [
              "POST",
              "/public/report-recipients/unsubscribe",
              "no bearer token",
              "—",
              "reporting.report.recipient.unsubscribed"
            ],
            [
              "POST",
              "/public/report-recipients/verify",
              "no bearer token",
              "—",
              "reporting.report.recipient.verified"
            ],
            [
              "GET",
              "/public/reports/:token",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/public/reports/:token/pdf",
              "no bearer token",
              "—",
              "—"
            ],
            [
              "GET",
              "/reports/benchmark/teams",
              "reports:read; reports:rollup; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/delivery/calendar",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/delivery/runners",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/deployments/:executionId/outcome",
              "pipelines:write; feature advanced_reporting",
              "apiCalls",
              "reporting.deployment.outcome"
            ],
            [
              "POST",
              "/reports/events",
              "scope reporting:ingest",
              "apiCalls",
              "reporting.ingest.batch, reporting.ingest.rejected"
            ],
            [
              "GET",
              "/reports/events/last-deploy-commit",
              "scope reporting:ingest",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/action-failures",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/build-health",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/count",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/dora",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/dora/trend",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/duration",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/environments",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/error-patterns",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/errors",
              "system org; reports:read; orgs:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/flaky-stages",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/flaky-stages/trend",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/list",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/stage-bottlenecks",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/stage-failures",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/execution/stream",
              "no bearer token",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/execution/stream/ticket",
              "reports:read",
              "—",
              "—"
            ],
            [
              "GET",
              "/reports/execution/success-rate",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/flow/approvals",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/flow/queue",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/flow/queue/trend",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/incidents",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/incidents",
              "scope reporting:ingest",
              "apiCalls",
              "reporting.incident.record, reporting.ingest.batch"
            ],
            [
              "POST",
              "/reports/incidents/alertmanager",
              "scope reporting:ingest",
              "apiCalls",
              "reporting.incident.record, reporting.ingest.batch"
            ],
            [
              "POST",
              "/reports/incidents/test",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/ingest-health",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/ingest-health",
              "scope reporting:ingest",
              "apiCalls",
              "reporting.ingest.batch"
            ],
            [
              "GET",
              "/reports/insights",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/plugins/build-duration",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/plugins/build-failures",
              "system org; reports:read; orgs:read; MFA session (aal2)",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/plugins/build-success-rate",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/plugins/distribution",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/plugins/runtime-duration",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/plugins/runtime-success-rate",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/plugins/summary",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/plugins/versions",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/retention",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/security/compliance-trend",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/security/vulnerabilities",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/settings/incidents",
              "reports:read; feature advanced_reporting",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/reports/settings/incidents",
              "reports:read; org_settings:write; feature advanced_reporting",
              "apiCalls",
              "reporting.settings.update"
            ],
            [
              "GET",
              "/reports/stakeholder-preview",
              "reports:read",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/stakeholder-preview",
              "reports:write",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/stakeholder/definitions",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/stakeholder/definitions",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.definition.create"
            ],
            [
              "DELETE",
              "/reports/stakeholder/definitions/:id",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.definition.delete"
            ],
            [
              "GET",
              "/reports/stakeholder/definitions/:id",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/reports/stakeholder/definitions/:id",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.definition.update"
            ],
            [
              "GET",
              "/reports/stakeholder/definitions/:id/runs",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/stakeholder/definitions/:id/runs",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.run.compose"
            ],
            [
              "POST",
              "/reports/stakeholder/definitions/:id/transfer",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.ownership.transfer"
            ],
            [
              "GET",
              "/reports/stakeholder/delivery-status",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "DELETE",
              "/reports/stakeholder/links/:id",
              "reports:publish; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.link.revoked"
            ],
            [
              "GET",
              "/reports/stakeholder/policy",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "PUT",
              "/reports/stakeholder/policy",
              "org_settings:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.policy.update, reporting.report.link.revoked"
            ],
            [
              "GET",
              "/reports/stakeholder/recipients",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/stakeholder/recipients",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.recipient.added"
            ],
            [
              "DELETE",
              "/reports/stakeholder/recipients/:id",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.recipient.removed"
            ],
            [
              "POST",
              "/reports/stakeholder/recipients/:id/resend",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.recipient.resend"
            ],
            [
              "GET",
              "/reports/stakeholder/runs/:id",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/stakeholder/runs/:id/digest",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "GET",
              "/reports/stakeholder/runs/:id/links",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/stakeholder/runs/:id/links",
              "reports:publish; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.link.created"
            ],
            [
              "PUT",
              "/reports/stakeholder/runs/:id/notes",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.run.notes"
            ],
            [
              "GET",
              "/reports/stakeholder/runs/:id/pdf",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ],
            [
              "POST",
              "/reports/stakeholder/runs/:id/publish",
              "reports:publish; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.published, reporting.report.republished"
            ],
            [
              "POST",
              "/reports/stakeholder/runs/:id/redeliver",
              "reports:publish; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.redelivered"
            ],
            [
              "POST",
              "/reports/stakeholder/runs/:id/summary",
              "reports:write; feature stakeholder_reports",
              "apiCalls",
              "reporting.report.run.summary"
            ],
            [
              "GET",
              "/reports/stakeholder/usage",
              "reports:read; feature stakeholder_reports",
              "apiCalls",
              "—"
            ]
          ]
        }
      ],
      "anchor": "route-index",
      "subAnchors": [
        "pipeline-service-every-route",
        "plugin-service-every-route",
        "ask-agent-service-every-route",
        "compliance-service-every-route",
        "quota-service-every-route",
        "message-service-every-route",
        "platform-service-organizations-access-accounts-and-sessions-every-route",
        "billing-service-every-route",
        "image-registry-service-every-route",
        "ops-center-service-every-route",
        "reporting-service-every-route"
      ]
    },
    {
      "id": "examples",
      "title": "Examples",
      "blocks": [
        {
          "type": "text",
          "content": "Plugins"
        },
        {
          "type": "text",
          "content": "Upload:"
        },
        {
          "type": "code",
          "content": "curl -X POST https://localhost:8443/api/plugins \\\n  -H \"Authorization: Bearer $TOKEN\" \\\n  -F \"plugin=@./my-plugin.zip\" \\\n  -F \"visibility=private\"",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "List / Find:"
        },
        {
          "type": "code",
          "content": "curl \"https://localhost:8443/api/plugins?name=node-build&limit=10\" \\\n  -H \"Authorization: Bearer $TOKEN\"\n\ncurl \"https://localhost:8443/api/plugins/find?name=node-build&version=1.0.0\" \\\n  -H \"Authorization: Bearer $TOKEN\"",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Update:"
        },
        {
          "type": "code",
          "content": "curl -X PUT \"https://localhost:8443/api/plugins/<id>\" \\\n  -H \"Authorization: Bearer $TOKEN\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\"summary\": \"Scans images for CVEs.\", \"homepageUrl\": \"https://trivy.dev\", \"isDefault\": true}'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Delete:"
        },
        {
          "type": "code",
          "content": "curl -X DELETE \"https://localhost:8443/api/plugins/<id>\" \\\n  -H \"Authorization: Bearer $TOKEN\"",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Pipelines"
        },
        {
          "type": "text",
          "content": "Create:"
        },
        {
          "type": "code",
          "content": "curl -X POST https://localhost:8443/api/pipelines \\\n  -H \"Authorization: Bearer $TOKEN\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\n    \"project\": \"my-app\",\n    \"organization\": \"my-org\",\n    \"pipelineName\": \"my-app-pipeline\",\n    \"visibility\": \"private\",\n    \"props\": {\n      \"project\": \"my-app\",\n      \"organization\": \"my-org\",\n      \"synth\": {\n        \"source\": {\n          \"type\": \"github\",\n          \"options\": { \"repo\": \"my-org/my-app\", \"branch\": \"main\" }\n        },\n        \"plugin\": { \"name\": \"cdk-synth\" }\n      }\n    }\n  }'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "List / Find:"
        },
        {
          "type": "code",
          "content": "curl \"https://localhost:8443/api/pipelines?project=my-app&limit=10\" \\\n  -H \"Authorization: Bearer $TOKEN\"\n\ncurl \"https://localhost:8443/api/pipelines/find?project=my-app&organization=my-org\" \\\n  -H \"Authorization: Bearer $TOKEN\"",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "AI Generation"
        },
        {
          "type": "text",
          "content": "Generate pipeline:"
        },
        {
          "type": "code",
          "content": "curl -X POST https://localhost:8443/api/pipelines/generate \\\n  -H \"Authorization: Bearer $TOKEN\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\n    \"prompt\": \"Build a Node.js app from GitHub, run tests, and deploy with CDK\",\n    \"provider\": \"anthropic\",\n    \"model\": \"claude-sonnet-5-5\"\n  }'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Generate + deploy plugin:"
        },
        {
          "type": "text",
          "content": "Before generating, the service looks up the closest existing plugins the caller can already see (up to 5, matched on name, keywords, category and description; deprecated and yanked versions are skipped). The model is told not to duplicate them. The response returns them as similarPlugins: [{ id, name, version, category, summary, keywords }], and on the stream they arrive in the done event's data. This is only a hint: if the lookup fails, generation still runs and similarPlugins is []."
        },
        {
          "type": "text",
          "content": "The model is told to follow the catalog's Dockerfile rules: FROM a plugin-<eco>-base image, downloads only through fetch-verified with pinned digests, no pipe-to-shell installers, and a final USER 1000:1000. The generated Dockerfile is then checked with the same static lint as pipeline-manager plugin validate --lint, and the response (and the stream's done event) carries dockerfileViolations: string[]: every rule it breaks, empty when it complies. Review and fix them before deploying."
        },
        {
          "type": "code",
          "content": "# Step 1: Generate\ncurl -X POST https://localhost:8443/api/plugins/generate \\\n  -H \"Authorization: Bearer $TOKEN\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\n    \"prompt\": \"A Node.js 20 build plugin that runs npm ci, npm test, and npm run build\",\n    \"provider\": \"anthropic\",\n    \"model\": \"claude-sonnet-5-5\"\n  }'\n\n# Step 2: Deploy (review/edit the generated output, then submit)\ncurl -X POST https://localhost:8443/api/plugins/deploy-generated \\\n  -H \"Authorization: Bearer $TOKEN\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\n    \"name\": \"nodejs-build\",\n    \"version\": \"1.0.0\",\n    \"commands\": [\"npm run build\"],\n    \"installCommands\": [\"npm ci\"],\n    \"dockerfile\": \"FROM plugin-node-base:1.0\\nWORKDIR /app\\nUSER 1000:1000\\n\"\n  }'",
          "language": "bash"
        }
      ],
      "anchor": "plugins",
      "subAnchors": [
        "pipelines",
        "ai-generation"
      ]
    },
    {
      "id": "response-format",
      "title": "Response Format",
      "blocks": [
        {
          "type": "text",
          "content": "All API responses follow a consistent format:"
        },
        {
          "type": "text",
          "content": "Success:"
        },
        {
          "type": "code",
          "content": "{\n  \"success\": true,\n  \"statusCode\": 200,\n  \"data\": { ... }\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Paginated: list endpoints return their items under a named key (pipelines, plugins, registry, etc.) alongside a pagination object, both inside data. total is omitted when the route doesn't count, and a cursor-paged route adds nextCursor:"
        },
        {
          "type": "code",
          "content": "{\n  \"success\": true,\n  \"statusCode\": 200,\n  \"data\": {\n    \"pipelines\": [ ... ],\n    \"pagination\": {\n      \"total\": 42,\n      \"limit\": 10,\n      \"offset\": 0,\n      \"hasMore\": true\n    }\n  }\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Error: the error code and message are returned at the top level (not nested), with an optional details field:"
        },
        {
          "type": "code",
          "content": "{\n  \"success\": false,\n  \"statusCode\": 404,\n  \"code\": \"NOT_FOUND\",\n  \"message\": \"Pipeline not found\"\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "An unexpected failure answers 500 INTERNAL_ERROR with details.requestId to quote when reporting it; the underlying message is never returned. See Error Handling for how codes map to statuses."
        }
      ],
      "anchor": "response-format"
    },
    {
      "id": "reporting-endpoints",
      "title": "Reporting Endpoints",
      "blocks": [
        {
          "type": "text",
          "content": "Pipeline execution and plugin build analytics. Time ranges default to the last 30 days; either from or to alone narrows the range (the other side takes its default). A date-only bound (YYYY-MM-DD) is that day's midnight in the request's tz (UTC when tz is absent or unusable), so a dashboard sends the day after its last day as to; a full timestamp is used as-is. See AWS Deployment -- Report API Endpoints for the full endpoint list with query parameters."
        },
        {
          "type": "table",
          "headers": [
            "Method",
            "Endpoint",
            "Description"
          ],
          "rows": [
            [
              "GET",
              "/reports/execution/count",
              "Execution count per pipeline with status breakdown"
            ],
            [
              "GET",
              "/reports/execution/success-rate",
              "Pass/fail rate over time (interval; optional tz IANA name and weekStart monday\\",
              "sunday bucket it like the stakeholder report — invalid → 400)"
            ],
            [
              "GET",
              "/reports/execution/duration",
              "Avg/min/max/p95 execution duration"
            ],
            [
              "GET",
              "/reports/execution/stage-failures",
              "Stage failure heatmap — failures over terminal stage outcomes (lifecycle rows such as STARTED / IN_PROGRESS are not attempts)"
            ],
            [
              "GET",
              "/reports/execution/stage-bottlenecks",
              "Slowest stages per pipeline"
            ],
            [
              "GET",
              "/reports/execution/errors",
              "Error categorization (top N) across every org — the platform operator's view. Cross-org error TEXT, so the system-org-only orgs:read (plus aal2) on top of reports:read; no includeDescendants, and the retention floor does not apply"
            ],
            [
              "GET",
              "/reports/execution/dora",
              "Per-environment DORA metrics (headline production) with performance-level bands: deploy-basis frequency, measured lead time (commit→deploy; unknown when unresolved — no proxy), two-class change-failure rate, production median time to restore (meanTimeToRestore), coverage; a band on fewer than 5 observations is insufficient with its n (reports:read + advanced_reporting feature — included in Business and Enterprise, or the Advanced Reporting add-on; from, to, includeDescendants needs reports:rollup; optional pipelineId, environment). See DORA Metrics"
            ],
            [
              "GET",
              "/reports/execution/dora/trend",
              "DORA deployment-frequency + two-class change-failure trend (failed, postDeployFailures, total sum to the headline) bucketed by interval, optional tz / weekStart (same gates/scoping as /dora)"
            ],
            [
              "GET",
              "/reports/execution/build-health",
              "Per-pipeline build health — per-stage success rate + p50/p90/p99 timing (reports:read; not advanced_reporting — standard on every tier; pipelineId, from, to)"
            ],
            [
              "POST",
              "/reports/deployments/:executionId/outcome",
              "Mark a successful production deploy as failed/restored (feeds post-deploy CFR + median time to restore, measured from the failed marker); pipelines:write + advanced_reporting"
            ],
            [
              "POST",
              "/reports/incidents",
              "Ingest a production incident {incidentId, environment, openedAt, resolvedAt?, severity} from your monitoring → automated post-deploy CFR/MTTR. Machine reporting:ingest scope, idempotent on (org, incidentId). See Incident Webhook"
            ],
            [
              "POST",
              "/reports/ingest-health",
              "The ingestion Lambda's delivery-health heartbeat {forwarded, refused, dropped, lastEventAt} — refused counts events the ingest refused (400/413/422) and the Lambda dropped, which never reach the DLQ that dropped measures; the Lambda posts it even when every event of a batch was refused. Machine reporting:ingest scope"
            ],
            [
              "GET",
              "/reports/ingest-health",
              "Read that heartbeat back — {health, now}, where health is null when the deployment has never reported ingestion (not the same as stale) and now is the server clock. Drives the Reports freshness strip, which separates \"no deploys in range\" from \"nothing has reached the ingest pipeline since X\". User-facing: org-scoped, reports:read (not the reporting:ingest scope, and not advanced_reporting — it applies to the execution reports every tier sees)"
            ],
            [
              "GET",
              "/reports/retention",
              "The org's effective retention, read-only — { retention: { eventRetentionDays, doraRetentionDays, eventMaxRangeDays, doraMaxRangeDays } } (-1 = unlimited; *MaxRangeDays is the horizon clamped to the 730-day report ceiling). Drives the Reports date-range cap. reports:read only (not advanced_reporting — the Retention Pack is sold to every tier)"
            ],
            [
              "GET",
              "/reports/stakeholder/usage",
              "Stakeholder-report storage for the caller's org, read-only: { definitions, runs, snapshotBytes, activeShareLinks, oldestRunAt } — live (not deleted) definitions; every stored run, including a deleted definition's runs until that definition is purged; sum(pg_column_size(snapshot)) over those runs (stored bytes); share links not revoked and not expired; the oldest stored run's created_at (ISO-8601, or null). Cache-Control: private, no-store. reports:read + feature stakeholder_reports"
            ],
            [
              "POST",
              "/reports/stakeholder/definitions",
              "Create a stakeholder report definition; the caller owns it. Body { name, template, cadence, scope, sections?, timezone?, weekStart?, recipients?, autoSend?, aiProvider? }, validated by api-core's reportDefinitionBody (the schema Ask's propose_report drafts against): template weekly_delivery \\",
              "monthly_health \\",
              "quarterly_review; cadence weekly \\",
              "monthly \\",
              "quarterly; scope `{ kind: 'org' \\",
              "'projects' \\",
              "'rollup', projects? } (a projects scope names 1-50 projects); sections 1-24 report-catalog section ids (omitted → the template's own); timezone a valid IANA name (omitted → the org policy's default, then UTC); weekStart monday` \\",
              "sunday (omitted → the org policy's default, then monday); recipients up to 50 ids from the org's distribution list (an unknown id → 400); autoSend (true needs reports:publish); aiProvider a provider the org saved a key for, or null (another → 400). Unknown keys, ownerId included, are refused with 400. X-PB-Proposed-By: ask-agent with the draft's signed X-PB-Proposal-Token adds proposedBy and proposalId to the audit row; the header without a valid token → 400 PROPOSAL_UNVERIFIED (expired → 400 PROPOSAL_EXPIRED), any other value → 400. reports:write (+ reports:rollup for a rollup) + feature stakeholder_reports"
            ],
            [
              "PUT",
              "/reports/stakeholder/definitions/:id",
              "Edit a stakeholder report definition. Body: any of the create body's fields plus isActive (false pauses, true resumes and clears the pause reason), validated by api-core's reportDefinitionUpdateRequest (reportDefinitionPatch — the schema Ask's propose_report_edit drafts against — plus expectedUpdatedAt). Only the fields sent change; a new template without sections resets the sections to the template's own. expectedUpdatedAt (optional, ISO-8601 with offset): the definition's updatedAt as the editor read it. The write lands only if the definition is unchanged since, compared at millisecond precision inside the update itself; otherwise 412 PRECONDITION_FAILED (details: { expectedUpdatedAt, currentUpdatedAt }) and nothing is written. Omitted → last write wins. The response's definition.updatedAt is the stored value, the token for the next edit; a scheduled run does not change it. Unknown keys, ownerId included, are refused with 400. X-PB-Proposed-By: ask-agent with the draft's signed X-PB-Proposal-Token adds proposedBy and proposalId to the audit row; the header without a valid token → 400 PROPOSAL_UNVERIFIED (expired → 400 PROPOSAL_EXPIRED), any other value → 400. reports:write (+ reports:rollup when it sets a rollup scope, + reports:publish when it turns on auto-send or changes an auto-sending report's recipients) + feature stakeholder_reports"
            ],
            [
              "GET",
              "/reports/plugins/summary",
              "Plugin inventory stats"
            ],
            [
              "GET",
              "/reports/plugins/build-success-rate",
              "Docker build success rate over time (optional tz / weekStart, as /reports/execution/success-rate)"
            ],
            [
              "GET",
              "/reports/plugins/build-duration",
              "Build time per plugin"
            ],
            [
              "GET",
              "/reports/plugins/build-failures",
              "Build failure reasons (top N) across every org — the platform operator's view. Cross-org failure TEXT, so the system-org-only orgs:read (plus aal2) on top of reports:read; no includeDescendants"
            ],
            [
              "GET",
              "/reports/plugins/runtime-success-rate",
              "Runtime success rate per plugin version, from pipeline runs"
            ],
            [
              "GET",
              "/reports/plugins/runtime-duration",
              "Runtime p50/p95 duration per plugin version"
            ]
          ]
        }
      ],
      "anchor": "reporting-endpoints"
    }
  ],
  "sourceDoc": "docs/api-reference.md"
};
