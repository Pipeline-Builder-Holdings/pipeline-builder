// GENERATED FROM docs/ai-generation.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: cdcaa6e2e01e7a3884fa2c7309c44c1b90cee43f8605a635ac4d2b439defd566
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
          "type": "table",
          "headers": [
            "Provider",
            "Models",
            "Enabled by"
          ],
          "rows": [
            [
              "Local model",
              "The models listed in OPENAI_COMPATIBLE_MODELS (default local)",
              "OPENAI_COMPATIBLE_BASE_URL"
            ],
            [
              "Anthropic",
              "Claude Sonnet 5.5, Claude Opus 5.5, Claude Fable 5.2, Claude Fable 5.1, Claude Haiku 5.5",
              "ANTHROPIC_API_KEY"
            ],
            [
              "OpenAI",
              "GPT-5.6 Sol, GPT-5.6 Terra, GPT-5.6 Luna",
              "OPENAI_API_KEY"
            ],
            [
              "Google",
              "Gemini 3.7 Flash, Gemini 3.1 Pro",
              "GOOGLE_GENERATIVE_AI_API_KEY"
            ],
            [
              "xAI (Grok)",
              "Grok 4.6, Grok 4.5, Grok 4.3",
              "XAI_API_KEY"
            ],
            [
              "Amazon Bedrock",
              "The listed inference profiles",
              "AI_BEDROCK_PROFILES (EKS Pod Identity role) or BEDROCK_ENABLED"
            ]
          ]
        },
        {
          "type": "note",
          "content": "A request that names no provider uses the organization's own provider key when an admin has configured one (Settings → Organization → AI). Otherwise it uses the platform default: AI_DEFAULT_PROVIDER when set, else the self-hosted Local model when it is configured, else the first configured provider. The dashboard's model pickers start on that same choice. See Environment Variables."
        }
      ],
      "anchor": "supported-ai-providers"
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
          "content": "You can also generate through the API. provider and model are both required:"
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
