// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Retrieval eval over the REAL docs corpus: questions people actually ask, in
 * their words, each with the page(s) that answer it. Asserts hit@ASK_TOP_K —
 * the page is among the chunks `answer_how_to` hands the model — for every one.
 *
 * The corpus is the one the service builds (`getDocsIndex` over the repo's
 * `docs/`, the non-product docs excluded), through the real ai-core index, so a
 * doc rewrite, a chunker change or a ranking change that loses a question fails
 * here. When one fails, fix the retrieval (ai-core's synonym map, the doc's
 * headings), not the fixture — unless the fixture names the wrong page.
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from '@jest/globals';
import { ASK_TOP_K } from '@pipeline-builder/ai-core';
import type { GroundingIndex } from '@pipeline-builder/ai-core';

process.env.ASK_DOCS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'docs');
const { getDocsIndex } = await import('../src/services/docs-index.js');

/** question → the doc files (relative to docs/) any one of which answers it. */
const FIXTURES: ReadonlyArray<readonly [question: string, expected: readonly string[]]> = [
  // Compliance
  ['how do I get a waiver for a compliance rule that blocks my pipeline', ['compliance.md']],
  ['who approves an exemption request', ['compliance.md']],
  ['what does a compliance rule look like', ['compliance.md']],
  ['how do I subscribe to the SOC2 rule library', ['compliance.md']],
  // Plugins: consuming
  ['how do I install a plugin from the catalog', ['plugin-installing.md']],
  ['how do I pin a plugin to a specific version', ['plugin-installing.md']],
  ['what does the trust tier of a plugin mean', ['plugin-installing.md', 'plugin-publishing.md']],
  ['who has to approve a plugin install change request', ['plugin-installing.md']],
  // Plugins: publishing
  ['how do I publish my plugin to the ecosystem', ['plugin-publishing.md']],
  ['how do I become a verified publisher', ['plugin-publishing.md']],
  ['my plugin version failed the vulnerability scan gate', ['plugin-publishing.md', 'plugin-installing.md']],
  ['how do I write a plugin spec', ['plugins/README.md', 'plugins.md', 'plugin-publishing.md']],
  // Pipelines
  ['how do I create a pipeline from the dashboard', ['pipelines.md', 'developer-guide.md', 'getting-started.md']],
  ['where do I see my last pipeline runs', ['dora-metrics.md', 'pipelines.md', 'developer-guide.md', 'pipeline-manager.md']],
  ['how do I use templates like {{ pipeline.name }} in a plugin', ['templates.md']],
  ['which toolchain release does my pipeline use', ['pipeline-toolchain.md']],
  ['how do I set the org default toolchain', ['pipeline-toolchain.md']],
  ['how do I deploy a pipeline through an account connector', ['aws-deployment.md', 'onboarding.md']],
  ['how do I change the compute size of a build step', ['developer-guide.md', 'metadata-keys.md']],
  // AI
  ['how do I generate a pipeline with AI', ['ai-generation.md']],
  ['can I use my own Bedrock API key', ['ai-generation.md']],
  ['what data is sent to the AI model', ['ai-generation.md']],
  // Access
  ['why is the apply button greyed out', ['permissions.md']],
  ['how do I give a teammate permission to edit pipelines', ['permissions.md']],
  ['how do I set up single sign-on with Okta', ['authentication.md']],
  ['how do I create an access key for the CLI', ['onboarding.md', 'authentication.md', 'pipeline-manager.md']],
  ['how do I turn on MFA', ['authentication.md']],
  // Plans, limits, billing
  // The per-tier presets are documented twice: the pricing table and the operator's PLAN_TIERS reference.
  ['how many pipelines can my plan create', ['quotas.md', 'organization-benefits.md', 'billing-bundles.md', 'environment-variables.md']],
  ['what happens when we run out of AI calls', ['quotas.md', 'ai-generation.md']],
  ['how do I buy more seats', ['billing-bundles.md']],
  ['how are CPU credits counted', ['quotas.md']],
  ['do you have discount codes or promotions', ['billing-discounts.md']],
  // Observability, reporting, audit
  ['how do I see DORA metrics for my team', ['dora-metrics.md']],
  ['how do I schedule a weekly report for my manager', ['stakeholder-reports.md']],
  ['how do I download the logs of a service', ['observability-logs.md']],
  ['who changed this pipeline, where is the audit log', ['audit-events.md']],
  ['how do I send alerts to Slack', ['notifications.md']],
  // Support, registry, errors
  ['how do I open a support case', ['support.md']],
  ['how do I copy an image tag in the registry', ['registry.md']],
  ['what does the error code QUOTA_EXCEEDED mean', ['error-handling.md', 'quotas.md']],
  ['why did I get TEMPLATE_UNKNOWN_PATH', ['templates.md', 'error-handling.md']],
  ['how do I rotate a secret', ['runbooks/secret-rotation.md']],
];

let index: GroundingIndex;
beforeAll(async () => {
  index = await getDocsIndex();
});

describe(`Ask retrieval eval: hit@${ASK_TOP_K} over the real docs`, () => {
  it('has a real corpus and a fixture set of useful size', () => {
    expect(index.size).toBeGreaterThan(500);
    expect(FIXTURES.length).toBeGreaterThanOrEqual(40);
  });

  it.each(FIXTURES)('%s', (question, expected) => {
    const docs = index.search(question, ASK_TOP_K).map((h) => h.doc.doc ?? h.doc.id.split('#')[0]);
    expect({ question, hit: docs.some((d) => expected.includes(d)), docs }).toEqual(expect.objectContaining({ hit: true }));
  });
});
