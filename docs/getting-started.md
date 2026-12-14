---
layout: default
title: Getting Started
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

# Getting Started

## What is Pipeline Builder?

Pipeline Builder turns plugin definitions and pipeline configs into fully deployed AWS CodePipeline infrastructure, inside your own AWS account. Define pipelines as CDK constructs, manage them from the CLI or the dashboard, or generate them from a Git repository or a plain-language prompt.

## Browse plugins

The plugin directory at `/plugins` is public: anyone can search it, browse the 10 categories and open a plugin page (Overview with the README, Versions, Configuration, Supply chain and Reviews) without an account. "Browse plugins" on the home page goes there. Official plugins can be used in every organization without installing them (unless your organization's consumption policy turns implicit Official installs off): copy the pipeline reference from a plugin page into your pipeline config.

- Press `/` anywhere in the directory to jump to the search box. On the `/plugins` page results update as you type, and the address bar is always a shareable link.
- "Sign in" and "Sign in to install" bring you back to the same plugin or search after you sign in, whichever method you use (password, passkey, MFA, OAuth or SSO).
- Bookmarkable sign-in link: `/login?returnTo=/plugins/<publisher>/<name>` signs you in and returns you to that page. Only paths on this site are honoured; anything else is ignored.

See [Plugin Installing](plugin-installing.md#implicit-official-installs) for implicit Official installs.

## Five ways to create a pipeline

| Method | Best for | Example |
|--------|----------|---------|
| CDK Construct | Teams embedding pipelines in their own CDK stacks | `new PipelineBuilder(stack, 'P', { ... })` |
| CLI | Scripted and automated pipeline creation | `pipeline-manager pipeline create --file props.json` |
| REST API | Integration with other tooling | `POST /api/pipelines` |
| Dashboard | Visual creation and management | The create dialog's Upload and Wizard tabs |
| AI | Fastest path from a repository or an idea to a pipeline | The Git URL and From prompt tabs |

See [Developer Guide](developer-guide.md#five-ways-to-create-a-pipeline) for each one.

## Create a pipeline from the dashboard

The fastest way to start is the Dashboard home page:

1. Paste a Git repository URL into **Generate a pipeline from Git** on the Dashboard home page and click **Generate**. The create dialog opens on its **Git URL** tab, analyzes the repository and generates a pipeline config.
2. Review the draft: the **Source connection** (listed from the AWS account of the connector under **Deploy with**), branch, stages and plugins. Remove any generated step or stage you don't want.
3. A Check runs as you edit and says what would refuse the create (source, plugin contracts, compliance rules, quota).
4. Click **Create only** to save the pipeline, or pick **Create and deploy** from its menu to deploy it through an account connector. Deploying needs a two-factor session.
5. Or deploy it later with the CLI: `pipeline-manager pipeline deploy --id <pipeline-id>`.

The dialog's other tabs are **From prompt** (describe the pipeline in plain language), **Upload** (a JSON file or paste) and **Wizard** (a step-by-step form). See [Deploying a pipeline through a connector](aws-deployment.md#deploying-a-pipeline-through-a-connector).

## Create a pipeline from the CLI

Install the CLI and sign in through your browser. The CLI shows a short code you approve on the platform, so SSO, MFA and passkeys all apply.

```bash
npm install -g @pipeline-builder/pipeline-manager
pipeline-manager auth login --url https://<your-platform>

pipeline-manager pipeline create --file my-pipeline.json --project my-app
pipeline-manager pipeline deploy --id <pipeline-id>
```

- Your pipeline's `organization` is your organization's identity and is set for you; there is no flag for it.
- In CI, create an access key with `pipeline-manager auth pat --name <name>` (it is shown once) and set it as `PLATFORM_TOKEN`. It always wins over a stored sign-in.
- Stored sign-ins appear under **Security → Sessions**, where you can sign them out.

> Prerequisites: Node.js 26.14 or newer. Deploying a pipeline locally also needs the AWS CDK CLI (`cdk`) on `PATH`; the CLI checks and tells you. See [Prerequisites for local pipeline deploys](pipeline-manager.md#prerequisites-for-local-pipeline-deploys).

## How it works

Requests from the dashboard, CLI and API enter through one ingress (nginx), which routes each path to the service that owns it. Platform signs you in and issues short-lived ES256 access tokens; every other service verifies those tokens itself against Platform's published signing keys (JWKS), resolves your organization and checks your role's permissions. Services call each other with their own signed service tokens.

| Service | Purpose |
|---------|---------|
| Platform | Sign-in, sessions, access keys, users, organizations, roles, audit log |
| Pipeline | Pipeline config CRUD, templates, AI generation, plugin contract checks, account connectors |
| Plugin | Plugin CRUD, image builds, signing and SBOMs, vulnerability scans, the public plugin directory |
| Image Registry | Registry tokens, image browsing, plugin image signing and the `public/*` namespace |
| Compliance | Per-organization rules evaluated on pipelines and plugins |
| Reporting | Execution, plugin and DORA reports |
| Quota | Resource limits per organization |
| Billing | Plans, add-ons and subscription lifecycle |
| Message | Announcements, messaging and in-app notifications |
| Ops Center | Dashboards, logs, alert rules and destinations, on-call paging |
| Ask | Answers questions grounded on these docs |

See [Architecture & Flow](architecture-flow.md) for the full picture.
