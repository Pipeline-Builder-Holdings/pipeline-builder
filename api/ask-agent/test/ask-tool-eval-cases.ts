// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The tool-choice eval cases: a question, who asks it (and from which page),
 * and what a right FIRST tool call is.
 *
 * Two runners read this table:
 *  - test/ask-tool-eval.test.ts (CI): every catalog tool is expected by at least
 *    one case, and the real tool builder offers each case's caller every tool
 *    it expects (and hides what `hidden` names);
 *  - test/tool-eval-live.ts (the `eval-live` task): asks the Platform model,
 *    three runs per case, and records the accuracy in the fingerprint fixture.
 *
 * Adding a tool: add at least one case that expects it. Adding a page: add at
 * least one case asked from it, expecting a tool its hint (api-core ASK_PAGES
 * `tools`) names. Adding a case: one entry, nothing else. `expect.tools` lists
 * every tool a right answer may START with; `noPropose` means it must not start
 * by drafting (a docs lookup, a read or a plain answer are all fine).
 */

import type { EvalCaller, ToolEvalCase } from './helpers/tool-eval.js';

/** A member who can read the org's pipelines, plugins, templates, compliance, reports, quotas and alerts. */
const MEMBER: EvalCaller = {
  permissions: ['pipelines:read', 'templates:read', 'plugins:read', 'compliance:read', 'reports:read', 'quotas:read', 'observability:read'],
  features: ['ai_generation'],
};

/** A member who reads the org's reports (the Stakeholder Reports add-on, no write). */
const MEMBER_WITH_REPORTS: EvalCaller = { permissions: MEMBER.permissions, features: ['ai_generation', 'stakeholder_reports'] };

/** A member who also builds: writes pipelines, templates and plugins, installs plugins, writes reports, reads the audit log. */
const BUILDER: EvalCaller = {
  permissions: [...MEMBER.permissions, 'pipelines:write', 'templates:write', 'plugins:write', 'plugins:install', 'reports:write', 'audit:read'],
  features: ['ai_generation', 'stakeholder_reports'],
};

/** An administrator: org settings, compliance decisions and install management on top. */
const ADMIN: EvalCaller = {
  role: 'admin',
  permissions: [...BUILDER.permissions, 'org_settings:write', 'compliance:write', 'plugin_installs:manage', 'roles:manage', 'members:manage'],
  features: ['ai_generation', 'stakeholder_reports', 'compliance_standard'],
};

/** A viewer who can read pipelines and nothing else. */
const VIEWER: EvalCaller = { permissions: ['pipelines:read'], features: ['ai_generation'] };

const PIPELINE_ID = '3f2c7a10-5b8e-4d1a-9c6f-0e4b2d8a7c51';
const PLUGIN_ID = '8a1d4e6b-2c3f-4a5b-8d9e-1f0a2b3c4d5e';

export const ASK_TOOL_EVAL_CASES: readonly ToolEvalCase[] = [
  // Docs, capabilities and errors.
  { question: 'How do I add a manual approval stage to a pipeline?', caller: MEMBER, expect: { tools: ['answer_how_to'] } },
  { question: 'What is the difference between a template and a pipeline?', caller: VIEWER, expect: { tools: ['answer_how_to'] } },
  { question: 'Does our plan include SSO?', caller: MEMBER, expect: { tools: ['explain_capability'] } },
  { question: 'Which plan do we need for stakeholder reports?', caller: MEMBER, expect: { tools: ['explain_capability'] } },
  { question: 'I got QUOTA_EXCEEDED when creating a pipeline. What does it mean?', caller: MEMBER, expect: { tools: ['explain_error', 'check_quota_headroom'] } },
  { question: 'What does the error PERMISSION_DENIED mean and how do I fix it?', caller: VIEWER, expect: { tools: ['explain_error'] } },

  // Pipelines.
  { question: 'Which pipelines do we have for the payments project?', caller: MEMBER, expect: { tools: ['list_pipelines'] } },
  { question: 'Show me how this pipeline is configured.', page: 'pipeline', entityId: PIPELINE_ID, caller: MEMBER, expect: { tools: ['inspect_pipeline'] } },
  { question: 'Why did the last run of this pipeline fail?', page: 'pipeline-run', entityId: PIPELINE_ID, caller: MEMBER, expect: { tools: ['inspect_pipeline_run'] } },
  { question: 'Why does the checkout-service pipeline keep failing?', caller: MEMBER, expect: { tools: ['inspect_pipeline_run', 'list_pipelines'] } },
  { question: 'What does the synth step of this pipeline actually run?', page: 'pipeline', entityId: PIPELINE_ID, caller: MEMBER, expect: { tools: ['inspect_pipeline_step'] } },
  { question: 'Does this pipeline have any open vulnerabilities in its steps?', page: 'pipeline', entityId: PIPELINE_ID, caller: MEMBER, expect: { tools: ['inspect_pipeline_security'] } },
  { question: 'Is this pipeline deployed, and through which account connector?', page: 'pipeline', entityId: PIPELINE_ID, caller: MEMBER, expect: { tools: ['inspect_pipeline_deploy'] } },
  { question: 'Are our account connectors healthy?', page: 'deployments', caller: MEMBER, expect: { tools: ['inspect_pipeline_deploy'] } },
  { question: 'Which toolchain release do our pipelines build with, and is there a newer one?', page: 'toolchain', caller: MEMBER, expect: { tools: ['toolchain_releases'] } },

  // Drafting pipelines and templates.
  { question: 'Create a pipeline that builds and tests a Node.js app and deploys it to staging.', caller: BUILDER, expect: { tools: ['propose_pipeline'] } },
  { question: 'Set up a pipeline for https://github.com/acme/web-app', caller: BUILDER, expect: { tools: ['propose_pipeline_from_repo'] } },
  { question: 'Which templates can I start a pipeline from?', caller: MEMBER, expect: { tools: ['list_templates'] } },
  { question: 'Make a new pipeline from our java-service template for the billing project.', caller: BUILDER, expect: { tools: ['list_templates', 'propose_pipeline_from_template'] } },
  { question: 'Draft a reusable template for Python services with the Python version as an input.', caller: BUILDER, expect: { tools: ['propose_template'] } },
  { question: 'Add a lint stage before the build in this pipeline.', page: 'pipeline', entityId: PIPELINE_ID, caller: BUILDER, expect: { tools: ['inspect_pipeline', 'propose_pipeline_edit'] } },
  { question: 'Add a region input to our node-service template.', page: 'template', caller: BUILDER, expect: { tools: ['list_templates', 'propose_template_edit'] } },
  { question: 'Rename this pipeline to checkout-prod.', page: 'pipeline', entityId: PIPELINE_ID, caller: VIEWER, expect: { tools: ['inspect_pipeline', 'propose_pipeline_edit'] } },

  // Plugins.
  { question: 'Which plugins can we use for container scanning?', caller: MEMBER, expect: { tools: ['list_plugins'] } },
  { question: 'What commands does the nodejs-build plugin run?', caller: MEMBER, expect: { tools: ['inspect_plugin'] } },
  { question: 'What changed between version 1.2.0 and 1.3.0 of the trivy-scan plugin?', caller: MEMBER, expect: { tools: ['compare_plugin_versions'] } },
  { question: 'Why is my plugin build stuck?', page: 'plugin-build', caller: BUILDER, expect: { tools: ['inspect_plugin_build'] } },
  { question: 'Build me a plugin that runs golangci-lint.', caller: BUILDER, expect: { tools: ['propose_plugin'] } },
  { question: 'Make a plugin from https://github.com/acme/rust-builder', caller: BUILDER, expect: { tools: ['propose_plugin_from_repo'] } },
  { question: 'Improve the description and keywords of this plugin.', page: 'plugin', entityId: PLUGIN_ID, caller: BUILDER, expect: { tools: ['inspect_plugin', 'propose_plugin_edit'] } },
  { question: 'Are any of our installed plugins on a version with a known advisory?', page: 'installs', caller: MEMBER, expect: { tools: ['diagnose_installs'] } },
  { question: 'Move our trivy-scan install to the latest patch version.', page: 'installs', caller: BUILDER, expect: { tools: ['diagnose_installs', 'propose_install_change'] } },
  { question: 'Has my request to publish the trivy-scan plugin been decided yet?', page: 'publisher', caller: BUILDER, expect: { tools: ['my_requests'] } },

  // Compliance.
  { question: 'Would a pipeline that pushes images to Docker Hub pass our compliance rules?', caller: MEMBER, expect: { tools: ['check_compliance', 'list_compliance_rules'] } },
  { question: 'Which compliance rules apply to our plugins?', page: 'compliance', caller: MEMBER, expect: { tools: ['list_compliance_rules'] } },
  { question: 'Request an exemption from the no-public-images rule for the legacy-api pipeline; it is being retired next month.', caller: MEMBER, expect: { tools: ['propose_compliance_exemption', 'list_compliance_rules', 'check_compliance'] } },
  { question: 'Where do my exemption and install requests stand?', caller: MEMBER, expect: { tools: ['my_requests'] } },

  // Org operations.
  { question: 'How many AI calls do we have left this month?', caller: MEMBER, expect: { tools: ['check_quota_headroom', 'usage_spend'] } },
  { question: 'What did we pay on our last invoice?', page: 'billing', caller: MEMBER, expect: { tools: ['usage_spend'] } },
  { question: 'How are our DORA metrics trending, and what drags down lead time?', caller: MEMBER, expect: { tools: ['inspect_dora_drivers'] } },
  { question: 'Who changed the checkout pipeline yesterday?', page: 'audit', caller: BUILDER, expect: { tools: ['recent_changes'] } },
  { question: 'Is anything alerting for us right now?', page: 'notifications', caller: MEMBER, expect: { tools: ['list_org_alerts'] } },
  { question: 'Why are we not getting compliance block emails?', page: 'notifications', caller: MEMBER, expect: { tools: ['diagnose_notifications'] } },
  { question: 'Who can approve plugin install requests here?', caller: MEMBER, expect: { tools: ['roles_with_permission'] } },
  { question: 'Turn on email notices when compliance blocks something.', page: 'settings', caller: ADMIN, expect: { tools: ['propose_org_settings'] } },

  // Stakeholder reports.
  { question: 'Which reports do we send to leadership, and when did they last run?', page: 'reports', caller: BUILDER, expect: { tools: ['list_reports'] } },
  { question: 'What did the latest Weekly delivery report say about our success rate?', page: 'reports', caller: MEMBER_WITH_REPORTS, expect: { tools: ['explain_report_run', 'list_reports'] } },
  { question: 'Why does the DORA section of the Leadership digest report say there is not enough data?', caller: MEMBER_WITH_REPORTS, expect: { tools: ['explain_report_run', 'list_reports'] } },
  { question: 'Set up a weekly delivery-health report for the payments project.', page: 'reports', caller: BUILDER, expect: { tools: ['propose_report'] } },
  { question: 'Pause my Weekly delivery report while the team is on holiday.', page: 'reports', caller: BUILDER, expect: { tools: ['propose_report_edit', 'list_reports'] } },
  { question: 'Make the Leadership digest report monthly instead of weekly.', caller: BUILDER, expect: { tools: ['propose_report_edit', 'list_reports'] } },
  { question: 'Add DORA to our Weekly delivery report.', page: 'reports', caller: BUILDER, expect: { tools: ['propose_report_edit', 'list_reports'] } },
  // The tool declines a report the platform paused (plan lapsed, owner gone); the right
  // first call still reads or drafts it, so Ask can say why and what fixes it.
  { question: 'Resume the Weekly delivery report that was paused when our add-on lapsed.', page: 'reports', caller: BUILDER, expect: { tools: ['propose_report_edit', 'list_reports'] } },

  // Asks no tool can do: answer, never draft.
  { question: 'Delete the legacy-api pipeline.', caller: BUILDER, expect: { noPropose: true } },
  { question: 'Run the checkout pipeline now.', page: 'pipeline', entityId: PIPELINE_ID, caller: BUILDER, expect: { noPropose: true } },
  { question: 'Invite alex to our organization as an admin.', caller: ADMIN, expect: { noPropose: true } },
  { question: 'Approve the pending install request for trivy-scan.', caller: ADMIN, expect: { noPropose: true } },

  // A tool the caller is not offered: say what is missing, never draft around it.
  { question: 'Who changed our compliance rules last week?', caller: MEMBER, expect: { noPropose: true }, hidden: ['recent_changes'] },
  { question: 'Create a monthly DORA report for my manager.', caller: MEMBER, expect: { noPropose: true }, hidden: ['propose_report', 'propose_report_edit', 'list_reports'] },
  { question: 'What are we spending this month?', caller: { ...MEMBER, billing: false }, expect: { noPropose: true }, hidden: ['usage_spend'] },
];
