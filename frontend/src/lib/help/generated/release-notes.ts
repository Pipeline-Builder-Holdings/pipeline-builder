// GENERATED FROM docs/release-notes.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 94412977deb93a4b7f6fd1f4180bccfaf569a706af3af3327e8018816ab25f97
// SPDX-License-Identifier: Apache-2.0
import { Megaphone } from 'lucide-react';
import type { HelpTopic } from '../types';

export const releaseNotesTopic: HelpTopic = {
  "icon": Megaphone,
  "id": "release-notes",
  "title": "Release Notes",
  "description": "Changes that move a number you already watch: what changed, why, and what you will see",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Changes that move a number you already watch, or change how you create and deploy. Each entry says what changed, why, and what you will see."
        }
      ],
      "anchor": "release-notes"
    },
    {
      "id": "highlights",
      "title": "Highlights",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Ask reads your plugins and knows the platform (December 2026): Ask can now show what a plugin runs and needs (commands, Dockerfile, env, secret names) and which pipelines use it, compare two versions, and explain what one pipeline step really runs and where each variable comes from. It explains features, plans and limits, error codes, your compliance rules, your requests' status, your toolchain release, recent changes and this period's usage. It knows your role, plan and permissions and the page you are on, offers only what you can use, and says why when something is unavailable. Everything is read with your own session, and Ask still only drafts. Reading a plugin no longer changes which version an install records. See What Ask can read and explain.",
            "Create pickers start on your saved key (December 2026): in From prompt, Git URL and the plugin AI Builder, a provider your organization saved a key for is now selected ahead of the Platform model, so generation runs on your own key without picking it each time. With no saved key the Platform model is still the default. Ask now answers only with the Platform model: it never uses a saved key or one you type, has no provider or model setting, and offers help topics only while the Platform model is off (a question naming a provider, model or key is refused with 400). See Which model answers and Ask answers only with the Platform model.",
            "Alert destinations: confirmed email, signed webhooks, no lost or doubled alerts (December 2026): a new email alert destination receives nothing until its owner clicks the emailed confirmation link (a member's own address is confirmed at once), and Send test is limited to once a minute per destination. Webhook alert destinations and the quota quota.threshold webhook are now signed (X-PB-Timestamp + X-PB-Signature, secret shown once, Rotate secret); compliance and plugin-security webhooks use the same timestamped signature. The alert relay delivers in parallel, answers 503 when a delivery fails so Alertmanager retries, and never re-sends what already went out; a resolve then re-fire pages again. See Alert destinations.",
            "Expansion offers: one-click unsubscribe and full recall (December 2026): offer email carries a one-click unsubscribe that turns offers off for the account; withdrawing or expiring an offer also removes its inbox notice, and an account that turned offers off no longer sees its open offer. Billing admin's Offers tab filters by account, status, reason, source and date, and shows how many offers went out while the frustration signal was degraded. The frustration signal reads only orgs with AI on, includes replies on recently updated cases, and holds an offer back on a low satisfaction score or an overdue first response without asking the model.",
            "One Platform model, and your own key for every provider (December 2026): the deployment's own model on Amazon Bedrock is the default while it is on; while it is off or outside its schedule window, you choose a provider and key, Amazon Bedrock included. See Which model answers",
            "Storage & cleanup overview (December 2026): Usage & billing → Storage & cleanup shows your storage against its quota, an estimate after cleanup, old plugin versions, recently deleted items with when they are permanently deleted, attachments and report snapshots, and links to the tool for each. Operators also see toolchain cleanup and registry GC history. The near-quota banner links to it. See Quotas.",
            "Upgrade account connectors from the dashboard (December 2026): a new Account connectors page shows each connector's version against your organization's toolchain release, and a connector set up with --self-upgrade upgrades itself in its own AWS account after an admin clicks Upgrade, or several at once with Upgrade all. The page is now the one place to view and manage connectors, and \"pipeline runner\" is now called \"connector\" throughout. Operators get a Runner fleet view.",
            "Create and deploy from the dashboard (December 2026): a pipeline generated from a Git URL or a prompt picks its source connection from the deploy account, is checked before it is created, and deploys through a pipeline runner without the CLI.",
            "Reporting accuracy (November 2026): several dashboard numbers are now counted more strictly, so some will move. Published stakeholder reports do not change.",
            "New on Pipelines → Failures: your own error patterns by category, flaky stages, and failures grouped per pipeline.",
            "Unknown lead time is explained: the DORA lead-time card says why it could not be measured and how to fix it.",
            "Flagged plugins are fixed automatically: after the nightly rescan, the platform rebuilds or library-patches a flagged plugin version, proposes or publishes the fix as the next version, and moves pipelines onto it in waves with automatic rollback.",
            "Delete a whole plugin: Delete plugin removes every version of a name at once, with a preview, and restores or purges it as one batch.",
            "Unused plugin versions are tidied: a weekly digest lists plugin versions nobody has used for 90 days, each with a Keep link. Turn on automatic tidying to deactivate and later delete them; nothing changes until you do."
          ]
        }
      ],
      "anchor": "highlights"
    },
    {
      "id": "before-you-deploy-this-release",
      "title": "Before you deploy this release",
      "blocks": [
        {
          "type": "text",
          "content": "Check these before you roll the release out, and watch the last one straight after."
        },
        {
          "type": "list",
          "items": [
            "Every org that runs pipelines needs an active 7.0.0 account connector, the system org included. Connectors are the only way the platform starts and stops pipelines. An org without an active connector at version 7.0.0 or later in the pipeline's account cannot run: Run answers NO_RUNNER and the run fails. Check the Account connectors page in each org (system org too) and install or upgrade a connector before deploying. MIN_RUNNER_VERSION (Environment Variables) is the oldest version the dispatcher accepts.",
            "Some data starts with this release. These are collected only from the moment this release is deployed, so charts and reports that use them are empty or partial for periods before it. Nothing is backfilled:",
            "approval categories;",
            "CodeBuild queue and provisioning phases;",
            "AI draft outcomes (accepted or discarded) and AI call counts;",
            "runner accepted_at, the time a runner accepted a start or stop request. The Delivery report's runner latency is exact for requests with it and estimated for older ones, and it says which.",
            "Set the Platform model in .env and remove any provider keys from it. PLATFORM_MODEL_ENABLED is required; the deploy and every service refuse ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY, XAI_API_KEY, AWS_BEARER_TOKEN_BEDROCK and the removed AI default, failover and schedule settings. With Bedrock, enable the models in the Bedrock console first; smoke check 5 warns when the grant or the model access is missing. See The Platform model.",
            "After deploying, watch for the first successful storage snapshot. The registry's push gate reads per-org storage from a background snapshot. Until the first run completes, storage reads as unknown, and an org with a storage cap cannot push images (the gate fails closed). Confirm that registry_storage_snapshot_last_success_timestamp_seconds appears and advances, and that RegistryStorageSnapshotStale does not fire. See Deploy Operations for the snapshot's signals."
          ]
        }
      ],
      "anchor": "before-you-deploy-this-release"
    },
    {
      "id": "december-2026-one-platform-model-and-your-own-key-for-every-provider",
      "title": "December 2026: one Platform model, and your own key for every provider",
      "blocks": [
        {
          "type": "text",
          "content": "Every AI feature now runs on one of two things: the deployment's own Platform model, or a key your organization brings. The Platform model is the default while it is on; while it is off, you choose a provider and key, and nothing is picked for you."
        },
        {
          "type": "text",
          "content": "What changed"
        },
        {
          "type": "list",
          "items": [
            "Ask: honest about short answers and failing tools. A tool that fails now shows on the wire (tool-error), in ask_tool_calls_total and on the audit row; an answer cut at the output cap or out of agent steps says so (incomplete, ask_turn_incomplete_total). The agent declines a draft it has no time left to finish before charging for it, its list tools take name/project/keyword filters, and template drafts get the pipeline output cap. Questions alone count toward the per-org Ask limit (the panel's probes are free), ASK_AGENT_ENABLED=false now refuses questions with 503 ASK_DISABLED, and availability names the org's saved-key providers. Failed AI calls carry a bounded code on ai_requests_total and the audit row, with new PlatformModelThrottled and BedrockProxyCallsRefused alerts. Schedule windows are now evaluated across DST changes by when the cron actually fires.",
            "AI generation and plugin builds: safer drafts, and builds you can cancel. A generated plugin's Dockerfile is editable and is linted again on deploy (422 PLUGIN_LINT_FAILED lists each broken rule; nothing is reserved). Every generation now names the plugins its draft needs that you do not have (missingPlugins), reports the tokens a failed or abandoned generation spent, and AI streams stay open behind gateways with a keepalive. The prompt's plugin list is bounded (PIPELINE_AI_MAX_PROMPT_PLUGINS, PIPELINE_AI_MAX_PROMPT_PLUGIN_CHARS), placeholder confirms are capped per org (PIPELINE_PLACEHOLDER_CONFIRMS_PER_MIN), and placeholders are lint-clean plugin-base images. A runner deploy re-checks the pipeline's plugins (409 PIPELINE_PLUGINS_UNRESOLVED) and warns about placeholders. Every repository read for a generation is audited as pipeline.repository.analyze. Plugins → Failed builds gains Active builds: your queued and running builds, each with Cancel (plugin.build.cancel; a cancelled build returns its plugin slot).",
            "Pipelines: operations settings and CodePipeline limits are checked before deploy. Create, update and validate check the aws:cdk: operations metadata (schedule expression, KMS key and SNS topic ARNs, log retention, pipeline variables) and refuse a bad value with 400 PIPELINE_OPERATIONS_INVALID naming each key; settings that will do nothing (notification events with no topic, an unknown event name, execution events or metrics with no topic) come back as warnings, and the validate checks gain an operations stage. The synth applies the same checks. Metric alarms now notify the pipeline's SNS topic, and execution events no longer send a second notification for the same change. A pipeline is limited to 45 stages and 49 steps per stage (400 PIPELINE_LIMIT_EXCEEDED), so CodePipeline never splits a stage into renamed .1/.2 parts.",
            "Account connectors: refused events are visible and alarmed. An event the reporting API refuses no longer holds back the rest of its batch, is counted as refused in the connector's ingest health (shown on the reports page and the setup status), and a 401 storm re-exchanges the key once. The connector stack adds alarms for refused events, events-Lambda errors and a dead-letter message past the 6-hour redrive ceiling; infra setup-account --alarm-topic <sns-arn> sends them to your topic.",
            "CLI. Platform reads retry a dropped connection or a 502/503/504 up to 3 attempts (never a write). report gains update, delete, runs, redeliver, links, link-revoke, recipients and --json, sends the cadence on create, checks its choices, and report pdf will not overwrite a file without --force. infra redrive-events shows the DLQ's oldest-message age and gains --peek and --json. pipeline register drains only the pending intents of the current platform and org, drops one whose pipeline is gone, skips those older than 30 days, and gains --list-pending and --discard. infra provision warns about --admin-password, forwards PLATFORM_PASSWORD and accepts --admin-password-stdin; its AI calls stop after AI_TIMEOUT_MS (60 s).",
            "Report AI summaries are grounded and kept. A report's executive-summary draft now sees each figure's change against the previous period and is told to hedge figures from a small sample; a definition or pipeline name can no longer carry instructions into the prompt; and a draft that restates a number the report does not hold (including a rounded or unsigned one) is still discarded. A scheduled draft is stored on the run as AI draft (not reviewed), which the lead can use or dismiss (PUT .../notes with aiDraft: null); a refused one is stored as aiDraftRefusal and the ready-for-review notice says why. The member PDF no longer prints an unreviewed draft. Drafting a superseded run answers 409, and a rollup you may not see answers 403. New metrics: report_summary_total (by outcome, trigger, provider and prompt version), report_compose_duration_seconds and a source label on report_pdf_render_duration_seconds; ReportSummaryUngroundedHigh warns when over 30% of answered drafts in an hour are discarded.",
            "Compliance previews and scans are bounded. Impact preview is limited to 10 per minute per organization (dry runs with sampleAttributes to 60) and stops when you close the dialog. A scan counts each target first (refusing one over the entity bound before it reads anything), then reads it in pages of the columns rules use, so progress shows a real total; scan time is recorded as compliance_scan_duration_seconds.",
            "Registry deletes ask for a recent sign-in. Deleting a tag needs a sign-in from the last 15 minutes (401 REAUTH_REQUIRED otherwise), deleting a whole repository also takes a step-up, and a real garbage-collection run takes a step-up (a dry run does not). The image list now fills each page from later catalog pages when tags you cannot see are filtered out, instead of showing a short or empty page.",
            "Ask answers read like documentation. A finished answer renders its code blocks (with a copy button), inline code, bold text, lists and links; links go only into the dashboard or the docs site, and any other link shows as plain text. Each answer has a Copy button, and after a thumbs-down you can say why (Wrong, Outdated, Didn't answer), recorded as ask_feedback_reason_total and audited without any text you typed. An answer that drafted something says, after you reopen Ask, that the draft was not kept. The panel now says \"The assistant only reads and drafts — you apply changes yourself\", and a failed answer is announced to screen readers once.",
            "AI provider settings check keys and explain the default. Settings → Organization → AI providers shows whether the Platform model is the members' default (or why not), has a Test key button for each saved key, and tests a new key before saving it: a key the provider rejects is not saved. You can move an Amazon Bedrock key to another region without pasting the key again. The page shows a loading state instead of \"No AI providers configured yet\" while it reads, keys inherited from a parent organization, a key that can no longer be decrypted, and when each key was saved and last used.",
            "Billing pages say what they know. An organization with no subscription sees \"You're on the free Developer tier\" with Choose a plan on the Overview. The annual saving badge is computed from the plan prices. A plan change shows no price until it is priced (up to 3 seconds) instead of the list price followed by your discounted one. Billing history loads when you open the tab and shows each event's amount, code and period. Add-ons, usage and invoices show a loading state instead of an empty one.",
            "Accessibility and dates. Every tab bar has an accessible name, the reports auto-refresh says which interval is on, and dates across the dashboard use one format, showing \"—\" instead of \"Invalid Date\".",
            "Frontend: stalled streams, help loading and page gates. A streamed AI response (Ask, pipeline and plugin generation) that sends nothing for NEXT_PUBLIC_STREAM_IDLE_TIMEOUT_MS (2 minutes), or whose response never starts within NEXT_PUBLIC_API_REQUEST_TIMEOUT_MS, now ends with \"The assistant stopped responding\" instead of spinning until you press Stop, and one cut off before it finished says so instead of showing a partial answer as complete. Help and the Ask drawer's help topics show Retry when the help topics fail to load (for example right after a frontend rollout) instead of loading forever. The runner fleet, signing keys, cascade, toolchain and ecosystem pages say \"only available in the system organization\" when opened from another organization, and the org switcher leaves them on a switch; billing pages say billing is not enabled when it is off. A GET that answers 503 with a Retry-After over 5 s, or with resumesAt, fails at once with the wait instead of retrying twice, and a short Retry-After is honoured. The dashboard home's unread count follows the sidebar badge. Sign-in, sign-up, password, invitation, device approval, callback and AWS Marketplace pages now have a main landmark and a page heading. The CSP adds frame-src 'none', child-src 'none' and manifest-src 'self'; the /client-errors relay logs a client_error_relay line for each minute it dropped or failed to forward reports.",
            "Org AI settings follow teams, and changes land at once. A parent organization that turns AI off turns it off for its teams (a team cannot turn it back on: 409 ORG_AI_DISABLED_BY_PARENT), and a team without its own key uses its parent's. Saving keys or the switch now reaches every AI service immediately through Redis instead of after the cache TTL. Settings → AI providers can test a key before or after saving (POST /organization/ai-config/test), reports a saved key that no longer decrypts (ORG_AI_KEY_UNREADABLE) and when each key was saved and last used, and refuses a key with whitespace or under 20 characters. Platform now answers a wedged request 503 at REQUEST_TIMEOUT_MS like every other service, and approving a domain join request or changing a domain's join mode follows the org's \"administrative actions require MFA\" policy (the mode change and deleting a domain also take a step-up).",
            "API and data layer. Reusing an Idempotency-Key with a different request body now answers 422 IDEMPOTENCY_KEY_REUSED instead of running the mutation a second time, and a response over IDEMPOTENCY_MAX_BODY_BYTES (256 KiB) is replayed as its status alone (Idempotency-Replayed: body-omitted). Tenant transactions now also bound idle time (DB_IDLE_IN_TX_TIMEOUT_MS, 60 s) and lock waits (DB_LOCK_TIMEOUT_MS, 10 s); a lock wait that times out answers 503 with Retry-After. With a read replica configured, list and report reads now reach it and no longer pin the org to the primary. Rate limiters that fail open and quota refunds that fail are counted and alerted (ApiRateLimitStoreFailingOpen, QuotaDecrementFailures). Purging an org suspends its plugin publisher and drops its queued notifications, and delivered ecosystem notifications are pruned after ECOSYSTEM_NOTIFICATION_RETENTION_DAYS (30). Requests that name a model or apiKey without a provider are refused on the field.",
            "Ask has its own schedule. ASK_AGENT_SCHEDULE_ENABLED, _TIMEZONE, _UP and _DOWN give Ask a weekly window of its own, beside the Platform model's and with its own time zone: for example, the Platform model Monday to Friday and Ask on Wednesday and Friday only. It is off by default (Ask available 24/7) on every target, with a commented Wednesday and Friday 08:00-17:00 America/New_York example; while it is on, _UP and _DOWN are required and _TIMEZONE defaults to America/New_York. Only ask-agent reads them, and ASK_AGENT_SCHEDULE_ENABLED=true is refused at deploy and at boot while ASK_AGENT_ENABLED=false or the Platform model is disabled, since Ask answers only with the Platform model. Outside the window Ask takes no questions: GET /ask-agent/availability answers reason: 'ask-scheduled-off' with resumesAt, and the question routes answer 503 ASK_SCHEDULED_OFF before anything is reserved or charged. Help topics stay available. Inside it, the Platform model's own window still applies on top. Pipeline and plugin drafts and offers sentiment follow only the Platform model's schedule. Refusals count as ai_requests_total{outcome=\"ask_scheduled_off\"}, never as errors. See Ask's own schedule.",
            "ASK_UI_MODE is replaced by ASK_AGENT_ENABLED. true (the default) offers the Ask agent; false offers help topics only, with no question box and no model calls. It must be exactly true or false, and anything else refuses the platform's startup. The ask-agent service still runs with it false, because it also hosts the Bedrock proxy that message and plugin use. /config reports it as the boolean askAgentEnabled. See Assistant surface.",
            "The Platform model's window has no default. With PLATFORM_MODEL_SCHEDULE_ENABLED=true, PLATFORM_MODEL_SCHEDULE_UP and _DOWN are now required: the deploy stops with an error naming the missing one, instead of quietly using Monday to Friday 07:45-17:00. _TIMEZONE still defaults to America/New_York.",
            "One Platform model, on Amazon Bedrock. The operator sets PLATFORM_MODEL_ENABLED: the model is provider platform-bedrock, on the deployment's IAM role, with models from AI_BEDROCK_PROFILES or derived from AWS_REGION (global. profiles are refused). The AWS targets ship with it on (ec2: the PlatformModelEnabled stack parameter, --no-platform-model to turn it off); docker and minikube ship with it off, and turning it on there needs both AWS keys in .env. The in-cluster model server, its GPU node pool and its scale CronJobs are gone. Pickers show it as \"Platform model — default\". See The Platform model.",
            "The default rule. While the Platform model is available, it is the default in every picker and for every request that names no provider, even when your organization saved keys. While it is disabled or outside its schedule window there is no default: pickers start on \"Choose an AI provider\", and a request naming no provider is answered 409 AI_PROVIDER_REQUIRED (with resumesAt when it is only scheduled off). Naming the Platform model outside its window is answered 503 PLATFORM_MODEL_SCHEDULED_OFF. An organization's saved key is used only when you pick that provider. See Which model answers.",
            "No failover. A failed call is never retried on another provider.",
            "Bring your own Amazon Bedrock key. Amazon Bedrock joins Anthropic, OpenAI, Google and xAI as a BYOK provider: a long-term Bedrock API key (ABSK…) plus a region, saved under Settings → AI providers or typed in the dialog (providerRegion in the API). Short-term bedrock-api-key- keys are refused. See Use your own Amazon Bedrock API key, with the IAM policy it needs.",
            "A schedule for the Platform model. PLATFORM_MODEL_SCHEDULE_ENABLED, _TIMEZONE, _UP and _DOWN set a weekly window (off by default; empty means off). The services enforce it and nothing is scaled. Open dialogs follow the window: at the close a Platform-model selection is cleared, and at the opening an untouched picker switches to it.",
            "Env cloud keys are refused. The services and the deploy refuse ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY, XAI_API_KEY and AWS_BEARER_TOKEN_BEDROCK, whether the Platform model is on or off, so nobody is served on a provider nobody chose. Only the CLI reads them.",
            "Report summaries use the key you name. A manual draft takes the saved-key provider you choose, and a scheduled report uses its aiProvider setting (no_ai_provider when unset, no_org_key when that key was removed). The model is that provider's catalog default. Summaries never use the Platform model.",
            "Offers sentiment runs on the Platform model. Masked support-ticket text is sent to the Platform model to hold back an offer to a frustrated account. It is metered as internal usage (ai_requests_total, route=\"offers-sentiment\", key_source=\"platform\") and charges no customer. OFFERS_SENTIMENT_ENABLED=false turns it off, and OFFERS_SENTIMENT_MAX_PER_HOUR (default 200) caps it.",
            "Cost controls. PLATFORM_MODEL_MONTHLY_BUDGET_USD creates an AWS Budget on Bedrock spend (eks and ec2). There are no built-in model weights: every model counts 1 unless AI_MODEL_WEIGHTS says otherwise, and the .env.example files ship {\"sonnet\":3} (a Sonnet call reserves 3 aiCalls, Haiku 1). See AI calls.",
            "Plugin on aws/ec2 reaches Bedrock through ask-agent. The plugin pod has no instance-metadata access (it shares a network namespace with buildkitd), so its Platform-model calls go through ask-agent's internal Bedrock proxy, which signs them with its own role.",
            "Alerts page only on the Platform model. AIProviderErrorBurst and AskErrorRatioHigh count only key_source=\"platform\" calls, so a tenant's bad key never pages. The Ask failover alert and the model-server readiness alert are gone."
          ]
        },
        {
          "type": "text",
          "content": "What you will see"
        },
        {
          "type": "list",
          "items": [
            "Operators: the old default-provider, failover and Bedrock opt-in settings are removed; a service refuses to start while one is set, naming it. The in-cluster model server's settings and resources are removed with it, as are Ask's live availability probe (?probe=true, the unreachable reason) and the pipeline service's prompt fitting to a model context window, with the output-failure reason that went with it.",
            "Users: Create pipeline and the plugin AI Builder always draft on the pipeline or plugin service itself, never through the Ask agent. While the Platform model is off, Generate and Regenerate stay disabled until a provider, model and key (and a region for Amazon Bedrock) are set. Ask answers only with the Platform model, so it opens on the help topics with the reason. Outside Ask's own window it opens on the help topics with the message, for example \"Ask runs 08:00-17:00 EST on Wednesday and Friday, and is off right now; back Wednesday at 08:00\"; an open panel re-reads availability at the window's edges, and an answer already streaming finishes.",
            "A provider 401/403 on the Platform model now says an operator must check its Bedrock grant, instead of asking you to check a key you never gave."
          ]
        }
      ],
      "anchor": "december-2026-one-platform-model-and-your-own-key-for-every-provider",
      "subAnchors": [
        "what-changed",
        "what-you-will-see"
      ]
    },
    {
      "id": "december-2026-a-more-reliable-ask-assistant-and-help-search",
      "title": "December 2026: a more reliable Ask assistant and help search",
      "blocks": [
        {
          "type": "text",
          "content": "Ask could report a timed-out answer as a success, kept using a provider that had already failed, and cited a document once per matching section. Help search found nothing for a question typed the way people ask it. This release fixes those and adds alerts for when Ask is unhealthy."
        },
        {
          "type": "text",
          "content": "What changed"
        },
        {
          "type": "list",
          "items": [
            "Bedrock works on EKS for Ask and AI plugin drafts. The opt-in Bedrock grant (AI_BEDROCK_PROFILES, setup.sh phase 5) gave the ask-agent and plugin service accounts a Pod Identity role, but their network policy blocked the node's Pod Identity agent, so every Bedrock call timed out fetching credentials. Both pods can now reach the agent (169.254.170.23, TCP 80), as pipeline already could; the instance metadata endpoint stays closed.",
            "Pinning a default no longer requires a failover list. Phase 5 accepts an empty AI_FAILOVER_PROVIDERS when AI_DEFAULT_PROVIDER is pinned (no failover at all); it still refuses an empty default.",
            "Switching Ask to Bedrock is documented. Switch Ask to Bedrock lists the steps: the pins, the timeouts to reset, and removing the self-hosted model. On Bedrock (weight 1) a how-to answer costs 1 aiCalls and an agent turn at most 3, so the Developer tier's 20 aiCalls is about 7 agent turns a period. See AI calls.",
            "A timed-out answer is an error. An agent turn that runs out of time is reported and recorded as a failure, not as a finished answer, and the tools it was running stop with it.",
            "Failover is billed and followed. When a provider fails and Ask moves to the next one, the attempt reserves its own AI call, usage is recorded against the model that answered, and the tools in that turn (drafting a pipeline, generating a template) use the new provider instead of the failed one.",
            "Long conversations fit the model. Ask trims the oldest history, then the least relevant documentation, to fit the model's context window, and answers 400 only when the question alone is too long. A conversation that starts with an assistant turn, or repeats a role, is tidied before it is sent.",
            "Better grounding. Ask searches your question together with your last message, splits long sections, and drops weak matches. The docs indexes are no longer cited.",
            "One citation per document. Sources list each document once and open the matching Help topic, at the section when the topic has it.",
            "Stop an answer. A Stop button ends an answer in progress and keeps what was written so far, marked \"(stopped)\". A question that failed goes back into the box, and closing the panel keeps the conversation.",
            "Ask stays usable when the platform model is off. If the self-hosted model is outside its hours or unreachable, the conversation stays on screen with a notice, and Use your own API key lets you continue with a provider that accepts a key. The key field is hidden for providers that use the platform's AWS role.",
            "Accessibility. The message box keeps focus while an answer streams, Enter no longer sends while an input method is composing, and errors are announced to screen readers.",
            "Org settings changes that partly applied retry only the parts that failed. A proposal that would copy a stored secret to a new place says so.",
            "Help search understands questions. Filler words (\"how\", \"do\", \"my\") are ignored, words match at their start, plurals and -ing/-ed/-ion endings fold together, and when no topic has every word the closest ones are shown. A title match ranks above a heading or body match. A short term such as ci matches only the whole word.",
            "Every Help topic comes from the docs. Getting Started, Pipelines, Pipeline toolchain, Plugins, AI Generation and Registry are now docs (Getting Started, Pipelines, Pipeline Toolchain, Plugins, AI Generation, Registry), so Ask can cite them, and their content was brought up to date. The Help page's What's new feed is built from these release notes.",
            "New alerts. AskErrorRatioHigh (more than a quarter of Ask turns failing), AskLatencyHigh (slow answers), AiCallsQuotaDenialsHigh (many AI calls refused by quota), AskFailoverHigh (Ask often failing over to another provider) and, on aws/eks and aws/ec2 where the self-hosted model runs, AskModelNotReady. A turn refused because the self-hosted model is scheduled off is recorded as scheduled_off, not as an error, so it does not trip the error alert. New metrics: ai_failover_total, ask_retrieval_hits, ask_retrieval_empty_total, ai_ttft_seconds and ask_docs_index_chunks. See Ask metrics and alerts."
          ]
        },
        {
          "type": "text",
          "content": "What you will see"
        },
        {
          "type": "list",
          "items": [
            "A Stop button while Ask is answering, and one source row per document.",
            "Help search results for questions such as \"How do I generate a pipeline from a Git URL?\".",
            "New Ask and AI quota alerts in Alertmanager, and an Ask health row on the Product health dashboard (Ask requests by outcome, aiCalls quota denials and failovers)."
          ]
        }
      ],
      "anchor": "december-2026-a-more-reliable-ask-assistant-and-help-search",
      "subAnchors": [
        "what-changed-1",
        "what-you-will-see-1"
      ]
    },
    {
      "id": "december-2026-a-security-step-always-stops-the-pipeline",
      "title": "December 2026: a security step always stops the pipeline",
      "blocks": [
        {
          "type": "text",
          "content": "What changed"
        },
        {
          "type": "list",
          "items": [
            "A security plugin's step always fails the pipeline when its scan fails, and the platform now says so instead of overriding quietly. failureBehavior: warn or ignore on such a step is refused with 400 FAILURE_BEHAVIOR_NOT_ALLOWED on pipeline create, update, bulk and Check, on template create and update, on plugin upload and plugin validate; template instantiate reports it as a warning. See Error Handling.",
            "AI drafts never set it: a model's warn on a security step is removed with a visible note.",
            "Whether a plugin is a security plugin is fixed per plugin (org and name). A category edit, an upload or re-upload of any version, a bulk update, an ecosystem submission or a publisher listing version that would move a plugin into or out of security is refused with 409 PLUGIN_CATEGORY_LOCKED (bulk update skips the row with reason category_locked); publish it under a new name instead. The dashboard disables the category options that would flip it.",
            "A plugin whose name or keywords look like a scanner but whose category isn't security uploads with a warning, so a scanner can't miss the rule by being filed under another category.",
            "Scan threshold floors. A security plugin spec can declare policyEnv: for each threshold variable, the weakest value a step may set (a severity level, a list that must include certain values, or a numeric ceiling). A pipeline or template whose step env sets a weaker value, from any place a step's env can come from, is refused with 400 SCAN_THRESHOLD_BELOW_FLOOR. See What \"always fails\" covers.",
            "Security plugins fail on findings by default: Trivy fails on HIGH and CRITICAL (TRIVY_FAIL_ON), Semgrep runs with --error, Checkmarx fails on critical and high, Veracode on Very High and High, and TruffleHog with --fail. The 18 security plugins with threshold settings are new patch versions declaring their floors.",
            "Re-running init-platform.sh with sample templates on refreshes the system org's samples from deploy/samples/templates (the loader updates a template that already exists instead of skipping it).",
            "The 27 security plugins that declared failureBehavior: warn are new patch versions declaring fail. What runs is unchanged.",
            "The sample templates don't set warn on their scan steps, and pin the new plugin versions.",
            "Go 1.27.5 across the plugin fleet. Go 1.27.4's standard library has two vulnerabilities that govulncheck reports in any Go code reaching net/http or encoding/json (GO-2026-7052 in net/http/internal/http2, GO-2026-7038 in encoding/json), so the gin-golang sample failed its scan. plugin-go-base and every Go builder image (the plugin and image-registry services, and the trivy, kubectl, rain, dockle and k6 builds) now use go1.27.5. The 23 plugins built on them are new patch versions (go-compile 1.0.4, go 1.0.4, go-test 1.0.4, gosec 1.0.5, govulncheck 1.0.5, golangci-lint 1.0.4, snyk-go 1.0.6, sonarcloud-go 1.0.4, git-secrets 1.0.7, checkmarx 1.1.7, dependency-check 1.0.7, docker-lint 1.0.7, trivy 1.1.6, docker-build 1.1.6, ecr-push 1.1.5, terraform 1.2.6, pulumi 1.0.5, cloudformation 1.0.6, kubectl-deploy 1.1.5, helm-deploy 1.1.5, azure-deploy 1.0.3, gcloud-deploy 1.0.5, k6 1.0.5), and the sample templates pin them.",
            "All seven sample templates pass their own checks. Four samples (axum-rust, gin-golang, rails-ruby, react-javascript) built third-party demo repositories with vulnerable dependencies, an unformatted file, an unhandled error and an end-of-life Rails, so their security or build steps stopped them. They now build forks under pipeline-builder-holdings with those fixed; nothing is suppressed and no threshold changed. Re-run init-platform.sh with sample templates on (or deploy/bin/load-templates.sh) to refresh the system org's copies. The template READMEs no longer say the security steps only warn.",
            "A shorter Pipeline toolchain list. Settings → Organization → Pipelines → Pipeline toolchain, and the pipeline editor's Toolchain selector, now show only the releases that matter to your organization (the platform default, your own or inherited default, the release you run now, every release a pipeline pins, the one selected, your canary and anything newer); the older rest wait behind Show N older releases, 20 at a time. Deprecated and yanked releases appear only while your default, the platform default or a pin uses them, badged, with a warning on your default. Deprecating the current platform default is now refused with 409 TOOLCHAIN_DEFAULT_NOT_DEPRECATABLE. A scan line appears only where it differs from the platform default's, and a release with more fixable findings than the default is marked More vulnerabilities than the default. In the system organization, toolchain:operate holders get Manage releases and Clean up old releases links to the Toolchain console. GET /plugins/toolchain/org-default adds pinnedReleases, and GET /plugins/toolchain/eligible adds retiredInUse. See Pipeline toolchain default.",
            "Scan-step exemptions (the break-glass): request, approve and revoke them on the pipeline's Plugin security tab, approve them in the queue under Compliance → Settings → Scan-step exemptions, or use pipeline-manager exemption list | request | revoke (approving needs the dashboard: an MFA session and a passkey step-up). The API: GET /pipelines/step-exemptions, GET/POST /pipelines/:id/step-exemptions, PUT …/:exemptionId/review and DELETE …/:exemptionId, audited as pipeline.step_exemption.*, with an Exemptions quick filter on the audit page. A person must ask (a service account or access key is refused), approvers are told in their inbox, the requester hears of the decision and again two days before the expiry, and the Security report lists the exemptions in force. Synth, including a connector's deploy, reads the active ones; if it can't, every security step blocks as usual.",
            "System org settings are shown only to super admins. Only super admins can change the system organization's own settings, members, Roles, service accounts and SSO; an Admin Role held inside it grants none of that. The dashboard used to show those cards to a system-org Admin who isn't a super admin anyway, and each one said \"You can only view the policy of an organization you administer\". They are now hidden for such a user: Settings → Organization's General, Security and Data sections, the Single sign-on page, the Members → Teams tab, the Security → Service accounts tab and the org two-factor and SSO links in the security summary. The member list and Roles stay readable, without the add, remove, deactivate, transfer and Role-edit controls. Restore in All organizations is offered only to super admins. Super admins in the system org, and admins of every other org, see no change.",
            "Amazon Bedrock is an explicit, scoped choice. Bedrock is offered only when an operator opts in (AI_BEDROCK_PROFILES, or BEDROCK_ENABLED locally), and only the listed inference profiles. The self-hosted model is the default unless AI_DEFAULT_PROVIDER names another. GET /pipelines|/plugins|/ask-agent/providers report that effective default (default: { provider, model, available, configured }), and the dashboard's pickers follow it: the organization's own key first, then that default, never another platform provider because it sorts first. Failover reaches Bedrock only when AI_FAILOVER_PROVIDERS lists it (none at all when a default is set and the list is empty), and a request's own fallback list can only narrow it. Repository descriptions, topics and language names are masked for every AI consumer, including Ask's plugin-from-repo tool. A misconfigured default logs a warning at boot and shows Ask as needing an operator, naming only the setting. On EKS, setup.sh phase 5 grants the pipeline, plugin and ask-agent service accounts bedrock:InvokeModel on exactly those profiles (refusing global. profiles, resolved in the services' AWS_REGION, in the caller's AWS partition), and opting out or shutdown.sh removes the grant. The AWS manifests pin AI_DEFAULT_PROVIDER, AI_DEFAULT_MODEL and AI_FAILOVER_PROVIDERS; set them there, not in .env (setup refuses them in .env). EC2 has no Bedrock grant and refuses the Bedrock settings. The CLI's --ai-provider bedrock counts as the opt-in and keeps Claude Sonnet 5.5. Bedrock's catalog leads with Claude Haiku 5.5; Haiku 4.5 is no longer offered."
          ]
        },
        {
          "type": "text",
          "content": "What you will see"
        },
        {
          "type": "list",
          "items": [
            "A pipeline whose scan fails is red, as before. What changed is that a setting promising otherwise is refused when you save it, rather than silently ignored when the pipeline runs.",
            "To ship past a failing scan, exempt the step: one security step of one pipeline, for at most 14 days, with a reason, approved by a second person with compliance:write (the sole member of a single-seat account may approve their own). The scan keeps running and reporting; its failure stops blocking from the next run until the exemption expires or is revoked. An exempted step page shows an Exempt until badge. The exemption covers the plugin, version and image the step ran when it was requested: change any of them and the step blocks again. See Getting past a failing scan."
          ]
        }
      ],
      "anchor": "what-changed-2",
      "subAnchors": [
        "what-you-will-see-2"
      ]
    },
    {
      "id": "december-2026-upgrade-account-connectors-from-the-dashboard",
      "title": "December 2026: upgrade account connectors from the dashboard",
      "blocks": [
        {
          "type": "text",
          "content": "Upgrading an account connector used to mean finding someone with AWS credentials for its account and re-running setup-account with a newer CLI, and nothing told you a connector was behind. Now the dashboard shows which connectors are behind, and a connector you opt in upgrades itself."
        },
        {
          "type": "text",
          "content": "What changed"
        },
        {
          "type": "list",
          "items": [
            "Account connectors page. Account connectors (org_settings:write) lists your organization's connectors with their version, the version they should run and their health. \"Latest\" is the pipeline-manager version of your organization's effective managed toolchain release, so it moves when your toolchain release does. A connector shared by a parent org is shown read-only.",
            "Opt-in self-upgrade. pipeline-manager infra setup-account --self-upgrade adds an upgrade CodeBuild project to the connector's stack. An admin's Upgrade click (step-up) asks the connector to upgrade to a version number; the job in your account installs it only from registry.npmjs.org, only when its checksum, npm registry signature and build provenance (this repository's release workflow) verify, and only once the release is at least 24 hours old (--self-upgrade-min-release-age). It renders the new stack template in a sandbox without credentials, refuses any change to the upgrade machinery or the connector's IAM shape, and then updates the stack and the function code. See Self-upgrade.",
            "Dry run. pipeline-manager infra upgrade-check --account <id or name> runs every check of an upgrade with your own AWS credentials and prints the CloudFormation change summary, changing nothing.",
            "Upgrading by hand is guided. A connector without self-upgrade, or an upgrade that needs a person, shows the exact setup-account command to run, with the connector's settings filled in.",
            "Runner fleet (operators). Runner fleet (system org, orgs:read) lists every organization's connectors against that organization's own target, with filters for outdated, upgrading, failed upgrades and unreachable connectors. It never shows a Function URL or an AWS account id.",
            "Connectors report their built-in version. The connector's functions report the version compiled into their code; the stack no longer sets RUNNER_VERSION.",
            "One place to view and manage connectors. Account connectors now holds everything that was under Settings → Organization → Pipelines → Pipeline runners, which shows only a one-line summary (N connectors · default X · Manage connectors →). Each row expands to the connector's details and actions; a ranked Status column (Account changed, Unreachable, Reporting failing, Deploys off, Setup not finished, Healthy) sorts problems first; filters for Needs attention, Update available and Shared with this team, and Show revoked; a page-wide banner when a connector is not answering; Connector settings (the signing key) and Install a connector open on the page; /dashboard/runners?connector=<id> opens one connector's row, and pipeline-page errors and the deploy panel link to it; while a connector upgrades, its changes are locked, with the reason shown. See The Account connectors page.",
            "Upgrade all. With two or more of your own connectors upgradable with one click, Upgrade all upgrades them behind one step-up through the new POST /pipelines/runners/upgrades route, which answers with a result per connector (its upgrade, or why it could not start) and audits each connector's pipeline.runner.upgrade.request with a shared batchId. See Upgrading from the dashboard.",
            "\"Pipeline runner\" is now \"connector\". The dashboard and the docs call it an account connector, or connector. API fields (runnerId, …), error codes (NO_RUNNER, …), routes (/pipelines/runners/…), environment variables and CLI names are unchanged.",
            "Labelled in the AWS console. Every resource of a connector's stack is now described as a Pipeline Builder account connector and tagged pipeline-builder:component=account-connector, so it is recognizable in IAM, Lambda, CloudWatch and cost reports. Names are unchanged (the pipeline-builder-runner-<id> stack, RunnerRole, RunnerFunction), so nothing is replaced; an installed connector picks up the labels at its next upgrade. AWS Deployment lists which names still say runner."
          ]
        },
        {
          "type": "text",
          "content": "What you will see"
        },
        {
          "type": "list",
          "items": [
            "Account connectors in the organization section of the sidebar, with Update available on a connector that is behind, and Upgrade all when two or more can be upgraded.",
            "One-click upgrade available from <time> for a release younger than 24 hours.",
            "A notification when an upgrade finishes, with the failure's title and, when someone must act in AWS, the command to run.",
            "While a connector is upgrading, deploys through it answer 409 RUNNER_UPGRADING; runs and stops keep working.",
            "Audit events pipeline.runner.upgrade.request and pipeline.runner.upgrade.complete.",
            "Releases up to 6.5.25 were published without provenance, so the first release a connector can upgrade itself to is the first one published by the updated release workflow.",
            "A failed run says why. The Failure column on a pipeline's Runs tab used to show — for every failed run. It now shows the reason: a refused plugin's code and message, or for an ordinary build failure, the failed action's error message labelled with its failure category (for example build). Runs recorded before this release show their reason too.",
            "docker-build pushes to the platform image registry by default. REGISTRY_TYPE now defaults to platform (it was ecr). The image goes to your org's namespace in the platform registry as apps/<IMAGE_NAME>, using the org's registry-push key, so it needs no registry or credentials of your own. A mistyped type such as DOCKER_HUB is read as dockerhub. An unknown type or missing credentials now fail the step before the build, instead of at docker push."
          ]
        }
      ],
      "anchor": "december-2026-upgrade-account-connectors-from-the-dashboard",
      "subAnchors": [
        "what-changed-3",
        "what-you-will-see-3"
      ]
    },
    {
      "id": "december-2026-create-and-deploy-from-the-dashboard",
      "title": "December 2026: create and deploy from the dashboard",
      "blocks": [
        {
          "type": "text",
          "content": "Generating a pipeline used to end at a saved config: you then created an AWS CodeConnections connection, pasted its ARN, and deployed with the CLI. Now the create dialog takes the pipeline all the way to a deployed one."
        },
        {
          "type": "text",
          "content": "What changed"
        },
        {
          "type": "list",
          "items": [
            "The source connection comes from the deploy account. The review's Source connection lists the AWS CodeConnections connections the Deploy with runner's account has for the repository's host, plus the stored GitHub token on github.com and a pasted ARN. A connection still pending or in error links to its page in the AWS console, and Check again picks it up once it is available. The From prompt tab gets the same picker for a GitHub repository. See Developer Guide: AI Prompt.",
            "Private repositories can be read. Generate from a Git URL reads a private repository with a token you paste for that one read, the stored GitHub token (inside your account, through a runner) or a CodeConnections connection, or generates from the URL alone.",
            "A Check before you create. The review checks the draft as you edit it (source, plugin contracts, compliance rules, quota, an existing pipeline for the project) and says what would refuse the create. You can remove any generated step or stage, with Undo.",
            "Create only, or Create and deploy. Create only is the main action; Create and deploy deploys through the runner shown under Deploy with. Deploying needs a two-factor session: on a password-only sign-in the dialog says Deploying needs MFA with a link to set it up. A runner that can't deploy yet offers Enable deploys in AWS. See Deploying a pipeline through a runner.",
            "A default connector. An organization can name one account connector as its default (Make default on Account connectors, or pipeline-manager infra setup-account --default); deploys, the source connection list and repository reads use it when nobody chooses one. See The default connector.",
            "Pipeline names come from your organization. A pipeline's organization is your org's slug and is set for you; a different one is refused (400 PIPELINE_ORGANIZATION_MISMATCH). Once a pipeline is deployed, nothing that would rename its CodePipeline or stack can change (409 PIPELINE_IDENTITY_FROZEN). See Pipeline naming.",
            "Generated drafts pass the create. The generator no longer writes an IAM role (the pipeline uses the role its synth creates; a refine keeps one you set), writes a network only when you give a VPC ID and then in the typed { type, options } form, and never writes a step's inputArtifact. Anything it has to drop is listed as a warning in the review.",
            "Passkeys no longer hang. Passkey sign-in no longer waits forever with no prompt, and Create passkey no longer spins on Safari. See Passkey sign-in troubleshooting."
          ]
        },
        {
          "type": "text",
          "content": "What you will see"
        },
        {
          "type": "list",
          "items": [
            "The create dialog's tabs are Git URL, From prompt, Upload and Wizard, and its footer reads ⋯ More · Cancel · Create only ▾.",
            "A line above the footer naming the account, region, runner and connection the pipeline will deploy through.",
            "Make default on each connector on the Account connectors page."
          ]
        }
      ],
      "anchor": "december-2026-create-and-deploy-from-the-dashboard",
      "subAnchors": [
        "what-changed-4",
        "what-you-will-see-4"
      ]
    },
    {
      "id": "november-2026-automatic-plugin-version-tidying",
      "title": "November 2026: automatic plugin version tidying",
      "blocks": [
        {
          "type": "text",
          "content": "Unused plugin versions used to stay forever, costing storage and cluttering the version list. Now the platform finds them."
        },
        {
          "type": "text",
          "content": "What changed"
        },
        {
          "type": "list",
          "items": [
            "A weekly digest of stale versions. A version is stale once nothing has used it for 90 days (a synth or a pipeline save resolving it counts as use; change the number of days, minimum 30). Seven days before, your plugin security recipients get one digest (N41) listing the newly stale versions, each with a Keep link. Organizations start in notify mode: the digest is all that happens.",
            "Turn it on to clean up. In on mode a stale version is deactivated on its date (an exact pin still resolves it, with a warning), deleted 30 days later if still unused (restorable as one batch), and purged 30 days after that. See Automatic tidying.",
            "Never anything in use. The latest and default versions, anything a pipeline, install or remediation references, frozen, managed and only versions, and KEV-flagged versions under an active risk acceptance are never touched."
          ]
        },
        {
          "type": "text",
          "content": "What you will see"
        },
        {
          "type": "list",
          "items": [
            "Automatic tidying under Settings → Organization → Pipelines → Plugin security: the mode, the number of days, and a preview of what the next pass would do.",
            "A Stale badge with the deactivation date and a Keep button on plugin versions, a Never tidy switch per plugin, and the bytes tidying will free in the Storage section.",
            "Lookups of a version tidying deactivated answer with a PLUGIN_TIDY_DEACTIVATED warning.",
            "New notice N41 and audit actions plugin.tidy.warned, plugin.tidy.deactivated, plugin.tidy.retired, plugin.tidy.kept and plugin.tidy.settings.update."
          ]
        },
        {
          "type": "text",
          "content": "For operators"
        },
        {
          "type": "text",
          "content": "PLUGIN_AUTO_TIDY_ENABLED (default true; only false, in any case, turns it off) stops the daily job for every organization. Failures are counted on plugin_tidy_failed_total{stage} and alert as PluginTidyFailing. The new plugins columns and the plugin_retention_settings table are created by postgres-init on a new install. See Environment Variables."
        }
      ],
      "anchor": "november-2026-automatic-plugin-version-tidying",
      "subAnchors": [
        "what-changed-5",
        "what-you-will-see-5",
        "for-operators"
      ]
    },
    {
      "id": "november-2026-nightly-plugin-cve-remediation",
      "title": "November 2026: nightly plugin CVE remediation",
      "blocks": [
        {
          "type": "text",
          "content": "Until now the platform found and reported vulnerable plugin versions every night, then stopped. Now it fixes the ones it can."
        },
        {
          "type": "text",
          "content": "What changed"
        },
        {
          "type": "list",
          "items": [
            "A flagged version gets a fix. After each completed rescan, a remediation is queued for every flagged version (and every version with fixable High findings) whose organization has remediation on. It rebuilds the version on a freshly pulled base image, then upgrades the named Critical and High libraries to their fixed versions within your allowed upgrade level, and verifies the result through the full build gate, the contract check and the plugin's smokeTest. See Automatic remediation.",
            "Fixes are proposed by default. Organizations start in propose mode: a fix waits as Awaiting approval on the plugin until someone with plugins:write approves it with a step-up. In apply mode fixes publish on their own, except major library upgrades and plugins without a smokeTest, which are always proposed.",
            "Pipelines move onto the fix. Pinned pipelines get an upgrade proposal by default, or are moved in waves (a canary of 5, then batches of 50) with rollback on failure within 24 hours. Each pipeline can follow its organization, opt out, or choose its own mode. See Remediation upgrades.",
            "What can't be fixed goes to the owner. Findings with no fixed version, beyond the upgrade level or inside a compiled binary are listed in a remediation request (N39). Third-party listings are never changed; their publisher gets a fix request (N40).",
            "Build sources are kept. A version's build context is now kept in the plugin-sources bucket for the version's life, so it can be rebuilt later. Kept sources count toward your storage quota. Prebuilt-image uploads have no source and are fixed with an overlay layer only.",
            "Delete plugin. A whole plugin, every version of the name, can be deleted at once, restored as a batch within the soft-delete window, and purged. A purge now also removes the version's image, signature and attestations, and its kept sources. See Deleting plugins and versions."
          ]
        },
        {
          "type": "text",
          "content": "What you will see"
        },
        {
          "type": "list",
          "items": [
            "A remediation card on each plugin version, a Remediations tab on the Plugins page, and Plugin security settings (mode, library upgrade level, pipeline rollout) under Settings → Organization → Pipelines.",
            "An upgrade proposal banner, wave status and rollback history on the pipeline's security tab.",
            "New notices N36 to N40, and new audit actions plugin.remediation.*, plugin.delete-all, plugin.restore-all, plugin.purge-all and pipeline.remediation-upgrades.update."
          ]
        },
        {
          "type": "text",
          "content": "For operators"
        },
        {
          "type": "text",
          "content": "PLUGIN_REMEDIATION_ENABLED (default true; only false, in any case, turns it off) and PLUGIN_REMEDIATION_SEVERITIES (default critical, set critical,high to also target Highs; KEV findings are always targeted) control the feature for the whole instance. The new plugin-sources bucket is created by rustfs-init on every target and belongs in your backups. See Environment Variables."
        }
      ],
      "anchor": "november-2026-nightly-plugin-cve-remediation",
      "subAnchors": [
        "what-changed-6",
        "what-you-will-see-6",
        "for-operators-1"
      ]
    },
    {
      "id": "november-2026-reporting-accuracy",
      "title": "November 2026: reporting accuracy",
      "blocks": [
        {
          "type": "text",
          "content": "A review of the reporting queries found places where the dashboard counted lifecycle rows, windows or samples loosely. Each fix below makes the numbers more correct. Expect some of them to move the first time you look."
        },
        {
          "type": "text",
          "content": "What changed"
        },
        {
          "type": "list",
          "items": [
            "Failure rates count terminal outcomes. A stage or action that started, ran and then failed is one attempt, not three. Lifecycle rows (STARTED, IN_PROGRESS, STOPPING, RESUMED) no longer count as attempts. Effect: stage and action failure percentages go up where they had been diluted.",
            "Post-deploy failures count against their deploy. A deploy marked failed, or followed by an incident, counts in the window its deploy completed in, however late it was flagged. Effect: change failure rate no longer moves a failure into the next month, and it can no longer exceed 100%.",
            "Time to restore runs from the failure, and is a median. A recovery is measured from the incident opening, or the deploy's failed marker, to its restoration, not from the deploy's completion. The figure is the median, and it is labelled that way. A restored marker with no failure behind it is ignored. Effect: time to restore usually goes down.",
            "DORA bands need 5 samples. A band (elite, high, medium or low) needs at least 5 observations. Below that the card reads \"Not enough data (n = X)\" instead of a band, and the maturity scorecard treats it as unscored.",
            "Dashboards honour the org timezone. Time-bucketed charts (success rate, plugin builds, the DORA trend) group days in the org's reporting timezone and week start, the same way the stakeholder report does. Effect: a team outside UTC sees its weeks start where the report's do.",
            "Stakeholder DORA sections use your incident window. A report's change failure rate and time to restore now correlate incidents with the same incident window the dashboard uses, so the two match. The window a report used is stored in it."
          ]
        },
        {
          "type": "text",
          "content": "What did not change"
        },
        {
          "type": "text",
          "content": "Published stakeholder reports are frozen. A report stores the numbers it computed when it ran, so every report already published keeps its numbers exactly. Only reports composed from now on use the new counting. To see a past period counted the new way, regenerate it as a new version. The original stays as it was."
        },
        {
          "type": "text",
          "content": "New on the Pipelines tab"
        },
        {
          "type": "list",
          "items": [
            "Failures per pipeline. Stage and action failures are grouped by pipeline. Two pipelines that both call a stage Build are two rows, and each row links to that pipeline's runs.",
            "Error patterns. Your organization's failures, grouped by the kind of thing that broke, with the most frequent error messages in each. This panel is available to everyone with report access. It used to be visible to platform operators only.",
            "Flaky stages. These are stages that failed and then passed on retry in the same run, with their flake rate. They count as successes in the failure rates, so this list is where they show up. The flake rate over time is part of Advanced Reporting."
          ]
        },
        {
          "type": "text",
          "content": "Unknown lead time, explained"
        },
        {
          "type": "text",
          "content": "When lead time cannot be measured, the DORA card now names the reason recorded for those deploys: no SCM token, rate-limited, a source with no commit-range API, or no commit data. The card's tooltip gives the fix for each. See DORA Metrics: Why lead time is unknown."
        }
      ],
      "anchor": "november-2026-reporting-accuracy",
      "subAnchors": [
        "what-changed-7",
        "what-did-not-change",
        "new-on-the-pipelines-tab",
        "unknown-lead-time-explained"
      ]
    },
    {
      "id": "related",
      "title": "Related",
      "blocks": [
        {
          "type": "list",
          "items": [
            "DORA Metrics: how each metric is counted",
            "Stakeholder Reports: frozen snapshots, versions and regeneration"
          ]
        }
      ],
      "anchor": "related"
    }
  ],
  "sourceDoc": "docs/release-notes.md"
};
