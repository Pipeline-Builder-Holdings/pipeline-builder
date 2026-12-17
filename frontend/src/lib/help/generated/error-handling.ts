// GENERATED FROM docs/error-handling.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: cc30d261444ae5002a5af1e15011e85774b1511494ef5c80c1c948ed82575d50
// SPDX-License-Identifier: Apache-2.0
import { TriangleAlert } from 'lucide-react';
import type { HelpTopic } from '../types';

export const errorHandlingTopic: HelpTopic = {
  "icon": TriangleAlert,
  "id": "error-handling",
  "title": "Error Handling",
  "description": "The error-to-HTTP convention and the typed AppError catalog",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "How a failure inside the codebase becomes an HTTP response: throw a typed AppError."
        }
      ],
      "anchor": "error-handling"
    },
    {
      "id": "highlights",
      "title": "Highlights",
      "blocks": [
        {
          "type": "list",
          "items": [
            "One rule. Throw a typed error class from @pipeline-builder/api-core. A central layer turns it into a response — no per-controller mapping table.",
            "Status and code travel with the error, so renaming a message can never silently change a status, and the same failure maps identically everywhere it is thrown.",
            "A bare new Error() is a bug. It lands as a generic 500.",
            "Background paths are the exception. Webhooks, crons and promotion grants catch and log instead of throwing — there is no response to translate to.",
            "The plugin ecosystem adds narrow codes so a client can react without parsing prose, with the specifics in details."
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
          "content": "Every expected, user-facing failure in service and handler code is expressed as a thrown error object that already knows its own HTTP status and machine-readable code. A single translation layer converts it to the wire format."
        },
        {
          "type": "text",
          "content": "This is for anyone writing service or route code in this repo. If you are instead consuming the API and want to know what a given code means, the code tables below — pipeline naming, pipeline source and repository, AI generation, plugin ecosystem, authentication, general, template, submission, plugin security fix, billing and account connector — and Plugin Installing are the reference you want."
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
            "Code throws a typed error. throw new NotFoundError('Plan not found') — not a status, not a response object, just the error.",
            "The error carries its own contract. Each class in packages/api-core/src/errors/app-errors.ts fixes an HTTP status and a stable code string.",
            "A central layer translates it. withRoute (packages/api-server/src/api/route-wrapper.ts) catches the throw; the status and code come off the error, the message becomes the body, and details is passed through when set. No controller needs a lookup table.",
            "The client reacts to code, not to the message. Messages are for humans and may be reworded; code is the stable contract."
          ]
        },
        {
          "type": "text",
          "content": "Every error body has the same shape (sendError in packages/api-core/src/utils/response.ts):"
        },
        {
          "type": "code",
          "content": "{ \"success\": false, \"statusCode\": 409, \"message\": \"…\", \"code\": \"CONFLICT\", \"details\": { } }",
          "language": "json"
        },
        {
          "type": "text",
          "content": "A thrown value that is not an AppError becomes 500 INTERNAL_ERROR with the message Internal server error and details.requestId — the raw message is never echoed, since a database error carries SQL and bound parameters. The one exception is Postgres 22P02 (a value that could not be cast, such as a malformed UUID path parameter), which answers 400 VALIDATION_ERROR \"Invalid identifier or value format\"."
        },
        {
          "type": "text",
          "content": "The typed classes"
        },
        {
          "type": "table",
          "headers": [
            "Class",
            "Status",
            "code"
          ],
          "rows": [
            [
              "NotFoundError",
              "404",
              "NOT_FOUND"
            ],
            [
              "ForbiddenError",
              "403",
              "INSUFFICIENT_PERMISSIONS"
            ],
            [
              "ValidationError",
              "400",
              "VALIDATION_ERROR"
            ],
            [
              "ConflictError",
              "409",
              "CONFLICT, or a narrower 409 code passed as the second argument (with optional details)"
            ],
            [
              "ConcurrencyConflictError",
              "412",
              "PRECONDITION_FAILED — an optimistic-concurrency write lost; details carries expectedUpdatedAt / currentUpdatedAt. System org: replacing a toolchain release's canary set (PUT /plugins/toolchain/releases/:v/rollout, body { orgIds, expectedOrgIds }) when the stored set is not expectedOrgIds — another operator changed it; nothing is written and details.currentOrgIds holds the set as it is now"
            ],
            [
              "AIDisabledError",
              "403",
              "AI_DISABLED — the organization switched AI features off"
            ],
            [
              "AIOutputInvalidError",
              "502",
              "AI_OUTPUT_INVALID — the AI model answered, but not with a usable result (see AI generation codes)"
            ],
            [
              "AIConfigurationError",
              "503 (default)",
              "SERVICE_UNAVAILABLE (default) — an AI request can't be served as asked (the org's own provider key won't load, nothing is configured); it never falls back to another key or provider"
            ],
            [
              "AIProviderRequiredError",
              "409",
              "AI_PROVIDER_REQUIRED — the request named no provider while the Platform model is disabled or outside its window (details.resumesAt when scheduled off)"
            ],
            [
              "PlatformModelScheduledOffError",
              "503",
              "PLATFORM_MODEL_SCHEDULED_OFF — the request named the Platform model outside its window (details.resumesAt)"
            ],
            [
              "AskDisabledError",
              "503",
              "ASK_DISABLED — Ask takes no question on this deployment: it was turned off (ASK_AGENT_ENABLED=false on ask-agent), or there is no Platform model, the only model Ask answers with"
            ],
            [
              "AskScheduledOffError",
              "503",
              "ASK_SCHEDULED_OFF — a question reached Ask outside its own schedule window or the Platform model's (details.resumesAt)"
            ],
            [
              "AppError (base)",
              "explicit",
              "explicit"
            ]
          ]
        },
        {
          "type": "text",
          "content": "AppError is the escape hatch for a one-off (status, code, message, details?). Every code has a default status in ErrorCodeStatus (packages/api-core/src/types/error-codes.ts); the subclasses take their status from there."
        },
        {
          "type": "code",
          "content": "import { NotFoundError, ConflictError } from '@pipeline-builder/api-core';\n\nconst plan = await Plan.findById(id);\nif (!plan) throw new NotFoundError('Plan not found');         // → 404 NOT_FOUND\nif (existing) throw new ConflictError('Alias already taken');  // → 409 CONFLICT",
          "language": "ts"
        }
      ],
      "anchor": "how-it-works",
      "subAnchors": [
        "the-typed-classes"
      ]
    },
    {
      "id": "applying-the-convention",
      "title": "Applying the convention",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Pick the closest typed class for the failure you are reporting. Reach for AppError directly only when no subclass fits.",
            "Throw it, don't return it. The translation layer only sees thrown errors.",
            "Never throw a bare new Error('...') for a user-facing failure — it becomes an opaque 500. If you need to write the response yourself, call sendError in the route instead.",
            "Wrap fail-soft background paths in try/catch and log or emit a metric. A webhook handler, cron or promotion grant has no request to answer, so a throw there just loses the failure.",
            "Attach machine-readable specifics to details when the caller needs to act on them (which gates failed, which findings blocked a build) rather than burying them in the message."
          ]
        }
      ],
      "anchor": "applying-the-convention"
    },
    {
      "id": "pipeline-naming-codes",
      "title": "Pipeline naming codes",
      "blocks": [
        {
          "type": "text",
          "content": "A pipeline's names come from its project and its organization identity (see Pipeline naming); these refusals say which rule a write broke."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PIPELINE_ORGANIZATION_MISMATCH",
              "400",
              "A create (or template instantiate) named an organization other than the caller's org identity, or an update one other than the pipeline's stored one. details.expected is the identity; omit organization to get it"
            ],
            [
              "PIPELINE_NAME_INVALID",
              "400",
              "The project (its resolved value) holds a character outside letters, digits, -, _, ., or is too long for the 100-character CodePipeline name; or an explicit pipelineName is not a CodePipeline name. details.field, details.maxLength"
            ],
            [
              "PIPELINE_PROJECT_IMMUTABLE",
              "400",
              "An update changed the pipeline's project (case aside): it is fixed at create"
            ],
            [
              "PIPELINE_IDENTITY_FROZEN",
              "409",
              "A write would change the CodePipeline or stack name of a pipeline already registered as deployed, or being deployed through an account connector — a second stack would be deployed and the first orphaned. details.current, details.next, details.lock (registered \\",
              "deploying)"
            ],
            [
              "PIPELINE_PROJECT_COLLISION",
              "409",
              "A create's project maps to the same slot as an existing pipeline's different project (spring-boot vs spring_boot). details.existingProject"
            ],
            [
              "PIPELINE_ALREADY_EXISTS",
              "409",
              "A create (without ?upsert=true) into a slot that already holds a pipeline. The message is written for a person (open that pipeline, or use another project name); details.pipelineId, details.pipelineName, details.normalized ({ project, organization }). POST /pipelines/validate reports the same as a name-stage warning carrying details.code and details.pipelineId"
            ],
            [
              "ORG_SLUG_IMMUTABLE",
              "400",
              "An organization update tried to change its slug, which is set once at creation"
            ]
          ]
        }
      ],
      "anchor": "pipeline-naming-codes"
    },
    {
      "id": "pipeline-source-and-repository-codes",
      "title": "Pipeline source and repository codes",
      "blocks": [
        {
          "type": "text",
          "content": "Why a pipeline's source can't deploy, and why Generate from Git couldn't read a repository."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PIPELINE_SOURCE_INVALID",
              "400",
              "A create, update or bulk write whose props.synth.source cannot deploy: missing, an unknown type, missing the option its type needs (repo, bucketName, repositoryName), an unknown trigger, or a codestar source without a valid AWS CodeConnections connectionArn (arn:aws:codeconnections:<region>:<account>:connection/<id>, or the legacy codestar-connections form). details.field names the path. POST /pipelines/validate reports it as a source-stage problem next to the other problems"
            ],
            [
              "PIPELINE_OPERATIONS_INVALID",
              "400",
              "A create, update or bulk write whose operations metadata would fail the deploy or be silently ignored: an invalid schedule (rate(...), or a six-field AWS cron(...) with ? in day-of-month or day-of-week), a malformed aws:cdk:encryption:kmskeyarn or aws:cdk:notifications:topic:arn, an aws:cdk:operations:artifactretentiondays that is not a whole number of at least 1, or aws:cdk:operations:variables that is malformed JSON, has an invalid or duplicate name, or declares more than 50 variables. details.errors lists each one (key, message). A {{ … }} value is checked at synth instead, which fails with the same code. POST /pipelines/validate reports it as an operations-stage problem; an unknown notification event name is an operations warning"
            ],
            [
              "PIPELINE_LIMIT_EXCEEDED",
              "400",
              "A pipeline has more than 45 stages, or a stage more than 50 steps (CodePipeline allows 50 of each, and the builder adds its own Source, Build, UpdatePipeline and Assets stages). Synth checks the built pipeline too, asset actions included, and fails with the same code naming the stage"
            ],
            [
              "REPOSITORY_NOT_ACCESSIBLE",
              "400",
              "A from-URL generation or analysis (/pipelines/generate/from-url[/stream], /pipelines/analyze/from-url) where the Git provider answered 401, 403 or 404 for the repository (a used-up request limit — 429, or GitHub's 403 with x-ratelimit-remaining: 0 — is REPOSITORY_RATE_LIMITED instead): it is private (no token, or a token that cannot read it) or does not exist. On the stream it is the error event's code. On github.com, read without repoRead, details.storedToken says whether the org's stored GitHub token could read it through an account connector ({ available: true }, or { available: false, reason })"
            ],
            [
              "REPOSITORY_MOVED",
              "400",
              "A from-URL generation or analysis where the Git provider answered the repository's metadata read with a redirect: the repository was renamed or moved. The message says to use its current URL. Redirects are never followed. On the stream it is the error event's code"
            ],
            [
              "REPOSITORY_RATE_LIMITED",
              "429",
              "A from-URL generation or analysis where the Git provider's limit on repository reads is used up (a 429, or GitHub's 403 with x-ratelimit-remaining: 0) — the provider's limit, not the platform's own (RATE_LIMIT_EXCEEDED). details.resetAt (ISO time) when the provider said when it resets; on github.com, read without repoRead, the same details.storedToken as REPOSITORY_NOT_ACCESSIBLE. A token raises the limit. On the stream it is the error event's code"
            ],
            [
              "REPOSITORY_STORED_TOKEN_UNAVAILABLE",
              "409",
              "A from-URL generation or analysis asked to read with the org's stored GitHub token (repoRead: 'stored_token') that can't: details.reason is no_runner, runner_choice_required (several account connectors could, and none was named or is the one last deployed through), runner_unreachable, team_deploys_not_shared (no account connector can read with it), or token_missing (no github-token secret for the owner or the org in the connector's region). Before the stream starts it is the HTTP answer, after it the error event's code"
            ],
            [
              "REPOSITORY_CONNECTION_READ_FAILED",
              "409",
              "A from-URL generation or analysis asked to read the repository through a CodeConnections connection (repoRead: 'connection') and it didn't happen: details.reason is no_runner, runner_choice_required, runner_unreachable, team_deploys_not_shared, connection_unusable (the connector refused the connection — details.refusal names how: SOURCE_CONNECTION_NOT_FOUND, _NOT_AVAILABLE, _WRONG_ACCOUNT, _WRONG_REGION, _WRONG_PROVIDER), region_unsupported (the connection isn't in the connector stack's own region), busy (the inspect project is at its build limit), clone_failed (the connection couldn't clone it — its app isn't installed on the owner, or the branch isn't there), inspection_failed or timed_out. Before the stream starts it is the HTTP answer, after it the error event's code"
            ]
          ]
        }
      ],
      "anchor": "pipeline-source-and-repository-codes"
    },
    {
      "id": "ai-generation-codes",
      "title": "AI generation codes",
      "blocks": [
        {
          "type": "text",
          "content": "Every AI generation (pipeline from a prompt, from a Git URL, refine; plugin; JSON and streaming) answers a failure through handleAIError with a sentence of ours, never the provider's text. On a stream the code is the error event's code."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "AI_DISABLED",
              "403",
              "The organization switched AI features off (\"AI features are turned off for this organization.\"). An organization administrator turns them back on in Settings"
            ],
            [
              "AI_PROVIDER_REQUIRED",
              "409",
              "The request named no provider while the Platform model is unavailable: disabled (\"This platform has no model of its own — choose an AI provider and key.\") or outside its schedule window (\"The platform model is off right now (back at 07:45 EST) — choose an AI provider and key.\", with details.resumesAt). Nothing is reserved. Name a provider; its key is your organization's saved one or the apiKey you send. An organization's saved key is never picked implicitly"
            ],
            [
              "PLATFORM_MODEL_SCHEDULED_OFF",
              "503",
              "The request named the Platform model outside its schedule window (\"The platform model runs 07:45-17:00 EST, Monday to Friday, and is off right now; back at 07:45\"), with details.resumesAt. Nothing is reserved. A BYOK provider is never affected"
            ],
            [
              "AI_KEY_INVALID",
              "422",
              "POST /organization/ai-config/test: the provider refused the key, or the key cannot use the requested model"
            ],
            [
              "AI_PROVIDER_UNAVAILABLE",
              "502",
              "POST /organization/ai-config/test: the provider could not be reached in 8s, throttled the key (429) or failed (5xx)"
            ],
            [
              "ORG_AI_KEY_INVALID",
              "400",
              "PUT /organization/ai-config and POST /organization/ai-config/test: a key with whitespace or a control character, or under 20 characters (Amazon Bedrock keys have their own ABSK… rule)"
            ],
            [
              "ORG_AI_DISABLED_BY_PARENT",
              "409",
              "PUT /organization/ai-config { aiEnabled: true } on a team whose parent organization has AI off"
            ],
            [
              "ORG_AI_KEY_UNREADABLE",
              "409",
              "The organization's saved key no longer decrypts (a revoked or disabled per-org KMS key, a corrupt value): an admin must re-save it. Answered by platform's internal key read and the key test"
            ],
            [
              "ASK_DISABLED",
              "503",
              "Ask only (POST /ask-agent, /ask-agent/stream, /ask-agent/agent/stream): the deployment turned Ask off (ASK_AGENT_ENABLED=false), or it has no Platform model (PLATFORM_MODEL_ENABLED is not true) — Ask answers only with the Platform model, never an organization's saved key or one the caller sends. Refused before anything is reserved or charged; nothing brings it back but the operator. Help topics stay available, and the Bedrock proxy is unaffected"
            ],
            [
              "ASK_SCHEDULED_OFF",
              "503",
              "Ask only (POST /ask-agent, /ask-agent/stream, /ask-agent/agent/stream): the question arrived outside Ask's own schedule window (ASK_AGENT_SCHEDULE_), for example \"Ask runs 08:00-17:00 EST on Wednesday and Friday, and is off right now; back Wednesday at 08:00\", or outside the Platform model's (PLATFORM_MODEL_SCHEDULE_), with details.resumesAt for whichever reopens. Refused before anything is reserved or charged. Help topics stay available. Ask's own window never affects pipeline and plugin generation"
            ],
            [
              "PROPOSAL_UNVERIFIED",
              "400",
              "Applying an Ask draft: the request said X-PB-Proposed-By: ask-agent but its X-PB-Proposal-Token is missing, is not a token Ask signed, or was signed for another user, organization, route or record (or the token came without the header). Refused before anything is written. Ask again for a fresh draft"
            ],
            [
              "PROPOSAL_EXPIRED",
              "400",
              "Applying an Ask draft whose proposal token has expired (\"This draft expired; ask again.\"). Drafts live an hour. Refused before anything is written"
            ],
            [
              "INTERNAL_ERROR (provider 401/403)",
              "502",
              "The provider refused the credential. On your own or your organization's key: \"The AI provider rejected the API key used for this request. Check the key in Settings, or the one you supplied.\" On the Platform model: \"The platform model's access is not configured; an operator must check its Bedrock grant.\" — an operator problem, not yours"
            ],
            [
              "AI_OUTPUT_INVALID",
              "502",
              "The model answered, but not with a usable pipeline or plugin. details.reason says why, and the message says what to do: truncated (the answer was cut off at the output limit), invalid-json (it was not valid JSON), schema-mismatch (it did not match the pipeline or plugin format), no-output (the model returned nothing). The invalid-json and schema-mismatch messages name the model and suggest a larger or more capable one. The service log line carries the request id, provider, model, finish reason, output length, token counts and, for a schema mismatch, the failing paths and issue codes; it never carries the model's text, the prompt or any value. An Ask draft that a generator refused this way is declined with the same advice"
            ],
            [
              "PLUGIN_LINT_FAILED",
              "422",
              "POST /plugins/deploy-generated: the (possibly edited) Dockerfile or the commands break the catalog's plugin rules — a final stage running as root, a download piped into a shell, a tool downloaded at run time. details.violations lists each one. Checked before the idempotency key, the quota and the build, so nothing is reserved or built; fix the Dockerfile and deploy again"
            ]
          ]
        }
      ],
      "anchor": "ai-generation-codes"
    },
    {
      "id": "plugin-ecosystem-codes",
      "title": "Plugin ecosystem codes",
      "blocks": [
        {
          "type": "text",
          "content": "The plugin ecosystem's refusals carry a narrower code so a client can react without parsing the message. A refusal that lists what failed puts it in the response's details — that is the plugin service's EcosystemError, an AppError that also carries details."
        },
        {
          "type": "text",
          "content": "Publisher and publishing"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PLUGIN_VERSION_FROZEN",
              "409",
              "The version is referenced by a publish request or already listed: it can't be re-uploaded, edited or deleted"
            ],
            [
              "PLUGIN_DIGEST_MISMATCH",
              "409",
              "The version's image digest isn't the one the request pinned; approval fails closed"
            ],
            [
              "PUBLISHER_REQUIRED",
              "409",
              "The org has no publisher profile yet"
            ],
            [
              "PUBLISHER_HANDLE_RESERVED",
              "409",
              "The handle (or listing name) is reserved; submit a claim request"
            ],
            [
              "PUBLISH_GATE_FAILED",
              "409",
              "A version request fails a submit gate; details.gates lists them"
            ],
            [
              "PUBLISHER_TERMS_REQUIRED",
              "403",
              "The publisher hasn't accepted the current terms version"
            ],
            [
              "PUBLISHER_ROOT_ORG_REQUIRED",
              "403",
              "A team org tried to act as a publisher"
            ],
            [
              "PUBLISHER_SUSPENDED",
              "403",
              "The system org suspended the publisher"
            ],
            [
              "PLUGIN_PUBLISHING_DISABLED",
              "403",
              "PLUGIN_PUBLISHING_ENABLED is off for tenant orgs"
            ],
            [
              "PLUGIN_NAME_LISTED",
              "409",
              "An auto-created placeholder plugin can't take the name of a listed plugin; install the listing instead"
            ],
            [
              "PLUGIN_NAME_SHADOWS",
              "409",
              "An upload whose name would override a listing or the parent org's plugin, refused because the consumption policy's name shadowing is deny. details.shadows lists what it would override"
            ],
            [
              "PLUGIN_NAME_LOCKED",
              "409",
              "A by-name delete, restore or purge of the name is running; uploads and builds of it are refused until it finishes. details.name"
            ],
            [
              "NAME_TAKEN",
              "409",
              "An anonymous submission names a listing another submitter owns, a reserved or Official/Verified name, or one confusable with a top listing. details.reason says which"
            ],
            [
              "SUBMISSIONS_DISABLED",
              "404",
              "The anonymous submission API is off on this instance; answered as a plain Not found"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Verified publisher eligibility"
        },
        {
          "type": "text",
          "content": "Each of these carries details.checks listing every eligibility check."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "VERIFIED_PLAN_REQUIRED",
              "403",
              "A Verified application (or its approval) from an org whose plan lacks verified_publisher (Team, Business or Enterprise)"
            ],
            [
              "VERIFIED_DOMAIN_REQUIRED",
              "409",
              "A Verified application from an org with no DNS-verified domain, or naming a domain the org hasn't verified"
            ],
            [
              "VERIFIED_OWNER_MFA_REQUIRED",
              "409",
              "A Verified application from an org whose owner has no passkey or authenticator app"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Governance and moderation"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PLUGIN_REVIEWS_DISABLED",
              "403",
              "PLUGIN_REVIEWS_ENABLED is off: reviews are read-only (writing, editing, votes, reports and replies are refused; moderation still works)"
            ],
            [
              "REVIEW_SELF_PROMOTION",
              "403",
              "A member of the publisher's own org (or a team under it) tried to review one of its listings, or vote on one of its reviews"
            ],
            [
              "SEPARATION_OF_DUTIES",
              "403",
              "An Ecosystem Manager tried to decide a request from their own org, their own upload, or give both approvals of a two-person decision"
            ],
            [
              "SYSTEM_ORG_REQUIRED",
              "403",
              "An ecosystem-governance route was called from an org other than the system org"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Consuming a listing"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "QUOTA_EXCEEDED",
              "429",
              "With details: { quotaType: 'listings', used, limit } (plus rejected: true when a pending publish request is rejected at approval): at (or, after a downgrade, over) the plan's listings limit. A quota refusal from the shared quota gate (sendQuotaExceeded: the apiCalls / automationCalls check and every counter reservation) carries details: { quotaType, limit, used, resetAt, upgradeUrl, quota }, Retry-After and X-Quota-* headers, and a message naming the quota, the reset date and the upgrade page — see API Quotas → When a budget runs out"
            ],
            [
              "AI_MEMBER_SHARE_EXCEEDED",
              "429",
              "An aiCalls reservation refused by the account's optional per-member share (aiCallsPerMemberPct): the caller's own share for the period is spent, though the organization may have headroom. details.quota = { type: 'aiCalls', limit: <share>, used, remaining, resetAt }; Retry-After = time to the period reset. See API Quotas → AI calls"
            ],
            [
              "AI_TOKEN_BUDGET_EXCEEDED",
              "429",
              "An aiCalls reservation refused by the account's optional per-period token budget (aiTokenBudget, platform-key tokens in + out). details.quota.limit = the budget, used = tokens spent this period"
            ],
            [
              "PLUGIN_NOT_INSTALLED",
              "403",
              "A plugin reference, or lookup, needs an install the org doesn't have. details.reason: not_installed, pending_approval, denied, official_explicit (the policy turned off implicit Official installs) or version_outside_install (the requested version is outside the install's range)"
            ],
            [
              "PLUGIN_BLOCKED_BY_POLICY",
              "403",
              "The org's consumption policy refuses the listing or version. details.reason: tier (not in allowedTiers), blocked_listing (in blockedListings) or advisory (a published advisory at or above blockOnAdvisory)"
            ],
            [
              "PLUGIN_UNAVAILABLE",
              "409",
              "The listing or version can't be used. details.reason: yanked (a pin to a yanked listing version), suspended or paused (a paused listing takes no new installs)"
            ],
            [
              "PLUGIN_DELETED",
              "410",
              "An unqualified reference (no publisher) names a plugin your organization deleted. It does not fall back to a listing of the same name; restore the plugin or reference the listing with publisher. details: reason: 'deleted', state, name"
            ],
            [
              "IMAGE_VERIFICATION_FAILED",
              "409",
              "The image's signature doesn't verify, or, for a listing, its signed trust tier and publisher don't match the publisher's current tier and handle"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Vulnerability gates"
        },
        {
          "type": "text",
          "content": "Vulnerability state never refuses a pipeline request — save, synth, deploy or run. A flagged, vulnerable or unscanned version resolves, and the answer carries severity-graded warnings (warnings[] on /plugins/lookup and /plugins/runtime-check, pluginWarnings[] on pipeline create / update / validate / bulk / instantiate): each has a code (VULN_KEV, VULN_FLAGGED, VULN_CRITICAL_FIXABLE, VULN_HIGH_FIXABLE, UNSCANNED, SCAN_STALE, COMPLIANCE_VULN_RULE, VULN_ACCEPTED, COMPLIANCE_UNAVAILABLE), a severity (info \\| warning \\| error \\| critical) and, for a finding, suggestedVersion. Fixable Highs grade warning only above the org's warnFixableHigh; a pipeline's active risk acceptance downgrades the warnings about the findings it accepted to info (VULN_ACCEPTED). See Plugin Installing. The only vulnerability-related refusals are build outcomes (a build never stores an unscannable or over-the-floor image) and the removal rule:"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PLUGIN_VERSION_IN_USE",
              "409",
              "Deleting or purging a plugin version (or image) a pipeline still references — declared, deployed (a deleted pipeline's still-running deploy too) or with an open deployed exposure. No force override. details: reason: 'in_use', pipelineCount, orgCount, pipelines[] (the caller org's own: id, name, sources, deleted), severity, vulnerability (flagged, kev, critical/high counts), suggestedVersion. reason: 'listed' is a version published to the ecosystem, deletable with ?force=true and a step-up"
            ],
            [
              "IMAGE_SCAN_UNAVAILABLE",
              "422",
              "A build outcome, not a request answer: the built image could not be vulnerability-scanned after every retry, so nothing was saved (PLUGIN_ALLOW_UNSCANNED persists it unscanned instead). Carried as code on the build stream's ERROR event and as details.errorCode on plugin.build.failed"
            ],
            [
              "PLUGIN_VULN_GATE",
              "422",
              "A build outcome: the image has more fixable findings at or above PLUGIN_VULN_FAIL_ON (default Critical) than PLUGIN_VULN_MAX_FINDINGS. The message lists the top CVEs with their fixed versions; the build stream's ERROR event carries code and details (gated, high, maxFindings, failOn, findings[])"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Managed toolchain"
        },
        {
          "type": "text",
          "content": "pipeline-bootstrap and cdk-synth are the managed toolchain: one release, published by the system org, never listed in the ecosystem, and managed in the Toolchain console."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PLUGIN_MANAGED_NAME_RESERVED",
              "403",
              "An organization other than the system org uploaded a plugin under a managed toolchain name. Publish a custom synth environment under another name"
            ],
            [
              "PLUGIN_MANAGED_NOT_LISTABLE",
              "400",
              "A managed toolchain name in a publish request (including publishRequest=true on upload), an anonymous submission or an install"
            ],
            [
              "PLUGIN_MANAGED_PRERELEASE",
              "400",
              "An upload of a prerelease (-dev.N) version of a managed toolchain name"
            ],
            [
              "PLUGIN_VERSION_IMMUTABLE",
              "409",
              "A re-upload of an existing managed toolchain version. Build a new release version instead"
            ],
            [
              "TOOLCHAIN_USE_CONSOLE",
              "400",
              "A generic plugin route (update, deprecate, yank, delete, purge) was called on a managed toolchain version, from any organization"
            ],
            [
              "TOOLCHAIN_RELEASE_NOT_ELIGIBLE",
              "400",
              "A pipeline's toolchain.release pin, or PUT /plugins/toolchain/org-default, named a release your organization may not choose: it must be live (not yanked, deprecated or inactive), have both halves, and be a current or former platform default or your organization's canary. GET /plugins/toolchain/eligible lists the ones you may choose. A pin is only checked when it changes"
            ],
            [
              "TOOLCHAIN_PIN_VIA_RELEASE",
              "400",
              "A managed cdk-synth step pinned on its own (plugin.filter.version). Pin the whole release with toolchain.release instead"
            ],
            [
              "TOOLCHAIN_NO_DEFAULT",
              "409",
              "Nothing resolves: no pin, no org default, no canary, and no platform default is set (a fresh install before init-platform). Never answered with \"the highest version\""
            ],
            [
              "TOOLCHAIN_PAIR_MISMATCH",
              "500",
              "The release a default points at is missing a half, or its halves disagree. It is never served"
            ],
            [
              "TOOLCHAIN_INITIAL_ALREADY_SET",
              "409",
              "System org: a second initial-default call; the initial default is set once, on a fresh install. details.currentDefault"
            ],
            [
              "TOOLCHAIN_DEFAULT_CHANGED",
              "409",
              "System org: setting the platform default with an expectedCurrentDefault that no longer matches. details: expectedCurrentDefault, currentDefault"
            ],
            [
              "TOOLCHAIN_DEFAULT_NOT_DEPRECATABLE",
              "409",
              "System org: deprecating the current platform default. Every org following it would be told to move off it with nowhere to go; set another default first. details.releaseVersion"
            ],
            [
              "TOOLCHAIN_DEFAULT_REQUIRED",
              "409",
              "System org: yanking the platform default when there is no live previous default to restore. Set another default first"
            ],
            [
              "TOOLCHAIN_GUARD_PAIR_INCOMPLETE, TOOLCHAIN_GUARD_UNSCANNED, TOOLCHAIN_GUARD_VULN_FLOOR, TOOLCHAIN_GUARD_METADATA, TOOLCHAIN_GUARD_CANARY_GATE",
              "409",
              "System org: one code per guard on setting the platform default — the release is not a complete live pair, a half is not scanned, it is over the PLUGIN_VULN_MAX_FINDINGS floor, the bootstrap carries no complete toolchain metadata, or the canary gate did not pass"
            ],
            [
              "BOOTSTRAP_IMAGE_UNRESOLVED",
              "500",
              "The CLI could not resolve the bootstrap image, and there is no fallback image: the platform is unreachable, no default is set, a pin was deleted, a signature check failed, or a pipeline deploy --local-spec ran without --toolchain-file. pipeline synth stops"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Resolver warnings. A release that still resolves but should be moved off comes back with a warning (printed by pipeline synth, carried in warnings[] by the lookup and the org-default panel), never a refusal: an exact selection keeps working."
        },
        {
          "type": "table",
          "headers": [
            "Warning code",
            "When"
          ],
          "rows": [
            [
              "TOOLCHAIN_RELEASE_YANKED",
              "The pinned release, or your organization's default, was yanked. It resolves only because it is selected exactly; your organization's toolchain managers (and, for a pin, its pipeline writers) were notified"
            ],
            [
              "TOOLCHAIN_RELEASE_DEPRECATED",
              "The pinned release or org default was deprecated: it can't be chosen for a new pin or default"
            ],
            [
              "TOOLCHAIN_RELEASE_INACTIVE",
              "A half of the pinned release or org default is inactive"
            ],
            [
              "TOOLCHAIN_RELEASE_NOT_PROMOTED",
              "A pin or org default names a release that was never the platform default and is not your organization's canary (an ex-canary release, or one set before it lost eligibility)"
            ],
            [
              "TOOLCHAIN_RELEASE_VULNERABLE",
              "PUT /plugins/toolchain/org-default only: the release you set picked up fixable Critical or KEV findings after it was promoted. It is still eligible, and the default is set"
            ]
          ]
        },
        {
          "type": "text",
          "content": "How pipeline create reports install failures"
        },
        {
          "type": "text",
          "content": "Pipeline create and update report the install codes per step in a single 400: every qualified plugin reference (one with publisher) that isn't installed, is blocked by policy or can't resolve is listed with its reason. See Plugin Installing."
        },
        {
          "type": "text",
          "content": "Failure behavior of security steps"
        },
        {
          "type": "text",
          "content": "A security plugin always stops the pipeline when its scan fails. The platform refuses a setting it would not honor rather than overriding it quietly."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "FAILURE_BEHAVIOR_NOT_ALLOWED",
              "400",
              "failureBehavior: warn or ignore on a step whose plugin's category is security, on a pipeline create, update, bulk or Check, or a pipeline template create or update; details.steps[] names each step (its refusal.code is the same). Also a plugin upload or plugin validate whose spec sets warn or ignore on a security plugin. Remove failureBehavior from the step. Instantiating a template reports it as an error plugin warning instead"
            ],
            [
              "SCAN_THRESHOLD_BELOW_FLOOR",
              "400",
              "A step sets a security plugin's scan threshold variable weaker than the floor the plugin's spec declares (policyEnv), on the same writes as FAILURE_BEHAVIOR_NOT_ALLOWED. The value can come from any place a step's env is set: the step's env, its plugin reference's or its own metadata, the pipeline's global or default metadata, or a CodeBuild environment-variables override. A {{ … }} value is refused too: the floor needs a literal. details.steps[] names each step and where the value was set. Remove the setting or use a stricter value. A refusal that has both codes reports FAILURE_BEHAVIOR_NOT_ALLOWED. See What \"always fails\" covers"
            ],
            [
              "PLUGIN_CATEGORY_LOCKED",
              "409",
              "Whether a plugin is a security plugin is fixed per plugin (org and name). Refused when a write would move it into or out of security: PUT /plugins/:id (details: from, to), a plugin upload or re-upload of any version whose category differs from the plugin's other versions, an ecosystem submission, request or publisher listing version whose category differs from the listing's earlier versions. A bulk plugin update skips the row with reason category_locked instead. Publish it under a new name"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Props that never went through the API (a CDK user's own props or a local props file) still deploy: synth runs the step as fail and prints a pipeline-builder:failure-behavior-pinned warning naming the step."
        },
        {
          "type": "text",
          "content": "To ship past a failing scan, exempt the step for a short time instead (/pipelines/:id/step-exemptions, see Security plugins):"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "STEP_EXEMPTION_NOT_ALLOWED",
              "400",
              "The step isn't in the pipeline, or its plugin isn't a security plugin (only those always fail)"
            ],
            [
              "STEP_EXEMPTION_EXISTS",
              "409",
              "The step already has a pending or approved exemption. Revoke it, or wait for it to be decided or to expire"
            ],
            [
              "STEP_EXEMPTION_SELF_APPROVE",
              "403",
              "The requester tried to approve their own exemption. A second person with compliance:write must approve, unless the requester is an admin and the sole member of a single-seat account with no teams and no pending invitation. Also when that can't be confirmed right now (it fails closed). Recorded as a failed approval"
            ],
            [
              "STEP_EXEMPTION_NOT_PENDING",
              "409",
              "The exemption was already decided, revoked, or its time ran out"
            ],
            [
              "STEP_EXEMPTION_HUMAN_REQUIRED",
              "403",
              "The request was made with a machine credential (a service account or an access key). A person must ask, signed in to the dashboard or with pipeline-manager auth login; otherwise the key's holder could approve their own request as \"someone else's\""
            ],
            [
              "STEP_EXEMPTION_STALE",
              "409",
              "On approval: the requested step was removed from the pipeline, is no longer a security step, or now runs a different plugin, version or image than when it was requested. Withdraw it (DELETE) and request one for the step as it is now"
            ]
          ]
        }
      ],
      "anchor": "plugin-ecosystem-codes",
      "subAnchors": [
        "publisher-and-publishing",
        "verified-publisher-eligibility",
        "governance-and-moderation",
        "consuming-a-listing",
        "vulnerability-gates",
        "managed-toolchain",
        "how-pipeline-create-reports-install-failures",
        "failure-behavior-of-security-steps"
      ]
    },
    {
      "id": "authentication-and-session-codes",
      "title": "Authentication and session codes",
      "blocks": [
        {
          "type": "text",
          "content": "The four TOKEN_* codes are the only 401s a client answers with a token refresh and a retry. Every other 401 and 403 below needs something else from the person, so a client must not sign them out or loop on a refresh."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "TOKEN_MISSING, TOKEN_INVALID, TOKEN_EXPIRED, TOKEN_REVOKED",
              "401",
              "The request's access token is absent, malformed or forged, expired, or revoked. Refresh the session and retry"
            ],
            [
              "UNAUTHORIZED",
              "401",
              "The request isn't authenticated in a way the route accepts"
            ],
            [
              "INVALID_CREDENTIALS",
              "401",
              "A credential the request presented was refused: a wrong password, or a passkey or second-factor sign-in that didn't verify. Deliberately never says which part was wrong"
            ],
            [
              "MFA_REQUIRED",
              "401",
              "The session isn't MFA-grade for this route. Send the person to sign in again with a second factor — a refresh can never raise the session's assurance"
            ],
            [
              "REAUTH_REQUIRED",
              "401",
              "The session is MFA-grade, but its sign-in is older than the route allows. The person must sign in again, not merely refresh"
            ],
            [
              "STEP_UP_REQUIRED",
              "401",
              "A step-up-gated route was called without an X-Step-Up-Token"
            ],
            [
              "STEP_UP_INVALID",
              "401",
              "The step-up token failed verification (forged, expired or the wrong shape)"
            ],
            [
              "STEP_UP_MISMATCH",
              "401",
              "The step-up token was issued to a different user, or in a different org, than the session's"
            ],
            [
              "STEP_UP_REPLAY",
              "401",
              "The step-up token was already used; each one is single-use"
            ],
            [
              "STEP_UP_METHOD_REQUIRED",
              "401",
              "The step-up was earned with a factor this route doesn't accept. details.methods lists the ones it does"
            ],
            [
              "STEP_UP_NOT_AVAILABLE",
              "403",
              "An organization service account reached a step-up-gated route. There's no person behind it to re-verify, so it can never pass"
            ],
            [
              "HUMAN_SESSION_REQUIRED",
              "403",
              "A machine credential (a service principal, an org service account or an exchanged access key) reached a route that needs a person"
            ],
            [
              "MFA_ENROLLMENT_REQUIRED",
              "403",
              "A bootstrap admin who still has to enrol a second factor reached a route outside enrolment, sign-out and setup"
            ],
            [
              "IMPERSONATION_READ_ONLY",
              "403",
              "A read-only impersonation session tried to change something (anything but GET, HEAD or OPTIONS)"
            ],
            [
              "ORG_MISMATCH",
              "403",
              "A service call for one organization tried to act on another organization's resource (for example a plugin token asking to sign or discard another org's image). The attempt is recorded on the authz.denied audit trail"
            ],
            [
              "ORG_NOT_FOUND",
              "404",
              "The organization the request names doesn't exist"
            ],
            [
              "USER_NOT_REGISTERED",
              "404",
              "\"Add member\" named an email with no account. Send an invitation instead"
            ],
            [
              "CLIENT_UPGRADE_REQUIRED",
              "426",
              "The pipeline-manager CLI is older than the platform's PIPELINE_MANAGER_MIN_VERSION. Run pipeline-manager --upgrade"
            ]
          ]
        }
      ],
      "anchor": "authentication-and-session-codes"
    },
    {
      "id": "general-codes",
      "title": "General codes",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "VALIDATION_ERROR",
              "400",
              "The request body, query or path failed validation; the message names the field. Also a path value that cannot be cast (a malformed UUID: \"Invalid identifier or value format\")"
            ],
            [
              "INSUFFICIENT_PERMISSIONS",
              "403",
              "The caller lacks what the route requires. \"Missing required permission: <permission>\" names the permission (several joined by or / and) — ask an admin for a Role that carries it; a refusal with its own reason ends in that same sentence, and details.permission / details.permissions name it too. \"This feature requires a higher plan (<feature>)\" means the organization's plan does not include that feature — an upgrade or add-on bundle unlocks it (details.feature). Also a system-administrator-only route, or an internal-only route called from outside (no details: no permission or plan grants either). A refusal no permission or plan feature grants has its own code instead (BUILD_SIZE_NOT_AVAILABLE, REPORT_SHARING_DISABLED, BILLING_MANAGED_BY_PARENT, ADDONS_MANAGED_IN_MARKETPLACE)"
            ],
            [
              "NOT_FOUND",
              "404",
              "The resource does not exist, or is not visible to your organization (a foreign id answers the same way, so its existence is not disclosed)"
            ],
            [
              "CONFLICT",
              "409",
              "The write conflicts with the resource's current state; a narrower 409 code below is used where one exists, with the specifics in details"
            ],
            [
              "PRECONDITION_FAILED",
              "412",
              "An optimistic-concurrency write lost: the record changed since you read it (details.expectedUpdatedAt / details.currentUpdatedAt). Read it again and retry"
            ],
            [
              "INTERNAL_ERROR",
              "500",
              "An unexpected failure. The message is always \"Internal server error\" with details.requestId for support; the underlying error is never echoed"
            ],
            [
              "MISSING_REQUIRED_FIELD",
              "400",
              "A required field is absent from the request body"
            ],
            [
              "DUPLICATE_ENTRY",
              "409",
              "The write would create a record that already exists"
            ],
            [
              "IDEMPOTENCY_IN_PROGRESS",
              "409",
              "A request with the same Idempotency-Key is still running. Retry shortly: once it finishes, a retry gets its answer"
            ],
            [
              "IDEMPOTENCY_KEY_REUSED",
              "422",
              "The Idempotency-Key was already used on this endpoint with a different request body. Nothing runs and nothing is replayed: send a new key for a new request"
            ],
            [
              "RATE_LIMIT_EXCEEDED",
              "429",
              "A platform rate limiter (the per-IP limiter, or a per-org / per-user limiter such as Ask's) refused the request, or an AI provider is rate limiting. Unlike QUOTA_EXCEEDED, waiting a moment helps"
            ],
            [
              "PAYLOAD_TOO_LARGE",
              "413",
              "The request body is larger than the route accepts"
            ],
            [
              "COMPLIANCE_VIOLATION",
              "403",
              "A pipeline or plugin write broke one of your organization's blocking compliance rules. See Compliance"
            ],
            [
              "PIPELINE_PLUGINS_UNRESOLVED",
              "409",
              "A runner deploy (POST /pipelines/:id/deploys) of a pipeline whose steps name plugins that no longer resolve for the org (details.unresolved: step, plugin, version) or that the org may not use (details.refusals, with what is missing). Nothing is queued and no runner job is spent. Fix the steps, or upload the plugins, and deploy again"
            ],
            [
              "AMBIGUOUS_JOB_ID",
              "409",
              "A bare plugin-build job id names a visible job in several tier queues (job ids are minted per tier queue). details.tiers lists them; repeat the request with ?tier="
            ],
            [
              "PLUGIN_BUILD_NOT_CANCELLABLE",
              "409",
              "POST /plugins/queue/:jobId/cancel on a build that already finished, failed or was removed. details.state is the job's state"
            ],
            [
              "PLUGIN_BUILD_CANCELLED",
              "409",
              "The failure code of a running build its org cancelled: it ends on the build stream and in plugin.build.failed (details.errorCode). Terminal — its plugin slot is returned and it is never retried; a pushed image is removed again"
            ],
            [
              "BUILD_SIZE_NOT_AVAILABLE",
              "403",
              "A plugin upload or generated-plugin deploy asked for a build size (buildSize) the organization cannot use. details.reason is tier (the plan's ceiling is lower: the message lists the sizes it has; a higher plan unlocks it) or supply (no build machine of that size is provisioned on this deployment: use the standard size, or ask the operator). details.buildSize is the size asked for. Refused before anything is reserved; no permission changes it"
            ],
            [
              "REPORT_SHARING_DISABLED",
              "403",
              "POST /reports/stakeholder/runs/:id/links while the organization's reporting policy turns public share links off. An administrator enables them in reporting settings; no permission overrides the policy"
            ],
            [
              "COMPLIANCE_SERVICE_UNAVAILABLE",
              "503",
              "A pipeline create, update or deploy couldn't reach the compliance service to check the write, so it was refused rather than let through unchecked"
            ],
            [
              "SERVICE_UNAVAILABLE",
              "503",
              "A dependency the request needs could not answer — for example a quota reservation the quota service could not confirm (Retry-After: 5; the org is not over its limit), or no AI provider configured"
            ],
            [
              "DATABASE_ERROR",
              "500",
              "A database operation failed. The message never carries the SQL or its values"
            ],
            [
              "NOT_IMPLEMENTED",
              "501",
              "The configured provider has no such capability"
            ]
          ]
        }
      ],
      "anchor": "general-codes"
    },
    {
      "id": "template-codes",
      "title": "Template codes",
      "blocks": [
        {
          "type": "text",
          "content": "Synth-time template errors, raised when a pipeline config or plugin spec with {{ … }} templates is uploaded or synthesized. Where each one surfaces, and the template grammar behind it, is in Template Syntax → Error catalog."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "TEMPLATE_PARSE_ERROR",
              "400",
              "Malformed {{ … }}: bad syntax, a missing }}, an unknown filter or a stray }}"
            ],
            [
              "TEMPLATE_SIZE_EXCEEDED",
              "400",
              "A templated field over 4 KiB, a path deeper than 5 segments, or an identifier longer than 64 characters"
            ],
            [
              "TEMPLATE_UNKNOWN_PATH",
              "400",
              "A path names an unknown scope root ({{ foo.bar }}), or at resolution a path that is missing or empty and has no `\\",
              "default:`"
            ],
            [
              "TEMPLATE_CYCLE",
              "400",
              "A self-referencing pipeline's metadata / vars fields refer to each other in a cycle"
            ],
            [
              "TEMPLATE_TYPE_MISMATCH",
              "400",
              "A path resolved to an object or array where a scalar was expected, or a `\\",
              "number / \\",
              "bool / \\",
              "json` filter could not coerce the value"
            ],
            [
              "TEMPLATE_SECRETS_RESERVED",
              "400",
              "A template used the reserved secrets.* path — declare the secret in the plugin's secrets: field instead"
            ],
            [
              "TEMPLATE_CONTRACT_VIOLATION",
              "400",
              "Pipeline create or update: a plugin step's required metadata / vars key is missing, or a value does not match metadataTypes / varsTypes. details.steps lists each failing step's missing[] and invalid[]"
            ],
            [
              "TEMPLATE_VALIDATION_FAILED",
              "400",
              "One or more of the above in a single document; the message lists each problem as [field:line:col] message"
            ]
          ]
        }
      ],
      "anchor": "template-codes"
    },
    {
      "id": "anonymous-submission-codes",
      "title": "Anonymous submission codes",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PROOF_OF_WORK_INVALID",
              "400",
              "An anonymous plugin submission's proof-of-work answer is missing, malformed, expired, too easy, wrong, or was already used"
            ],
            [
              "SUBMISSION_LIMIT",
              "429",
              "The anonymous submitter (per verified email, or per client IP) has reached the rolling 24-hour submission cap"
            ]
          ]
        }
      ],
      "anchor": "anonymous-submission-codes"
    },
    {
      "id": "plugin-security-fix-codes",
      "title": "Plugin security fix codes",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "REMEDIATION_STAGE_CONFLICT",
              "409",
              "Approve, reject or retry on a remediation that isn't in a stage that allows it. details.stage says where it is"
            ],
            [
              "PLUGIN_REMEDIATION_MODE_OFF",
              "409",
              "Approve or retry of a plugin remediation while your organization's plugin security fixes mode is off, so nothing would run"
            ],
            [
              "PIPELINE_REMEDIATION_OFF",
              "409",
              "A remediation proposal was applied while plugin security fixes are off for the pipeline (its effective setting — pipeline, team, root — is off)"
            ],
            [
              "PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED",
              "403",
              "A pipeline chose apply for plugin security fixes, but its root organization doesn't allow pipelines to apply and its default isn't apply"
            ],
            [
              "PLUGIN_REMEDIATION_DISABLED",
              "503",
              "The operator turned plugin security fixes off for this deployment (PLUGIN_REMEDIATION_ENABLED=false)"
            ]
          ]
        }
      ],
      "anchor": "plugin-security-fix-codes"
    },
    {
      "id": "billing-codes",
      "title": "Billing codes",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PAYMENT_METHOD_REQUIRED",
              "402",
              "The change needs a payment method on file"
            ],
            [
              "PLAN_OVER_CAP",
              "409",
              "A plan change would put the account over the new plan's limits. Remove members, support contacts or resources first; details.overages lists them"
            ],
            [
              "ADDON_OVER_CAP",
              "409",
              "Removing or shrinking an add-on would put the account over its limits; details.overages lists them"
            ],
            [
              "DISCOUNT_CEILING_EXCEEDED",
              "400",
              "A discount's value is above the configured ceiling"
            ],
            [
              "DISCOUNT_NOT_FOUND",
              "404",
              "The discount code is invalid or unknown"
            ],
            [
              "DISCOUNT_INACTIVE",
              "409",
              "A token was requested for an inactive discount"
            ],
            [
              "BILLING_DISABLED",
              "503",
              "The deployment runs without billing (BILLING_ENABLED=false): every /billing/* route except /billing/config refuses. Not an outage — nothing brings it back but the operator; quotas still answer"
            ],
            [
              "BILLING_MANAGED_BY_PARENT",
              "403",
              "A billing write (subscription, add-on, checkout, portal) from a team organization. Billing belongs to the account's root organization: switch to it to change the subscription. No permission or Role changes this"
            ],
            [
              "ADDONS_MANAGED_IN_MARKETPLACE",
              "403",
              "An add-on change on an account billed through AWS Marketplace. Change add-ons in AWS Marketplace; no permission or Role changes this"
            ]
          ]
        }
      ],
      "anchor": "billing-codes"
    },
    {
      "id": "account-connector-codes",
      "title": "Account connector codes",
      "blocks": [
        {
          "type": "text",
          "content": "Requests that go through an account connector (see AWS deployment → Cross-account connector) use their own catalog, RUNNER_ERRORS in packages/api-core/src/types/pipeline-runners.ts, which fixes each code's status. None is retried by the platform except where noted."
        },
        {
          "type": "text",
          "content": "The pipeline service's answers:"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "RUNNERS_UNAVAILABLE",
              "409",
              "Connector deliveries can't happen at all right now. details.reason: paused, encryption_not_configured or key_service"
            ],
            [
              "NO_RUNNER, RUNNER_UNREACHABLE, AMBIGUOUS_RUNNER",
              "409",
              "No connector can take the request, the connector it needs is unreachable, or more than one connector found the pipeline (an org has at most one connector per AWS account)"
            ],
            [
              "PIPELINE_NOT_FOUND_IN_RUNNERS",
              "404",
              "No connector found the pipeline by its pb.pipeline-id tag"
            ],
            [
              "RUNNER_PING_FAILED",
              "422",
              "The connector did not answer the signed ping"
            ],
            [
              "RUNNER_REVOKED, RUNNER_PENDING, RUNNER_LIMIT, RUNNER_LABEL_TAKEN, RUNNER_ACCOUNT_CHANGED",
              "409",
              "The connector was revoked, has no Function URL yet, the org is at its limit of 20 connectors, another connector already has the label, or the connector answered from another AWS account than it was pinned to (an admin must confirm it)"
            ],
            [
              "RUN_REQUEST_RATE_LIMITED, TOO_MANY_PENDING",
              "429",
              "Too many runs requested for this pipeline in a short time, or the org already has too many runs waiting for a connector"
            ],
            [
              "RUNNER_KEY_UNREADABLE, RUNNER_KEY_MISSING, RUNNER_KEY_EXISTS, RUNNER_KEY_TRANSITION_IN_PROGRESS, RUNNER_KEY_NO_ROTATION, RUNNER_KEY_RETIRE_TOO_EARLY, RUNNER_KEY_INHERITED, RUNNER_KEY_MODE_ROOT_ORG",
              "409",
              "The org's connector signing key can't be used or changed as asked (see Secret rotation)"
            ],
            [
              "RUNNER_KEY_CONFIRMATION_MISMATCH",
              "400",
              "A key revoke's typed confirmation isn't the end of the active key id"
            ],
            [
              "RUNNER_DEPLOY_UNSUPPORTED, DEPLOY_RUNNER_REQUIRED, RUNNER_NOT_DEPLOYABLE, ALREADY_DEPLOYED, DEPLOY_IN_PROGRESS, DEPLOY_REGION_NOT_ALLOWED, TOOLCHAIN_TOO_OLD_FOR_DEPLOY, DEPLOY_NOT_CANCELLABLE",
              "409",
              "A deploy through a connector can't start or be cancelled. details carries the specifics (runners, reason, requestId, regions, toolchainRelease)"
            ],
            [
              "DEPLOY_RATE_LIMITED, TOO_MANY_DEPLOYS",
              "429",
              "DEPLOY_REQUESTS_PER_HOUR for the org, or MAX_ACTIVE_DEPLOYS_PER_RUNNER on the connector"
            ],
            [
              "DEPLOY_GRANT_INVALID",
              "401",
              "The deploy job's grant or session was refused (details.reason)"
            ],
            [
              "RUNNER_UPGRADE_UNSUPPORTED, RUNNER_UP_TO_DATE, RUNNER_UPGRADE_TARGET_UNKNOWN, RUNNER_UPGRADE_TOO_NEW, RUNNER_BUSY",
              "409",
              "A connector self-upgrade can't start: the connector does not report upgrade:1 (set up without --self-upgrade), already runs the target, the org's toolchain release names no stable target, the target release is younger than 24 hours (details.upgradeAvailableAt), or a deploy, undeploy or connection inspection is in flight on it"
            ],
            [
              "RUNNER_UPGRADE_RATE_LIMITED",
              "429",
              "The org already requested 3 connector upgrades this hour (the limiter fails closed)"
            ],
            [
              "RUNNER_UPGRADING",
              "409",
              "A deploy routed to a connector whose self-upgrade is requested or running. Deploy again once it finishes; the deploy-target reason is runner_upgrading. A purge sends such a connector no undeploy: it is refused 409 with details.stackRetainedReason runner_upgrading until the upgrade finishes. Runs, stops and reads keep working"
            ]
          ]
        },
        {
          "type": "text",
          "content": "A connector's own answers (recorded on the run request as its errorCode): SIGNATURE_INVALID (401); RUNNER_REFUSED, RUNNER_PERMISSION_DENIED, DEPLOY_NOT_ENABLED, SOURCE_REGION_NOT_ALLOWED (403); PIPELINE_NOT_FOUND, DEPLOY_BUILD_NOT_FOUND, SOURCE_CONNECTION_NOT_FOUND, INSPECT_BUILD_NOT_FOUND (404); AMBIGUOUS_PIPELINE, PIPELINE_NOT_TAGGED, PIPELINE_IDENTITY_MISMATCH, PIPELINE_ALREADY_DEPLOYED, SOURCE_CONNECTION_NOT_AVAILABLE, SOURCE_CONNECTION_WRONG_ACCOUNT, SOURCE_CONNECTION_WRONG_REGION, SOURCE_CONNECTION_WRONG_PROVIDER, GITHUB_TOKEN_MISSING, INSPECT_REGION_UNSUPPORTED, INSPECT_BUSY (409); RUNNER_ERROR (500). To the self-upgrade actions (recorded on the upgrade as its errorCode): UPGRADE_NOT_ENABLED (403), UPGRADE_BUILD_NOT_FOUND (404), UPGRADE_IN_PROGRESS, UPGRADE_VERSION_REFUSED (409). Only NOT_YET_VISIBLE, DUPLICATE and DEPLOY_BUSY (409) are retried. The platform also records RUNNER_IDENTITY_MISMATCH, RUN_REQUEST_EXPIRED, NO_MATCH and RUNNER_NOT_ELIGIBLE on a request, and UPGRADE_TIMED_OUT and UPGRADE_VERSION_NOT_REPORTED on an upgrade, by itself; they are never an HTTP answer. The upgrade job's own result codes (UPGRADE_INTEGRITY_FAILED, UPGRADE_PROVENANCE_FAILED, UPGRADE_JOB_ERROR, …) are a separate catalog, RUNNER_UPGRADE_ERRORS, never an HTTP answer either: see Result codes."
        }
      ],
      "anchor": "account-connector-codes"
    },
    {
      "id": "related",
      "title": "Related",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Plugin Installing — the install and policy model these codes enforce",
            "API Reference — the endpoints that return them",
            "Plugin Publishing — the publisher and Verified flows"
          ]
        }
      ],
      "anchor": "related"
    }
  ],
  "sourceDoc": "docs/error-handling.md"
};
