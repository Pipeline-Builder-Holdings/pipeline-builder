// GENERATED FROM docs/getting-started.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 51b5555371c6e63af3db4050d76a807c02f75a2eeaeb9070b4b4602e6f8bda4a
// SPDX-License-Identifier: Apache-2.0
import { Rocket } from 'lucide-react';
import type { HelpTopic } from '../types';

export const gettingStartedTopic: HelpTopic = {
  "icon": Rocket,
  "id": "getting-started",
  "title": "Getting Started",
  "description": "Quick overview and creating your first pipeline",
  "sections": [
    {
      "id": "what-is-pipeline-builder",
      "title": "What is Pipeline Builder?",
      "blocks": [
        {
          "type": "text",
          "content": "Pipeline Builder turns plugin definitions and pipeline configs into fully deployed AWS CodePipeline infrastructure, inside your own AWS account. Define pipelines as CDK constructs, manage them from the CLI or the dashboard, or generate them from a Git repository or a plain-language prompt."
        }
      ],
      "anchor": "what-is-pipeline-builder"
    },
    {
      "id": "browse-plugins",
      "title": "Browse plugins",
      "blocks": [
        {
          "type": "text",
          "content": "The plugin directory at /plugins is public: anyone can search it, browse the 10 categories and open a plugin page (Overview with the README, Versions, Configuration, Supply chain and Reviews) without an account. \"Browse plugins\" on the home page goes there. Official plugins can be used in every organization without installing them (unless your organization's consumption policy turns implicit Official installs off): copy the pipeline reference from a plugin page into your pipeline config."
        },
        {
          "type": "list",
          "items": [
            "Press / anywhere in the directory to jump to the search box. On the /plugins page results update as you type, and the address bar is always a shareable link.",
            "\"Sign in\" and \"Sign in to install\" bring you back to the same plugin or search after you sign in, whichever method you use (password, passkey, MFA, OAuth or SSO).",
            "Bookmarkable sign-in link: /login?returnTo=/plugins/<publisher>/<name> signs you in and returns you to that page. Only paths on this site are honoured; anything else is ignored."
          ]
        },
        {
          "type": "text",
          "content": "See Plugin Installing for implicit Official installs."
        }
      ],
      "anchor": "browse-plugins"
    },
    {
      "id": "five-ways-to-create-a-pipeline",
      "title": "Five ways to create a pipeline",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Method",
            "Best for",
            "Example"
          ],
          "rows": [
            [
              "CDK Construct",
              "Teams embedding pipelines in their own CDK stacks",
              "new PipelineBuilder(stack, 'P', { ... })"
            ],
            [
              "CLI",
              "Scripted and automated pipeline creation",
              "pipeline-manager pipeline create --file props.json"
            ],
            [
              "REST API",
              "Integration with other tooling",
              "POST /api/pipelines"
            ],
            [
              "Dashboard",
              "Visual creation and management",
              "The create dialog's Upload and Wizard tabs"
            ],
            [
              "AI",
              "Fastest path from a repository or an idea to a pipeline",
              "The Git URL and From prompt tabs"
            ]
          ]
        },
        {
          "type": "text",
          "content": "See Developer Guide for each one."
        }
      ],
      "anchor": "five-ways-to-create-a-pipeline"
    },
    {
      "id": "create-a-pipeline-from-the-dashboard",
      "title": "Create a pipeline from the dashboard",
      "blocks": [
        {
          "type": "text",
          "content": "The fastest way to start is the Dashboard home page:"
        },
        {
          "type": "list",
          "items": [
            "Paste a Git repository URL into Generate a pipeline from Git on the Dashboard home page and click Generate. The create dialog opens on its Git URL tab, analyzes the repository and generates a pipeline config.",
            "Review the draft: the Source connection (listed from the AWS account of the connector under Deploy with), branch, stages and plugins. Remove any generated step or stage you don't want.",
            "A Check runs as you edit and says what would refuse the create (source, plugin contracts, compliance rules, quota).",
            "Click Create only to save the pipeline, or pick Create and deploy from its menu to deploy it through an account connector. Deploying needs a two-factor session.",
            "Or deploy it later with the CLI: pipeline-manager pipeline deploy --id <pipeline-id>."
          ]
        },
        {
          "type": "text",
          "content": "The dialog's other tabs are From prompt (describe the pipeline in plain language), Upload (a JSON file or paste) and Wizard (a step-by-step form). See Deploying a pipeline through a connector."
        }
      ],
      "anchor": "create-a-pipeline-from-the-dashboard"
    },
    {
      "id": "create-a-pipeline-from-the-cli",
      "title": "Create a pipeline from the CLI",
      "blocks": [
        {
          "type": "text",
          "content": "Install the CLI and sign in through your browser. The CLI shows a short code you approve on the platform, so SSO, MFA and passkeys all apply."
        },
        {
          "type": "code",
          "content": "npm install -g @pipeline-builder/pipeline-manager\npipeline-manager auth login --url https://<your-platform>\n\npipeline-manager pipeline create --file my-pipeline.json --project my-app\npipeline-manager pipeline deploy --id <pipeline-id>",
          "language": "bash"
        },
        {
          "type": "list",
          "items": [
            "Your pipeline's organization is your organization's identity and is set for you; there is no flag for it.",
            "In CI, create an access key with pipeline-manager auth pat --name <name> (it is shown once) and set it as PLATFORM_TOKEN. It always wins over a stored sign-in.",
            "Stored sign-ins appear under Security → Sessions, where you can sign them out."
          ]
        },
        {
          "type": "note",
          "content": "Prerequisites: Node.js 26.15 or newer. Deploying a pipeline locally also needs the AWS CDK CLI (cdk) on PATH; the CLI checks and tells you. See Prerequisites for local pipeline deploys."
        }
      ],
      "anchor": "create-a-pipeline-from-the-cli"
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "text",
          "content": "Requests from the dashboard, CLI and API enter through one ingress (nginx), which routes each path to the service that owns it. Platform signs you in and issues short-lived ES256 access tokens; every other service verifies those tokens itself against Platform's published signing keys (JWKS), resolves your organization and checks your role's permissions. Services call each other with their own signed service tokens."
        },
        {
          "type": "table",
          "headers": [
            "Service",
            "Purpose"
          ],
          "rows": [
            [
              "Platform",
              "Sign-in, sessions, access keys, users, organizations, roles, audit log"
            ],
            [
              "Pipeline",
              "Pipeline config CRUD, templates, AI generation, plugin contract checks, account connectors"
            ],
            [
              "Plugin",
              "Plugin CRUD, image builds, signing and SBOMs, vulnerability scans, the public plugin directory"
            ],
            [
              "Image Registry",
              "Registry tokens, image browsing, plugin image signing and the public/* namespace"
            ],
            [
              "Compliance",
              "Per-organization rules evaluated on pipelines and plugins"
            ],
            [
              "Reporting",
              "Execution, plugin and DORA reports"
            ],
            [
              "Quota",
              "Resource limits per organization"
            ],
            [
              "Billing",
              "Plans, add-ons and subscription lifecycle"
            ],
            [
              "Message",
              "Announcements, messaging and in-app notifications"
            ],
            [
              "Ops Center",
              "Dashboards, logs, alert rules and destinations, on-call paging"
            ],
            [
              "Ask",
              "Answers questions grounded on these docs"
            ]
          ]
        },
        {
          "type": "text",
          "content": "See Architecture & Flow for the full picture."
        }
      ],
      "anchor": "how-it-works"
    }
  ],
  "sourceDoc": "docs/getting-started.md"
};
