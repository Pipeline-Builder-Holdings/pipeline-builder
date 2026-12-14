// GENERATED FROM docs/pipeline-toolchain.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: bd5e85ef28602f5899f4b5337376390a60f7777f80fbe5c179dc9cab13006e5b
// SPDX-License-Identifier: Apache-2.0
import { Wrench } from 'lucide-react';
import type { HelpTopic } from '../types';

export const pipelineToolchainTopic: HelpTopic = {
  "icon": Wrench,
  "id": "pipeline-toolchain",
  "title": "Pipeline toolchain",
  "description": "Which toolchain release your pipelines run, and how a release pin, your org default, the platform default and canary decide it.",
  "sections": [
    {
      "id": "what-the-toolchain-is",
      "title": "What the toolchain is",
      "blocks": [
        {
          "type": "text",
          "content": "Every pipeline synthesizes and self-mutates on a managed toolchain: the CodeBuild build image (pipeline-bootstrap, carrying pipeline-manager, the AWS CDK, cdk-assets and Node) and the cdk-synth synth step. The platform publishes the two together as one release with its own version, such as 1.4.2. You never pick their versions separately."
        },
        {
          "type": "note",
          "content": "Pipelines move to a new release on their next run. Changing a default never re-runs anything."
        }
      ],
      "anchor": "what-the-toolchain-is"
    },
    {
      "id": "who-decides-which-release-runs",
      "title": "Who decides which release runs",
      "blocks": [
        {
          "type": "text",
          "content": "The most specific setting wins, in this order:"
        },
        {
          "type": "table",
          "headers": [
            "Level",
            "Set by",
            "Applies to"
          ],
          "rows": [
            [
              "Release pin",
              "Anyone who can edit the pipeline, in the pipeline editor's Toolchain section",
              "That one pipeline"
            ],
            [
              "Org default",
              "Holders of toolchain:manage (Owners and Admins), in Settings → Organization → Pipelines → Pipeline toolchain",
              "Every unpinned pipeline in the organization and its teams, unless a team sets its own"
            ],
            [
              "Canary",
              "The platform operators, for a few organizations",
              "Unpinned pipelines of a canary organization without an org default"
            ],
            [
              "Platform default",
              "The platform operators",
              "Everyone else"
            ]
          ]
        },
        {
          "type": "list",
          "items": [
            "Release pin: holds one pipeline on an exact release, whatever the defaults do. Set the selector back to the default to stop pinning.",
            "Org default: holds the whole organization on a release, ahead of any canary and of platform promotions. \"Follow platform default\" removes it.",
            "Canary: the platform tries a new release on a few organizations before promoting it. An org default always beats canary, so canary has no effect while your org default is set.",
            "Platform default: the release the platform has promoted for everyone. Following it means you get each promotion automatically."
          ]
        },
        {
          "type": "text",
          "content": "See Organization Benefits for the routes behind the org default."
        }
      ],
      "anchor": "who-decides-which-release-runs"
    },
    {
      "id": "which-releases-you-can-choose",
      "title": "Which releases you can choose",
      "blocks": [
        {
          "type": "text",
          "content": "A pin or an org default may name only an eligible release: one that is live (not yanked, deprecated or inactive), has both halves, and has either been the platform default or is currently in canary for your organization. Anything else is refused with TOOLCHAIN_RELEASE_NOT_ELIGIBLE."
        },
        {
          "type": "list",
          "items": [
            "Deprecated and yanked releases can't be newly chosen. A pipeline or org already on one (including a default a team inherits) keeps resolving it: the release stays listed with a Deprecated or Yanked badge, and a warning on its card when it is your default, until you move off it. The platform default itself can't be deprecated.",
            "Your organization's toolchain:manage holders are notified when its default release is yanked or deprecated, picks up a fixable Critical or known-exploited finding, or falls more than three promoted releases behind the platform default. When a release is yanked, the pipeline writers of pipelines pinned to it are told too.",
            "The cdk-synth step has no version of its own: pinning it alone is refused with TOOLCHAIN_PIN_VIA_RELEASE. Pin the release instead.",
            "Templates never carry a toolchain pin; pipelines created from one follow the default."
          ]
        }
      ],
      "anchor": "which-releases-you-can-choose"
    },
    {
      "id": "setting-the-org-default",
      "title": "Setting the org default",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Settings → Organization → Pipelines → Pipeline toolchain shows the effective release and why, canary status, and how many pipelines are pinned or behind the default. Anyone with pipelines:read can see it; changing it needs toolchain:manage.",
            "The list shows the releases that matter to your organization: the platform default, your own or inherited default, the release you run now, every release one of your pipelines pins (with how many), the one you have selected, your canary and anything newer than the platform default. Older releases wait behind \"Show N older releases\", 20 at a time. The pipeline editor's Toolchain selector lists releases the same way.",
            "A release's scan line appears only on the platform default and on releases whose scan differs from it. A release with more fixable Critical, fixable High or known-exploited findings than the platform default is marked \"More vulnerabilities than the default\".",
            "Before saving, the confirmation says how many of your pipelines will move on their next run and how many pinned pipelines will not. Every change re-verifies your identity.",
            "History lists each change; \"Revert to previous\" sets the previous release again.",
            "A team without its own default inherits its root organization's (\"Inherit from …\")."
          ]
        }
      ],
      "anchor": "setting-the-org-default"
    },
    {
      "id": "for-platform-operators-the-toolchain-console",
      "title": "For platform operators: the Toolchain console",
      "blocks": [
        {
          "type": "text",
          "content": "Platform → Toolchain (/dashboard/toolchain) is the system organization's console for releases. It needs toolchain:operate, which only the system organization can hold (the Platform Operator role carries it). Every change re-verifies your identity and is audited. In the system organization, the Pipeline toolchain card links to it (\"Manage releases\", \"Clean up old releases\"); releases are deleted only there."
        },
        {
          "type": "table",
          "headers": [
            "Tab",
            "What it is for"
          ],
          "rows": [
            [
              "Releases",
              "Every release with both halves' digests and scans, status and notes. Edit notes, add canary orgs, set as default, deprecate, yank, delete."
            ],
            [
              "Rollout → Canary",
              "Try a release on a few orgs. An org with its own default is flagged: the canary has no effect there. \"Promote to platform default\" stays disabled until the gate passes: at least N synth runs across at least M orgs, with a failure rate within T points of the default's (defaults 20, 2, 5; each org counts for at most N/M runs, rounded up). \"Override and promote\" needs a written reason."
            ],
            [
              "Rollout → Adoption",
              "Pipelines on a release across all orgs, by how they resolve it (pin, org default, canary, platform default) and per org. Exports to CSV."
            ],
            [
              "Rollout → Affected",
              "Pipelines deployed on a release whose latest synth failed. \"Notify affected owners\" sends each owner pipeline-manager pipeline deploy --id <id>, which re-synthesizes against the current default."
            ],
            [
              "History",
              "Every platform-default change. \"Set previous as default\" is the normal rollback; its canary gate is waived."
            ],
            [
              "Cleanup",
              "Releases nothing references, older than the last 5 platform defaults. Delete is refused for anything still in use."
            ]
          ]
        },
        {
          "type": "list",
          "items": [
            "Set as default first shows every guard (both halves present and live, both scanned, within the fixable-Critical floor, toolchain metadata present, canary gate) and the blast radius: how many pipelines in how many orgs follow the platform default and will move on their next run, and how many orgs (own default) and pinned pipelines will not.",
            "If another operator changed the default while you were reviewing, the promotion is refused with TOOLCHAIN_DEFAULT_CHANGED; the preview refreshes and you confirm again.",
            "Yanking the platform default restores the previous one; the console shows which.",
            "The canary gate is advisory: run outcomes are reported from customer accounts, so it informs your decision and is not a security boundary."
          ]
        }
      ],
      "anchor": "for-platform-operators-the-toolchain-console"
    }
  ],
  "sourceDoc": "docs/pipeline-toolchain.md"
};
