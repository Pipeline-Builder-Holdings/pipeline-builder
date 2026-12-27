// GENERATED FROM docs/pipelines.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: e30fbc10848780d75aa075c66c9c9e4eefa9c812d375dcc7c6996cc2377469a1
// SPDX-License-Identifier: Apache-2.0
import { GitBranch } from 'lucide-react';
import type { HelpTopic } from '../types';

export const pipelinesTopic: HelpTopic = {
  "icon": GitBranch,
  "id": "pipelines",
  "title": "Pipelines",
  "description": "Creating, managing, and deploying CI/CD pipelines",
  "sections": [
    {
      "id": "what-are-pipelines",
      "title": "What are pipelines?",
      "blocks": [
        {
          "type": "text",
          "content": "A pipeline defines the full CI/CD workflow: the source repository, the synth step, and build, test and deploy stages. Each step in a stage references a plugin. When deployed, a pipeline becomes an AWS CodePipeline in your AWS account."
        }
      ],
      "anchor": "what-are-pipelines"
    },
    {
      "id": "create-via-dashboard",
      "title": "Create via dashboard",
      "blocks": [
        {
          "type": "text",
          "content": "From the Pipelines page, click Create pipeline. The dialog has four tabs:"
        },
        {
          "type": "list",
          "items": [
            "Git URL: paste a repository URL and the AI analyzes it and generates the config. The Generate a pipeline from Git card on the Dashboard home page opens this tab.",
            "From prompt: describe what you need in plain language and the AI generates the config.",
            "Upload: a pipeline JSON file, or paste one.",
            "Wizard: a step-by-step form in three steps: Pipeline configuration, Synth configuration (source and synth plugin) and Stages."
          ]
        },
        {
          "type": "text",
          "content": "A Check runs as you edit and says what would refuse the create. The footer's main action is Create only; its menu holds Create and deploy, which deploys through the account connector shown under Deploy with and needs a two-factor session. See Developer Guide: AI Prompt."
        },
        {
          "type": "text",
          "content": "To start from a template, use Templates → Use template. The pipeline remembers the template and version it was made from, and its detail page says when the template has changed since."
        },
        {
          "type": "text",
          "content": "Duplicate a pipeline"
        },
        {
          "type": "text",
          "content": "A pipeline's detail page has Duplicate. It opens the Wizard with a copy of that pipeline's config, minus the project, pipeline name and source repository, which you fill in. Saving creates a new pipeline; the original is unchanged. A pipeline you can't edit (another org's, or read-only for you) can still be duplicated, and the page says why it is read-only."
        },
        {
          "type": "text",
          "content": "Creation source"
        },
        {
          "type": "text",
          "content": "Each pipeline records how it was made: manual (Wizard or upload), ai (Git URL or prompt), template, cdk (the CLI) or bulk (the bulk-create API). The adoption report groups pipelines by it. An API client may declare creationSource: manual | ai | cdk; template and bulk are set by the platform. Overwriting a pipeline with --upsert keeps its original source."
        }
      ],
      "anchor": "create-via-dashboard",
      "subAnchors": [
        "duplicate-a-pipeline",
        "creation-source"
      ]
    },
    {
      "id": "create-via-cli",
      "title": "Create via CLI",
      "blocks": [
        {
          "type": "text",
          "content": "The file is the pipeline config (see the configuration structure below). Your organization is set by the platform."
        },
        {
          "type": "code",
          "content": "pipeline-manager pipeline create \\\n  --file ./pipeline-props.json \\\n  --project my-app \\\n  --name my-app-pipeline \\\n  --visibility private\n\n# Create and deploy in one go\npipeline-manager pipeline create --file ./pipeline-props.json --deploy\n\n# Check without creating\npipeline-manager pipeline create --file ./pipeline-props.json --project my-app --dry-run",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "--visibility is private, org or public; a new pipeline defaults to org. --upsert overwrites an existing pipeline for the same project instead of failing with 409."
        }
      ],
      "anchor": "create-via-cli"
    },
    {
      "id": "create-via-rest-api",
      "title": "Create via REST API",
      "blocks": [
        {
          "type": "text",
          "content": "The request carries the pipeline config in props. The request's organization comes from your token, and organization may be omitted: the platform sets your organization's identity, and a different one is refused with 400 PIPELINE_ORGANIZATION_MISMATCH."
        },
        {
          "type": "code",
          "content": "curl -X POST https://<your-platform>/api/pipelines \\\n  -H \"Authorization: Bearer $TOKEN\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\n    \"project\": \"my-app\",\n    \"pipelineName\": \"my-app-pipeline\",\n    \"visibility\": \"private\",\n    \"props\": {\n      \"project\": \"my-app\",\n      \"synth\": { \"source\": { ... }, \"plugin\": { \"name\": \"cdk-synth\" } },\n      \"stages\": [ ... ]\n    }\n  }'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "See Pipeline naming for how the project and organization name the CodePipeline and its stack."
        },
        {
          "type": "text",
          "content": "Add \"templateId\": \"<id>\" to record that the props came from a template (the instantiate endpoint's output). The template must be one you can read, or the create fails with 404. POST /api/pipelines/{id}/template-review records that you reviewed a template's newer version, which clears the detail page's notice. It doesn't change the props."
        }
      ],
      "anchor": "create-via-rest-api"
    },
    {
      "id": "deploy-to-aws",
      "title": "Deploy to AWS",
      "blocks": [
        {
          "type": "text",
          "content": "Deploy a created pipeline from the dashboard through an account connector (Create and deploy, or Deploy through an account connector on a pipeline that was never deployed), or with the CLI and your own AWS credentials:"
        },
        {
          "type": "code",
          "content": "# Deploy a stored pipeline by ID\npipeline-manager pipeline deploy --id <pipeline-id>\n\n# Deploy with a specific AWS profile\npipeline-manager pipeline deploy --id <pipeline-id> --profile production\n\n# Synth only (generate the CloudFormation template without deploying)\npipeline-manager pipeline synth --id <pipeline-id>",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Each AWS account and region needs pipeline-manager infra bootstrap once before the first CLI deploy there. See Deploying a pipeline through a connector."
        }
      ],
      "anchor": "deploy-to-aws"
    },
    {
      "id": "pipeline-configuration-structure",
      "title": "Pipeline configuration structure",
      "blocks": [
        {
          "type": "text",
          "content": "A pipeline config JSON defines the project, the source, the synth step and the stages. organization can be left out: the platform sets it."
        },
        {
          "type": "code",
          "content": "{\n  \"project\": \"my-app\",\n  \"synth\": {\n    \"source\": {\n      \"type\": \"codestar\",\n      \"options\": {\n        \"repo\": \"my-org/my-app\",\n        \"branch\": \"main\",\n        \"connectionArn\": \"arn:aws:codeconnections:us-east-1:123456789012:connection/abc123\"\n      }\n    },\n    \"plugin\": { \"name\": \"cdk-synth\" }\n  },\n  \"stages\": [\n    {\n      \"stageName\": \"Test\",\n      \"steps\": [{ \"plugin\": { \"name\": \"jest\", \"filter\": { \"version\": \"^1\" } } }]\n    },\n    {\n      \"stageName\": \"Deploy\",\n      \"steps\": [{ \"plugin\": { \"name\": \"cdk-deploy\", \"filter\": { \"version\": \"^1\" } } }]\n    }\n  ]\n}",
          "language": "json"
        }
      ],
      "anchor": "pipeline-configuration-structure"
    },
    {
      "id": "plugin-references-and-contracts",
      "title": "Plugin references and contracts",
      "blocks": [
        {
          "type": "list",
          "items": [
            "A step names its plugin: { \"name\": \"trivy\" }. Add \"filter\": { \"version\": \"^1\" } for a version range (exact, ^, ~, 1.x, 1.2 or latest); a version key beside name is refused. Without a filter your own plugin's default version is used. A new major never becomes the default on its own.",
            "To use another publisher's listing, add its handle: { \"publisher\": \"acme\", \"name\": \"terraform-plan\", \"filter\": { \"version\": \"^1\" } }. That resolves only acme's listing, and only through your organization's install; your own plugins are never considered. \"publisher\": \"pipeline-builder\" names the Official listing.",
            "Without a publisher, resolution goes: your organization's own plugin, then (for a team) the parent organization's shared plugin, then the Official listing through your install (an explicit install, else the implicit one).",
            "Shadowing: if your organization has its own plugin with an Official listing's name, yours wins. The pipeline editor flags each step that uses it and synth prints the warning PLUGIN_SHADOWS_LISTING; add \"publisher\": \"pipeline-builder\" to use the listing instead.",
            "For a listing, the version range is the install's version policy, narrowed by filter.version (for an implicit Official install, filter.version replaces the default range).",
            "Create and update refuse a reference with a publisher, or one that falls back to an Official listing, when it isn't installed, is blocked by your organization's consumption policy or can't resolve (400, with each step's reason). See Plugin Installing.",
            "If a plugin declares requiredMetadata / requiredVars (with types), the pipeline must supply them: a create or update that doesn't is refused with 400 TEMPLATE_CONTRACT_VIOLATION, listing each step's missing and ill-typed keys. Synth runs the same check.",
            "A security plugin's step always stops the pipeline when its scan fails: failureBehavior warn or ignore on one is refused with 400 FAILURE_BEHAVIOR_NOT_ALLOWED on pipeline create, update, bulk and Check, and on template create and update. The editor doesn't offer Warn or Ignore on such a step. To ship past a failing scan, exempt the step (see Getting past a failing scan).",
            "A security plugin may set a floor on the env keys that make its scan stricter or weaker (for example AUDIT_LEVEL for npm-audit, SNYK_SEVERITY_THRESHOLD for the snyk plugins, TRIVY_FAIL_ON for trivy): a step may make the scan stricter, never weaker. A step value below the floor, or a {{ … }} template in one, is refused with 400 SCAN_THRESHOLD_BELOW_FLOOR, shown on the step's environment variables.",
            "A plugin is a security plugin or it isn't, for every version: editing its category into or out of Security, or uploading a version that would change it, is refused with 409 PLUGIN_CATEGORY_LOCKED (bulk update skips the row as category_locked). Publish under a new plugin name instead.",
            "Deprecated versions still resolve, with a warning at synth. A yanked version of your own plugin resolves only for a step that pins that exact version (with a warning); a yanked listing version never resolves, even when pinned.",
            "Each deploy records which plugin version every step runs, so Reports → Plugins → Runs can show per-plugin success rates and durations."
          ]
        }
      ],
      "anchor": "plugin-references-and-contracts"
    },
    {
      "id": "metadata",
      "title": "Metadata",
      "blocks": [
        {
          "type": "text",
          "content": "Metadata keys override CodePipeline and CodeBuild defaults: compute, privileged mode, VPC networking, IAM roles, notifications, encryption. More specific scopes win:"
        },
        {
          "type": "table",
          "headers": [
            "Scope",
            "Where to set",
            "Applies to"
          ],
          "rows": [
            [
              "Pipeline",
              "global, then defaults.metadata, then synth.metadata",
              "Every step, including synth"
            ],
            [
              "Plugin reference",
              "A step's plugin.metadata",
              "That step"
            ],
            [
              "Step",
              "A step's metadata",
              "That step"
            ]
          ]
        },
        {
          "type": "text",
          "content": "In a JSON pipeline use each key's string value; the MetadataKeys constant names are for TypeScript. For example:"
        },
        {
          "type": "code",
          "content": "\"global\": {\n  \"aws:cdk:pipelines:codepipeline:selfmutation\": \"true\",\n  \"aws:cdk:notifications:topic:arn\": \"arn:aws:sns:us-east-1:123456789012:pipeline-events\"\n},\n\"stages\": [{\n  \"stageName\": \"Build\",\n  \"steps\": [{\n    \"plugin\": { \"name\": \"docker-build\" },\n    \"metadata\": {\n      \"aws:cdk:codebuild:buildenvironment:privileged\": \"true\",\n      \"aws:cdk:codebuild:buildenvironment:computetype\": \"BUILD_GENERAL1_LARGE\"\n    }\n  }]\n}]",
          "language": "json"
        },
        {
          "type": "note",
          "content": "There is no stage-level metadata. The full key list, grouped by the construct each key configures, is in Metadata Keys."
        }
      ],
      "anchor": "metadata"
    }
  ],
  "sourceDoc": "docs/pipelines.md"
};
