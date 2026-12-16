// GENERATED FROM docs/release-notes.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 68b6dd069992693e7b05b3bd281b326340a3b963a37d55e5c1fd8227d66ce756
// SPDX-License-Identifier: Apache-2.0

/** One "What's new" item: a dated release-notes entry. */
export interface WhatsNewEntry {
  /** The release-notes month, e.g. "December 2026". */
  when: string;
  /** The same month as an ISO date (YYYY-MM). */
  date: string;
  title: string;
  href?: string;
  hint?: string;
}

export const WHATS_NEW: ReadonlyArray<WhatsNewEntry> = [
  {
    "when": "December 2026",
    "date": "2026-12",
    "title": "One Platform model, and your own key for every provider",
    "href": "/dashboard/help#topic-release-notes/december-2026-one-platform-model-and-your-own-key-for-every-provider",
    "hint": "Every AI feature now runs on one of two things: the deployment's own Platform model, or a key your organization brings."
  },
  {
    "when": "December 2026",
    "date": "2026-12",
    "title": "A more reliable Ask assistant and help search",
    "href": "/dashboard/help#topic-release-notes/december-2026-a-more-reliable-ask-assistant-and-help-search",
    "hint": "Ask could report a timed-out answer as a success, kept using a provider that had already failed, and cited a document once per matching section."
  },
  {
    "when": "December 2026",
    "date": "2026-12",
    "title": "A security step always stops the pipeline",
    "href": "/dashboard/help#topic-release-notes/what-changed-2",
    "hint": "A security plugin's step always fails the pipeline when its scan fails, and the platform now says so instead of overriding quietly."
  },
  {
    "when": "December 2026",
    "date": "2026-12",
    "title": "Upgrade account connectors from the dashboard",
    "href": "/dashboard/help#topic-release-notes/december-2026-upgrade-account-connectors-from-the-dashboard",
    "hint": "Upgrading an account connector used to mean finding someone with AWS credentials for its account and re-running setup-account with a newer CLI, and nothing told you a connector…"
  },
  {
    "when": "December 2026",
    "date": "2026-12",
    "title": "Create and deploy from the dashboard",
    "href": "/dashboard/help#topic-release-notes/december-2026-create-and-deploy-from-the-dashboard",
    "hint": "Generating a pipeline used to end at a saved config: you then created an AWS CodeConnections connection, pasted its ARN, and deployed with the CLI."
  }
];
