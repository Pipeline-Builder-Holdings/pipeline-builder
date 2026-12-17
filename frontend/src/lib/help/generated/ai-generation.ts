// GENERATED FROM docs/ai-generation.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 1a001a857d63a157c14a709be429714bf0395d213af2baa70b9155b308998309
// SPDX-License-Identifier: Apache-2.0
import { Sparkles } from 'lucide-react';
import type { HelpTopic } from '../types';

export const aiGenerationTopic: HelpTopic = {
  "icon": Sparkles,
  "id": "ai-generation",
  "title": "AI Generation",
  "description": "AI-powered pipeline and plugin creation",
  "sections": [
    {
      "id": "ai-powered-generation",
      "title": "AI-powered generation",
      "blocks": [
        {
          "type": "text",
          "content": "Pipeline Builder can generate pipeline and plugin configurations from a natural language prompt. Describe what you need and the AI drafts the config, including source setup, build stages and plugin references. The generator is offered only current plugin versions: deprecated and yanked versions are never offered."
        }
      ],
      "anchor": "ai-powered-generation"
    },
    {
      "id": "supported-ai-providers",
      "title": "Supported AI Providers",
      "blocks": [
        {
          "type": "text",
          "content": "There are two kinds of model, and every AI feature uses one or the other."
        },
        {
          "type": "table",
          "headers": [
            "Kind",
            "Provider id",
            "Models",
            "Credential",
            "Who pays"
          ],
          "rows": [
            [
              "Platform model (the deployment's own)",
              "platform-bedrock (Amazon Bedrock)",
              "The inference profiles in AI_BEDROCK_PROFILES (by default Claude Haiku 5.5 and Sonnet 5.5 in the deployment region's geography)",
              "None from you: the deployment's IAM role",
              "The operator; metered on your aiCalls quota"
            ],
            [
              "Anthropic",
              "anthropic",
              "Claude Sonnet 5.5, Claude Opus 5.5, Claude Fable 5.2, Claude Fable 5.1, Claude Haiku 5.5",
              "Your API key",
              "You (your provider bill); aiCalls waived"
            ],
            [
              "OpenAI",
              "openai",
              "GPT-5.6 Sol, GPT-5.6 Terra, GPT-5.6 Luna",
              "Your API key",
              "You"
            ],
            [
              "Google",
              "google",
              "Gemini 3.7 Flash, Gemini 3.1 Pro",
              "Your API key",
              "You"
            ],
            [
              "xAI (Grok)",
              "xai",
              "Grok 4.6, Grok 4.5, Grok 4.3",
              "Your API key",
              "You"
            ],
            [
              "Amazon Bedrock",
              "amazon-bedrock",
              "Claude Haiku 5.5, Claude Sonnet 5.5, Claude Opus 5.5 (us., eu. and apac. profiles), Amazon Nova Pro (US only)",
              "Your long-term Bedrock API key plus a region (how to)",
              "You"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The operator switches the Platform model on or off (PLATFORM_MODEL_ENABLED; see AWS Deployment). The Platform model on Bedrock and your own Amazon Bedrock key are separate providers: one runs on the deployment's role and is metered, the other on your key and is billed to your AWS account."
        },
        {
          "type": "text",
          "content": "The other providers are bring your own key (BYOK). A key comes from one of two places: an administrator saves one per provider under Settings → AI providers (an Amazon Bedrock key is saved with its region), or a user types one into the dialog for a single request. A service never reads a cloud provider key from its environment."
        },
        {
          "type": "text",
          "content": "On Settings → Organization → AI providers, Test key checks a saved key with one small call to its provider, and a new key is tested the same way before it is saved: a key the provider rejects is not saved, while a provider that cannot be reached does not block the save. The page also says whether the Platform model is the members' default right now, and why not when it is not. To move an Amazon Bedrock key to another region, choose Update, leave the key empty and pick the new region."
        }
      ],
      "anchor": "supported-ai-providers"
    },
    {
      "id": "which-model-answers",
      "title": "Which model answers",
      "blocks": [
        {
          "type": "text",
          "content": "Your organization's saved key comes first in the create pickers. In From prompt, Git URL and the plugin AI Builder, when your organization (or, for a team, its parent organization) has saved a key, that provider is selected and listed first, whether or not the Platform model is available. With several saved keys, the first in catalog order is selected: Anthropic, OpenAI, Google, xAI, Amazon Bedrock. For a saved Amazon Bedrock key, the first model offered in its saved region is selected. You can still pick the Platform model or another provider. The window opening or closing never changes a saved-key selection, and a Platform model you picked stays selected until its window closes."
        },
        {
          "type": "text",
          "content": "Ask answers only with the Platform model. It never uses your organization's saved key or a key you type, and it has no provider, model or key setting; see Ask below."
        },
        {
          "type": "text",
          "content": "The rest of this section applies to the create pickers when your organization has no saved key, and to the generation API."
        },
        {
          "type": "text",
          "content": "While the Platform model is available, that is, enabled and inside its schedule window (or with no schedule):"
        },
        {
          "type": "list",
          "items": [
            "\"Platform model — default\" is selected (in the create pickers, only when your organization has no saved key).",
            "A request through the API that names no provider is answered by the Platform model, even when your organization has saved keys.",
            "Your organization's saved key, or a key you type, is used only when you pick that provider."
          ]
        },
        {
          "type": "text",
          "content": "While the Platform model is unavailable, that is, disabled or outside its window:"
        },
        {
          "type": "list",
          "items": [
            "There is no default. Pickers start on \"Choose an AI provider\" and list every BYOK provider, each marked \"org key saved\" or \"key required\". When the Platform model is only outside its window, it is listed but disabled, with the time it is back; when it is disabled, it is not listed.",
            "You pick a provider. Its key is your organization's saved key when there is one; otherwise you type a key (and a region for Amazon Bedrock). Generate and Regenerate stay disabled until the provider, model and key (and region) are complete.",
            "A request that names no provider is refused with 409 AI_PROVIDER_REQUIRED, and nothing is charged. Outside the window the message says when the model is back (details.resumesAt), for example \"The platform model is off right now (back at 07:45 EST) — choose an AI provider and key.\" When it is disabled: \"This platform has no model of its own — choose an AI provider and key.\"",
            "A request that names the Platform model outside its window is refused with 503 PLATFORM_MODEL_SCHEDULED_OFF: \"The platform model runs 07:45-17:00 EST, Monday to Friday, and is off right now; back at 07:45\"."
          ]
        },
        {
          "type": "text",
          "content": "A failed call is never retried on another provider: there is no failover."
        },
        {
          "type": "text",
          "content": "When the window changes while a dialog is open, the picker follows it. At the close, a dialog on the Platform model clears its selection, shows why, and asks you to pick. A request already in flight finishes. At the opening, a dialog where you never picked a provider switches to the Platform model; a provider you picked yourself is never replaced."
        },
        {
          "type": "text",
          "content": "Ask answers only with the Platform model"
        },
        {
          "type": "text",
          "content": "Ask, the assistant and its agent, runs on the Platform model and nothing else. It never uses your organization's saved key, and it takes no key from you: the panel has no provider or model setting, only Repository access for a private-repository token. Drafts the agent writes for you (pipelines, plugins, templates) are generated on the Platform model too."
        },
        {
          "type": "list",
          "items": [
            "While the Platform model is available, Ask answers, and each question draws on your organization's AI calls.",
            "While it is disabled, the panel offers help topics only: \"The assistant answers only with the platform model, which this deployment does not have.\" Availability answers reason: 'platform-model-disabled', and a question sent anyway is refused with 503 ASK_DISABLED.",
            "While it is outside its window, the panel offers help topics only, with the window's message and when it is back. Availability answers reason: 'scheduled-off' with resumesAt, and a question sent anyway is refused with 503 ASK_SCHEDULED_OFF (with details.resumesAt).",
            "A question that names a provider, model or key (provider, model, apiKey, providerRegion) is refused with 400 VALIDATION_ERROR naming the field. Nothing is reserved or charged by any of these refusals."
          ]
        },
        {
          "type": "text",
          "content": "An answer cut at the output cap, or an agent turn that ran out of steps, ends with \"Answer cut short. Ask a narrower question\"."
        },
        {
          "type": "text",
          "content": "Ask switched off by the deployment. With ASK_AGENT_ENABLED=false the panel offers help topics only, every question route answers 503 ASK_DISABLED before anything is reserved, and availability answers reason: 'disabled-by-deployment'. The ask-agent service still runs: it serves the Platform model's Bedrock proxy to pipeline, plugin and message."
        },
        {
          "type": "text",
          "content": "Ask's own schedule. An operator can also give Ask a weekly window of its own (ASK_AGENT_SCHEDULE_*; see Environment variables), beside the Platform model's, each with its own time zone. Because Ask answers only with the Platform model, its schedule needs the Platform model on: ASK_AGENT_SCHEDULE_ENABLED=true is refused while it is disabled or while ASK_AGENT_ENABLED=false. For example, the Platform model can run Monday to Friday while Ask runs only on Wednesday and Friday. It is off by default, so Ask is available 24/7."
        },
        {
          "type": "list",
          "items": [
            "Outside Ask's window, questions are not offered at all. The panel opens on the help topics with the message, for example \"Ask runs 08:00-17:00 EST on Wednesday and Friday, and is off right now; back Wednesday at 08:00\". A question sent anyway is refused with 503 ASK_SCHEDULED_OFF (with details.resumesAt), and nothing is reserved or charged.",
            "Help topics are always available. They call no model, so neither schedule hides them.",
            "Inside Ask's window, the Platform model's window still applies on top. Ask answers only while that window is open too; otherwise the panel offers help topics only, as above.",
            "At the window's edges the open panel re-reads its availability. When Ask closes during a session, Send is blocked and the notice shown; an answer already streaming finishes.",
            "Pipeline and plugin create dialogs and the offers sentiment read are not affected by Ask's schedule. They follow only the Platform model's."
          ]
        },
        {
          "type": "text",
          "content": "What Ask can read and explain"
        },
        {
          "type": "text",
          "content": "Ask's tools only read; anything it would change comes back as a draft you review and apply yourself. A settings draft (propose_org_settings) names any setting whose current value it could not read, and why. Every read of your organization's data is made with your own session, so Ask sees exactly what you can see in the dashboard, and nothing from another organization. The one exception is an instance-wide yes or no, whether this deployment can send email, which diagnose_notifications reads on Ask's own service identity."
        },
        {
          "type": "list",
          "items": [
            "Pipelines and runs. list_pipelines and inspect_pipeline find a pipeline and read its configuration (secret values come back as placeholders). inspect_pipeline_run explains a failed run: the failing stage and action, the failure code and message, and whether a stage was retried. inspect_dora_drivers reads your DORA metrics with what drives them: what fails, what flakes (stages that pass on retry) and the most common error texts.",
            "Pipeline steps. inspect_pipeline_step shows what one step really runs: whether it is built as a ShellStep or a CodeBuildStep (builtAs), its commands in the order the build runs them, and where each environment variable comes from: the plugin, metadata (including env set through metadata keys, which can override the plugin's value), the step, an injected secret, or the build. It also lists the environment the platform gives every build project, the environment the build adds itself (the execution id, and secrets injected over a value of the same name), and whether an active scan-step exemption applies to the step. When a list is cut, it says how many environment variables, metadata overrides and secret variables were left out. Values set by your pipeline and values with secret names are withheld, and {{ … }} placeholders are shown as written, since they resolve at build time. A step the build would refuse (an env value, command, timeout or failureBehavior of a type it cannot run with) is answered as unavailable, without quoting the stored value. A managed toolchain step follows the pipeline's toolchain release. The platform's sample pipelines can be read too, labelled as the platform's.",
            "Security and deploys. inspect_pipeline_security reads one pipeline's security: per step, the plugin version, its scan state and grade, open vulnerability exposures with their triage; the build image's release, scan state and open exposures; and the security reports its scan steps uploaded. Another author's private pipeline is not found, as in the dashboard. inspect_pipeline_deploy says whether a pipeline is deployed, how its latest deploy went, and whether the account connector it deploys through is online; without a pipeline, it lists your deployed pipelines and where they run.",
            "Plugins. list_plugins finds the plugins your organization can use (its own and its parent's, plus matching catalog listings, where the platform's plugins are), with each version's lifecycle; it says when there are more than it shows. inspect_plugin shows what one plugin runs and needs: install and build commands, Dockerfile, smoke test, env defaults, secret names (never values), required metadata and variables, timeout, network egress, license, changelog, and which of your pipelines use it. A managed toolchain plugin (such as cdk-synth) is readable too, labelled managed-toolchain. A catalog plugin you have not installed shows its configuration only; its commands are readable once installed. compare_plugin_versions shows what changed between two versions, field by field, and how many pipelines are on each; it starts from the version your organization resolves, through your install's pin or version policy. inspect_plugin_build covers scan and build state, and diagnose_installs checks your installs, including those inherited from your parent organization (marked inherited), against published advisories and names the smallest upgrade that clears each. A draft to change an inherited install is declined: only the parent organization can change it.",
            "Platform knowledge. answer_how_to answers how-to questions from these docs, and cites the pages it used. explain_capability answers which plan includes a feature, whether your organization has it, the limit on your plan, and who may use it, from the platform's own catalogs. Asked about a plan (\"what is in Enterprise?\"), it lists the plan's features and limits, what changes from your plan, and, when billing is on and you hold billing:read, what the move would cost you. explain_error explains an error code or a pasted error message: its HTTP status, its entry in Error handling, and any runbook that covers it. Doc answers search with up to three phrasings and know common synonyms (a waiver is an exemption, a run is an execution). Docs written for the people who run the platform (the architecture walkthrough, deploy settings and environment variables, the service mesh, billing-provider setup, and the staff runbooks such as database failover and secret rotation) ground only a superadmin's answers, in the agent and in the plain how-to answer alike.",
            "Your organization. list_compliance_rules (the rules that apply, including inherited and subscribed ones), check_compliance (whether a configuration would pass your rules, recording nothing), my_requests (exemption, install and publish requests with their status, and the decision note where one is recorded; install decisions record none), list_templates (your pipeline templates and the inputs each takes), toolchain_releases (which toolchain release your pipelines run and which you may choose), recent_changes (the audit trail, without emails, IP addresses or user ids; people are named by role), check_quota_headroom (each quota's use, limit and reset), usage_spend (this period's usage, price and seats, and the last six invoices; offered only while billing is on), diagnose_notifications (why notifications do or do not arrive), list_org_alerts (the alerts firing or silenced for your organization right now, firing first; when the alert service cannot be reached it says so rather than reporting none) and roles_with_permission (the built-in and custom Roles that hold a permission, with how many members hold each, never who).",
            "Stakeholder reports. list_reports lists your organization's saved reports (up to 50, newest first) and, for a report you name, its latest 12 runs, each with a link to it on the Reports page. It returns no recipient names or addresses, lead notes, AI draft text, share-link tokens or section values. It needs reports:read and the Stakeholder Reports add-on. Ask cannot make a PDF or a share link: it links the run's review screen, where PDF and Share link are. See Stakeholder Reports: Ask can find a report for you. explain_report_run says what one run reported, section by section: each headline number and its change on the previous period, small or insufficient samples, and locked or failed sections. It reads the latest published run unless you name one (by id or period), and links it. It reads the run's digest, which holds numbers and section ids only, so no pipeline name, note text, failure text, lead notes or AI draft reaches Ask. It needs the same permission and add-on. See Stakeholder Reports: Ask can explain a run."
          ]
        },
        {
          "type": "text",
          "content": "What Ask cannot read. Registry images, support cases, SSO/IdP configuration, and who your organization's members are. Asked about one, Ask says it cannot read it and links the page: Registry (/dashboard/registry), Support (/dashboard/support), SSO settings (/dashboard/settings/sso) or Members (/dashboard/members)."
        },
        {
          "type": "text",
          "content": "Ask knows who is asking. Each question carries your role, your organization's plan and features, and your permissions, taken from your verified session; never your email or name. It also carries whether billing is on for this deployment, or that it is unknown when the platform could not be asked. Ask offers only the tools you can use. For each tool it does not offer, it knows the first thing missing (a permission, a plan feature, or billing being off) and names it. A tool that cannot answer says why: a missing permission, a plan without the feature, a service switched off, a rate limit, or a session another service would not accept (sign in again)."
        },
        {
          "type": "text",
          "content": "Ask knows where you are. The panel tells Ask which page you are on (a pipeline, a pipeline run, a plugin, a template, installs, compliance, settings, billing, the toolchain, the audit log, reports, plugin builds, notifications and alerts, the publisher page, or deployments and account connectors) and, on a pipeline's page or a plugin's publish form, its id, so \"why did this fail?\" needs no id. On the Plugins page, the Builds tab counts as plugin builds and the install approvals section as installs. The page is a hint only: every read still goes through your own session. Ask is also told which of its tools fit that page best (on Compliance, for example, reading the rules, a dry-run check and an exemption request), counting only the ones you can use. It starts there when they fit, but every tool you can use stays available on every page."
        },
        {
          "type": "text",
          "content": "Ask can draft a stakeholder report"
        },
        {
          "type": "text",
          "content": "Asked to set up a report (\"send the leads a monthly health report\"), Ask drafts one with propose_report and shows it as a card; Create report creates it through the reporting service's own create route, in your session, with proposedBy: ask-agent on the audit row. Asked to change, pause or resume one, it drafts an edit with propose_report_edit (only the changed fields are sent on Apply, refused if the report changed since; it never turns on auto-send or the AI summary, adds an address or changes the owner); asked to delete one, it links the report on the Reports page. A draft never turns on auto-send or the AI summary, and never adds a new recipient address. To draft, Ask reads at most three things: your distribution list (only when you name recipients), your pipelines (only when you name projects or pipelines) and your existing reports (to decline a name already in use). It is offered only to an organization with the Stakeholder Reports add-on; creating the report needs reports:write, and reports:rollup for a rollup."
        },
        {
          "type": "text",
          "content": "The draft's full rules are in Stakeholder Reports: Ask can draft a report."
        },
        {
          "type": "text",
          "content": "Background features"
        },
        {
          "type": "text",
          "content": "Background features have no picker. Stakeholder-report AI summaries are drafted only on a key your organization saved, for the provider the report names (chosen when drafting by hand, or set as the report's aiProvider for scheduled runs), with that provider's catalog default model. They never use the Platform model and never switch to another provider. With no provider set, or its key removed, the lead is asked to write the summary. The offers sentiment read is the platform's own: it sends masked support-ticket text to the Platform model (inside the platform's AWS account or cluster), charges no customer, and only ever holds an offer back. It reads nothing for an organization that switched AI off. It reads cases updated in the window, any status, with their replies; a case scored 1–2 for satisfaction, or one still waiting past its first-response deadline, holds the offer back without asking the model. A model answer is cached for 24 hours per organization and evidence, so an unchanged set of cases is not read twice. An operator turns it off with OFFERS_SENTIMENT_ENABLED=false."
        }
      ],
      "anchor": "which-model-answers",
      "subAnchors": [
        "ask-answers-only-with-the-platform-model",
        "what-ask-can-read-and-explain",
        "ask-can-draft-a-stakeholder-report",
        "background-features"
      ]
    },
    {
      "id": "use-your-own-amazon-bedrock-api-key",
      "title": "Use your own Amazon Bedrock API key",
      "blocks": [
        {
          "type": "text",
          "content": "Amazon Bedrock as a BYOK provider runs on your AWS account: you need a long-term Bedrock API key and the region to call it in."
        },
        {
          "type": "list",
          "items": [
            "Create a long-term API key. In the Amazon Bedrock console, open API keys and generate a long-term key, with the expiry your policy allows. AWS creates an IAM user for it. The key starts with ABSK. Short-term keys (bedrock-api-key-…) expire within hours and are refused, as are blank keys and anything else that is not a long-term key.",
            "Scope the key's IAM user to the models you will use. Cross-region inference profiles need two statements: invoke on the inference profiles in the region you call from, and invoke on the foundation models behind them in every region the profile can route to, allowed only when the call comes through one of those profiles:"
          ]
        },
        {
          "type": "code",
          "content": "{\n  \"Version\": \"2012-10-17\",\n  \"Statement\": [\n    {\n      \"Sid\": \"InvokeThroughProfiles\",\n      \"Effect\": \"Allow\",\n      \"Action\": [\"bedrock:InvokeModel\", \"bedrock:InvokeModelWithResponseStream\"],\n      \"Resource\": [\n        \"arn:aws:bedrock:eu-west-1:111122223333:inference-profile/eu.anthropic.claude-haiku-5-5\",\n        \"arn:aws:bedrock:eu-west-1:111122223333:inference-profile/eu.anthropic.claude-sonnet-5-5\"\n      ]\n    },\n    {\n      \"Sid\": \"FoundationModelsOnlyViaProfiles\",\n      \"Effect\": \"Allow\",\n      \"Action\": [\"bedrock:InvokeModel\", \"bedrock:InvokeModelWithResponseStream\"],\n      \"Resource\": [\n        \"arn:aws:bedrock:*::foundation-model/anthropic.claude-haiku-5-5\",\n        \"arn:aws:bedrock:*::foundation-model/anthropic.claude-sonnet-5-5\"\n      ],\n      \"Condition\": {\n        \"StringLike\": {\n          \"bedrock:InferenceProfileArn\": [\n            \"arn:aws:bedrock:eu-west-1:111122223333:inference-profile/eu.anthropic.claude-haiku-5-5\",\n            \"arn:aws:bedrock:eu-west-1:111122223333:inference-profile/eu.anthropic.claude-sonnet-5-5\"\n          ]\n        }\n      }\n    }\n  ]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Replace the account id, the region and the eu. geography with yours. Without the second statement every call is denied once the profile routes to another region; without its condition the key could call the foundation models directly in any region. The IAM user also needs bedrock:CallWithBearerToken to authenticate with an API key at all. The AmazonBedrockLimitedAccess policy the console attaches includes it; if you replace that policy with the one above, add a statement allowing bedrock:CallWithBearerToken on \"*\"."
        },
        {
          "type": "list",
          "items": [
            "Enable the models once in the Bedrock console (Model access) in that region, and check their tokens-per-minute quota in Service Quotas is above 0.",
            "Choose the region. The region decides which inference profile is called, and so where your data can be processed: a us. profile stays in US regions, eu. in EU regions and apac. in Asia Pacific regions. Only regions the catalog lists for the model are offered: us-east-1, us-east-2 and us-west-2; eu-central-1, eu-north-1, eu-west-1 and eu-west-3; ap-northeast-1, ap-south-1, ap-southeast-1 and ap-southeast-2. Amazon Nova Pro is offered in the US regions only. global. profiles are never offered.",
            "Save it or type it. An administrator saves it once under Settings → AI providers: provider Amazon Bedrock, the key and the region. Or pick Amazon Bedrock in a dialog and type the key and region for that request. Through the API, send provider: \"amazon-bedrock\" with apiKey and providerRegion; providerRegion is required with a Bedrock apiKey and refused for any other provider."
          ]
        },
        {
          "type": "text",
          "content": "A key AWS rejects (401/403) is reported as a problem with your key. A rejection on the Platform model instead says the operator must check its Bedrock grant."
        }
      ],
      "anchor": "use-your-own-amazon-bedrock-api-key"
    },
    {
      "id": "what-is-sent-to-the-model",
      "title": "What is sent to the model",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Your prompt, and what the feature reads for it: for a Git URL, the repository's summary and selected files; for Ask, the question, the conversation and the docs and resources its tools read.",
            "Masked first. Secret values are masked before anything leaves the platform: values that look like credentials in repository files (provider API keys, AWS keys, private keys and tokens), and secret properties of pipelines and plugins, which Ask's tools replace with placeholders the model never sees through. Repository descriptions, topics and language names are masked too.",
            "Where it goes. On the Platform model with Bedrock, to the profile's geography: a us., eu. or apac. profile may be served from any region of that geography. global. profiles, which may route anywhere, are refused. On a BYOK provider, to that provider under your own agreement with it; for your own Amazon Bedrock key, the geography of the region you chose.",
            "Never sent: your keys. They authenticate the call and are never put in a prompt. The audit trail records only the provider, model, key source and token counts of a call, never the prompt or the answer."
          ]
        }
      ],
      "anchor": "what-is-sent-to-the-model"
    },
    {
      "id": "what-is-measured-about-ask-s-usefulness",
      "title": "What is measured about Ask's usefulness",
      "blocks": [
        {
          "type": "text",
          "content": "Two signals, both without content. A thumbs-up or thumbs-down on an answer is counted with the prompt version that was serving, and its audit row keeps the rating, the doc ids the answer cited and that version; never the question or the answer. What you did with a draft (applied as drafted, applied after edits, or dismissed) is counted per organization, per feature, and for the operator per draft kind and prompt version; it records no person, no prompt and no draft content, and it is not audited. Only outcomes the panel could report are counted: a draft applied more than an hour after it was offered is not. See Quotas: AI assistant usage report."
        }
      ],
      "anchor": "what-is-measured-about-ask-s-usefulness"
    },
    {
      "id": "generate-a-pipeline",
      "title": "Generate a pipeline",
      "blocks": [
        {
          "type": "text",
          "content": "There are two ways to AI-generate a pipeline from the dashboard:"
        },
        {
          "type": "list",
          "items": [
            "Dashboard home: paste a repository URL into \"Generate a pipeline from Git\" and click Generate. This opens the Create Pipeline dialog on the Git URL tab, which analyzes the repository and streams a generated config.",
            "Create Pipeline dialog: open the \"From prompt\" tab, choose a provider and model, and describe your pipeline."
          ]
        },
        {
          "type": "text",
          "content": "You can also generate through the API. provider and model are both required. To use the Platform model, name its provider id and model (GET /api/pipelines/providers returns them as default while it can serve). To use a BYOK provider, name it; the organization's saved key for it is used, or send your own in apiKey (with providerRegion for Amazon Bedrock):"
        },
        {
          "type": "code",
          "content": "curl -X POST https://<your-platform>/api/pipelines/generate \\\n  -H \"Authorization: Bearer $TOKEN\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\n    \"prompt\": \"CI/CD pipeline for a Next.js app with unit tests and production deploy\",\n    \"provider\": \"anthropic\",\n    \"model\": \"claude-sonnet-5-5\"\n  }'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "POST /api/pipelines/generate/stream takes the same body and streams the result as server-sent events."
        }
      ],
      "anchor": "generate-a-pipeline"
    },
    {
      "id": "generate-a-plugin",
      "title": "Generate a plugin",
      "blocks": [
        {
          "type": "text",
          "content": "AI can also generate a plugin configuration and its Dockerfile:"
        },
        {
          "type": "list",
          "items": [
            "On the Plugins page, click \"Create Plugin\". The dialog opens on the \"AI Builder\" tab.",
            "Choose a provider and model, and describe the build environment and commands you need.",
            "The AI generates the plugin configuration and a Dockerfile, and flags any catalog rule the Dockerfile breaks.",
            "Review them, choose the visibility and build size, then click \"Deploy Plugin\" to build the image and save the plugin to your organization. To change the result, regenerate with a more specific prompt."
          ]
        }
      ],
      "anchor": "generate-a-plugin"
    },
    {
      "id": "git-url-analysis-flow",
      "title": "Git URL Analysis Flow",
      "blocks": [
        {
          "type": "text",
          "content": "When you generate from a Git URL, POST /api/pipelines/generate/from-url/stream sends these server-sent events:"
        },
        {
          "type": "list",
          "items": [
            "analyzing: reading the repository through the GitHub, GitLab or Bitbucket API.",
            "inspecting: when the repository is read through a connection, the progress of the runner's clone.",
            "analyzed: the repository summary (languages, frameworks, project type).",
            "partial: the generated pipeline config, streamed in chunks.",
            "done: the final pipeline configuration.",
            "checking-plugins: the plugins the config references.",
            "missing-plugins: which of those already exist, which are proposed as placeholders, and which are refused. Nothing is created until you tick the ones you want and confirm (POST /api/pipelines/generate/missing-plugins).",
            "error: the analysis failed."
          ]
        },
        {
          "type": "note",
          "content": "Accepts HTTPS, ssh:// and git@host:owner/repo URLs. Repositories on github.com, gitlab.com and bitbucket.org are inspected. A URL on any other host, such as a self-hosted Git server, is accepted but the config is generated from the URL alone, unless the repository is read through a connection."
        }
      ],
      "anchor": "git-url-analysis-flow"
    }
  ],
  "sourceDoc": "docs/ai-generation.md"
};
