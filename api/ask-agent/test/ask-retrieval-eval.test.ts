// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Retrieval eval over the REAL docs corpus: questions people actually ask, in
 * their words, each with the page(s) that answer it. Asserts hit@ASK_TOP_K —
 * the page is among the chunks `answer_how_to` hands the model — for every one.
 *
 * The corpus is the one the service builds (`getDocsIndex` over the repo's
 * `docs/`, the non-product docs excluded), searched the way `answer_how_to`
 * searches it: `searchMerged` over one or more phrasings, with a tenant's
 * scope (the operator-only docs left out) unless a block says it is a
 * superadmin's. So a doc rewrite, a chunker change, a ranking change or a merge
 * change that loses a question fails here. When one fails, fix the retrieval
 * (ai-core's synonym map, the doc's headings), not the fixture — unless the
 * fixture names the wrong page.
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from '@jest/globals';
import { ASK_TOP_K } from '@pipeline-builder/ai-core';
import type { GroundingIndex } from '@pipeline-builder/ai-core';

process.env.ASK_DOCS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'docs');
const { getDocsIndex, OPERATOR_DOCS } = await import('../src/services/docs-index.js');
const { searchMerged, searchScope } = await import('../src/services/tools/knowledge.js');

const TENANT = searchScope({ isSuperAdmin: false });
const SUPERADMIN = searchScope({ isSuperAdmin: true });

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
  ['my plugin version failed the vulnerability scan gate', ['plugin-publishing.md']],
  ['how do I write a plugin spec', ['plugins.md', 'plugins/README.md']],
  // Pipelines
  ['how do I create a pipeline from the dashboard', ['pipelines.md', 'developer-guide.md', 'getting-started.md']],
  // The Pipelines → Failures tab and each pipeline's Runs tab.
  ['where do I see my last pipeline runs', ['dora-metrics.md']],
  ['how do I use templates like {{ pipeline.name }} in a plugin', ['templates.md']],
  ['which toolchain release does my pipeline use', ['pipeline-toolchain.md']],
  ['how do I set the org default toolchain', ['pipeline-toolchain.md']],
  ['how do I deploy a pipeline through an account connector', ['aws-deployment.md']],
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
  // "How many X can my plan have" is explain_capability's, from the live catalogs
  // (test/knowledge-tools.test.ts), not the docs': their tier table can lag the catalog.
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
  // Connectors
  ['why is my account connector offline', ['aws-deployment.md']],
  ['how do I upgrade the account connector', ['aws-deployment.md']],
  ['which connector does my pipeline deploy through by default', ['aws-deployment.md']],
  // Security
  ['how do I upload a security report from my build', ['plugins/security.md', 'api-reference.md']],
  ['how do I accept a vulnerability on a pipeline as a false positive', ['plugin-publishing.md', 'plugins/security.md']],
  // Reporting
  ['what is the pipeline maturity scorecard grade', ['dora-metrics.md', 'developer-portal.md']],
  ['which stages are flaky', ['dora-metrics.md']],
  ['how long is pipeline run history kept', ['dora-metrics.md']],
  // Billing
  ['where do I download my invoices', ['billing-bundles.md']],
  ['what is in the Pro plan', ['billing-bundles.md', 'quotas.md']],
  ['how do I switch to annual billing', ['billing-bundles.md']],
  // Observability
  ['how do I silence an alert', ['notifications.md', 'oncall-paging.md']],
  ['how do I page on-call with PagerDuty', ['oncall-paging.md']],
  ['how do I send incidents from Datadog for DORA', ['incidents-webhook.md']],
  // Access
  ['how do I create a service account for CI', ['authentication.md']],
  ['how do I create a custom role', ['permissions.md']],
  ['how do I invite a teammate', ['onboarding.md', 'permissions.md']],
  ['how do I provision users with SCIM', ['authentication.md']],
  ['how do I map Okta groups to roles', ['authentication.md']],
  // Registry
  ['how do I promote an image tag to production in the registry', ['registry.md']],
  ['how do I pull a plugin image from the registry with docker', ['registry.md']],
  // Build configuration
  ['how do I override a plugin\'s timeout in my pipeline', ['metadata-keys.md']],
  // Ask itself
  ['can Ask change settings for me', ['ai-generation.md']],
  ['what can Ask read about my plugins', ['ai-generation.md']],
  ['how do I turn off AI for my organization', ['ai-generation.md']],
  // Ask and stakeholder reports: Ask drafts a new report (propose_report) and finds one (list_reports);
  // changing an existing report is the Reports page's.
  ['set up a weekly report', ['stakeholder-reports.md', 'ai-generation.md']],
  ['send the leads a monthly health report', ['stakeholder-reports.md']],
  ['can Ask create reports?', ['ai-generation.md', 'stakeholder-reports.md']],
  ['change my report to monthly', ['stakeholder-reports.md']],
  ['why are DORA panels locked in my report', ['stakeholder-reports.md']],
  ['download last month\'s report as a PDF', ['stakeholder-reports.md']],
  ['how do I share a report outside the company', ['stakeholder-reports.md']],
  ['can Ask find my report', ['stakeholder-reports.md', 'ai-generation.md']],
  // Other
  ['how do I start from a sample pipeline', ['samples.md']],
  ['how do I transfer a plugin to another publisher', ['plugin-publishing.md']],
];

/**
 * The model's usual call: the user's words plus the docs' likely term, merged
 * (one hit per chunk, its best score). Each must land through the merge.
 */
const PHRASED: ReadonlyArray<readonly [phrasings: readonly string[], expected: readonly string[]]> = [
  [['get a waiver', 'compliance exemption'], ['compliance.md']],
  [['add a plugin to my org', 'install plugin from catalog'], ['plugin-installing.md']],
  [['why did my build fail', 'pipeline execution failure'], ['dora-metrics.md', 'pipelines.md']],
  [['what does my plan include', 'tier features and limits'], ['billing-bundles.md', 'quotas.md']],
  [['who can approve this', 'approval permission role'], ['permissions.md', 'plugin-installing.md', 'compliance.md']],
  [['page me when it breaks', 'on-call paging alert'], ['oncall-paging.md', 'notifications.md']],
];

/** A superadmin's questions, answered from the operator-only docs a tenant is never grounded on. */
const OPERATOR_FIXTURES: ReadonlyArray<readonly [question: string, expected: readonly string[]]> = [
  ['how do I rotate a secret', ['runbooks/secret-rotation.md']],
  ['how do I fail over Postgres to the standby', ['runbooks/postgres-failover.md']],
  ['how do I set up Stripe as the billing provider', ['billing-providers.md']],
];

let index: GroundingIndex;
beforeAll(async () => {
  index = await getDocsIndex();
});

const docsOf = (phrasings: readonly string[], scope: typeof TENANT) =>
  searchMerged(index, phrasings, ASK_TOP_K, scope).map((h) => h.doc.doc ?? h.doc.id.split('#')[0]!);

describe(`Ask retrieval eval: hit@${ASK_TOP_K} over the real docs, through answer_how_to's search`, () => {
  it('has a real corpus and a fixture set of useful size', () => {
    expect(index.size).toBeGreaterThan(500);
    expect(FIXTURES.length).toBeGreaterThanOrEqual(66);
  });

  it.each(FIXTURES)('%s', (question, expected) => {
    const docs = docsOf([question], TENANT);
    expect({ question, hit: docs.some((d) => expected.includes(d)), docs }).toEqual(expect.objectContaining({ hit: true }));
  });

  it.each(PHRASED)('merged %j', (phrasings, expected) => {
    const docs = docsOf(phrasings, TENANT);
    expect({ phrasings, hit: docs.some((d) => expected.includes(d)), docs }).toEqual(expect.objectContaining({ hit: true }));
  });

  it('never grounds a tenant on an operator-only doc', () => {
    const leaks = [...FIXTURES.map(([q]) => [q] as const), ...PHRASED.map(([p]) => p)]
      .map((phrasings) => ({ phrasings, operatorDocs: docsOf(phrasings, TENANT).filter((d) => OPERATOR_DOCS.has(d)) }))
      .filter((r) => r.operatorDocs.length > 0);
    expect(leaks).toEqual([]);
  });

  it.each(OPERATOR_FIXTURES)('superadmin: %s', (question, expected) => {
    const docs = docsOf([question], SUPERADMIN);
    expect({ question, hit: docs.some((d) => expected.includes(d)), docs }).toEqual(expect.objectContaining({ hit: true }));
  });
});
