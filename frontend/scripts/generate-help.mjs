// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate the in-app help topics FROM `docs/*.md` — the single source of truth
 * (the same corpus the Ask agent grounds on). Eliminates the hand-copy drift
 * between the help center and the docs.
 *
 * For each manifest entry it parses the mapped markdown doc into the structured
 * `HelpTopic` (sections of typed `ContentBlock`s the help renderer expects) and
 * writes `src/lib/help/generated/<id>.ts`. The manifest supplies the metadata
 * markdown lacks: the lucide icon, the display title/description, and the source
 * doc. Every help topic comes from a doc; there are no hand-authored topics.
 *
 * Every product and operations doc under `docs/` and `docs/runbooks/` is mapped.
 * Deliberately absent: the two indexes (`README.md`, `content-index.md`), which
 * are link lists; the per-category plugin docs under `docs/plugins/`, which the
 * `plugins` topic already covers; and the two repo-contributor docs
 * (`testing.md`, `permission-contract.md`), which document the test suite rather
 * than the product.
 *
 * It also writes `generated/whats-new.ts`, the Help page's "What's new" feed,
 * from the newest dated entries (`## <Month> <YYYY>: <title>`) of
 * `docs/release-notes.md`, so the feed cannot fall behind the release notes.
 *
 * Run: `npm run generate:help` (from frontend/). Idempotent.
 * `--check` writes nothing and exits 1 when any generated file differs from what
 * would be written, or a file in generated/ is no longer produced
 * (`test/help-generated-drift.test.ts` runs it).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(HERE, '..');
const DOCS = join(FRONTEND, '..', 'docs');
const OUT = join(FRONTEND, 'src', 'lib', 'help', 'generated');
const CHECK = process.argv.includes('--check');

/** id → { icon (lucide), title, description, doc (basename under docs/) }. */
const MANIFEST = [
  { id: 'getting-started', icon: 'Rocket', title: 'Getting Started', description: 'Quick overview and creating your first pipeline', doc: 'getting-started.md' },
  { id: 'pipelines', icon: 'GitBranch', title: 'Pipelines', description: 'Creating, managing, and deploying CI/CD pipelines', doc: 'pipelines.md' },
  { id: 'pipeline-toolchain', icon: 'Wrench', title: 'Pipeline toolchain', description: 'Which toolchain release your pipelines run, and how a release pin, your org default, the platform default and canary decide it.', doc: 'pipeline-toolchain.md' },
  { id: 'plugins', icon: 'Puzzle', title: 'Plugins', description: 'Plugin directory, installs, consumption policy, publisher references, reviews and ratings, structure, spec fields, lifecycle, supply chain and secrets', doc: 'plugins.md' },
  { id: 'ai-generation', icon: 'Sparkles', title: 'AI Generation', description: 'AI-powered pipeline and plugin creation', doc: 'ai-generation.md' },
  { id: 'registry', icon: 'Boxes', title: 'Registry', description: 'Browse the Docker image registry, view manifests, and promote tags across orgs.', doc: 'registry.md' },
  { id: 'organization-benefits', icon: 'Building2', title: 'Organization Benefits', description: 'How Pipeline Builder transforms CI/CD for engineering organizations', doc: 'organization-benefits.md' },
  { id: 'architecture-flow', icon: 'Workflow', title: 'Architecture & Flow', description: 'How Pipeline Builder turns plugins and pipelines into running AWS CodePipelines', doc: 'architecture-flow.md' },
  { id: 'developer-guide', icon: 'Code2', title: 'Developer Guide', description: 'Practical benefits and workflows for developers using Pipeline Builder', doc: 'developer-guide.md' },
  { id: 'templates', icon: 'Braces', title: 'Templates', description: 'Synth-time {{ … }} templating for pipelines and plugins', doc: 'templates.md' },
  { id: 'metadata-keys', icon: 'KeyRound', title: 'Metadata Keys', description: 'Strongly-typed keys for customizing CodePipeline and CodeBuild resources at synth time', doc: 'metadata-keys.md' },
  { id: 'cdk-usage', icon: 'Boxes', title: 'CDK Usage', description: 'Define pipelines as infrastructure-as-code with the PipelineBuilder CDK construct', doc: 'cdk-usage.md' },
  { id: 'samples', icon: 'FolderGit2', title: 'Samples', description: 'Ready-to-use pipeline configurations and CDK examples', doc: 'samples.md' },
  { id: 'compliance', icon: 'ShieldCheck', title: 'Compliance', description: 'Per-organization rule enforcement for plugins and pipelines', doc: 'compliance.md' },
  { id: 'audit-events', icon: 'ScrollText', title: 'Audit Events', description: 'How Pipeline Builder records and surfaces audit events', doc: 'audit-events.md' },
  { id: 'api-reference', icon: 'Code', title: 'API Reference', description: 'REST API endpoints and usage examples', doc: 'api-reference.md' },
  { id: 'env-variables', icon: 'FileCode', title: 'Environment Variables', description: 'Configuration reference for all services', doc: 'environment-variables.md' },
  { id: 'deployment', icon: 'Server', title: 'Deployment', description: 'Install with the pipeline-manager CLI, plus Local, Minikube, and AWS guides', doc: 'aws-deployment.md' },
  { id: 'cli-reference', icon: 'Terminal', title: 'CLI Reference', description: 'Pipeline Manager CLI commands and usage', doc: 'pipeline-manager.md' },
  { id: 'onboarding', icon: 'Rocket', title: 'Onboarding an Organization', description: 'First admin: login, org, members, access keys, event reporting, first pipeline', doc: 'onboarding.md' },
  { id: 'plugin-publishing', icon: 'Store', title: 'Plugin Publishing', description: 'Publish plugins to the ecosystem: publisher profile, listings limits, publish requests, accept-or-edit metadata, review', doc: 'plugin-publishing.md' },
  { id: 'plugin-installing', icon: 'PackagePlus', title: 'Plugin Installing', description: 'Use ecosystem plugins: the catalog, installs and version policies, implicit Official installs, consumption policy, publisher references', doc: 'plugin-installing.md' },
  { id: 'developer-portal', icon: 'LayoutDashboard', title: 'Developer Portal', description: 'Catalog ownership, My Services, golden-path templates, maturity scorecards', doc: 'developer-portal.md' },
  { id: 'authentication', icon: 'Lock', title: 'Authentication & SSO', description: 'Sign-in, MFA and assurance, enterprise SSO (OIDC / SAML), sessions and machine credentials', doc: 'authentication.md' },
  { id: 'permissions', icon: 'UserCog', title: 'Roles & Permissions', description: 'Permission catalog, built-in Roles, enforcement, session invalidation', doc: 'permissions.md' },
  { id: 'billing-providers', icon: 'CreditCard', title: 'Billing Providers', description: 'Stripe and AWS Marketplace setup — keys, webhooks, entitlements, metering', doc: 'billing-providers.md' },
  { id: 'billing-bundles', icon: 'Package', title: 'Billing Add-on Bundles', description: 'Stackable add-ons that raise pooled caps (seats, pipelines, plugins, storage)', doc: 'billing-bundles.md' },
  { id: 'billing-discounts', icon: 'BadgePercent', title: 'Billing Discounts', description: 'Coupon codes and usage credits — one-time, recurring, or credit grants', doc: 'billing-discounts.md' },
  { id: 'quotas', icon: 'Gauge', title: 'Quotas & Usage', description: 'What is metered and checked, apiCalls vs automationCalls, limits, warnings, the usage breakdown and what a quota error tells you', doc: 'quotas.md' },
  { id: 'deploy-operations', icon: 'Wrench', title: 'Deploy Operations', description: 'Operator runbook — preflight, secret rotation, backups & DR, teardown', doc: 'deploy-operations.md' },
  { id: 'service-mesh', icon: 'Network', title: 'Service Mesh', description: 'Istio ambient — STRICT mTLS, identity-based L4 authorization, per-route L7 policy', doc: 'service-mesh.md' },
  { id: 'observability-logs', icon: 'FileSearch', title: 'Logs', description: 'Per-organization application logs — search syntax, entry detail, download, masking', doc: 'observability-logs.md' },
  { id: 'notifications', icon: 'Bell', title: 'Notifications', description: 'Email, Slack, webhooks and the in-app inbox — what an operator enables and what an organization configures', doc: 'notifications.md' },
  { id: 'dora-metrics', icon: 'Gauge', title: 'DORA Metrics', description: 'Deploy frequency, change-failure rate, MTTR, measured lead time, build health', doc: 'dora-metrics.md' },
  { id: 'stakeholder-reports', icon: 'FileText', title: 'Stakeholder Reports', description: 'Scheduled manager-facing reports — frozen snapshots, review and publish, recipients, share links', doc: 'stakeholder-reports.md' },
  { id: 'release-notes', icon: 'Megaphone', title: 'Release Notes', description: 'Changes that move a number you already watch: what changed, why, and what you will see', doc: 'release-notes.md' },
  { id: 'incidents-webhook', icon: 'Siren', title: 'Incident Webhook', description: 'Point PagerDuty, Datadog or Alertmanager at the platform for automated CFR and MTTR', doc: 'incidents-webhook.md' },
  { id: 'oncall-paging', icon: 'BellRing', title: 'On-call Paging', description: 'Wake a human for support criticals — PagerDuty Events v2, the enable knob, and the alerts about alert delivery itself', doc: 'oncall-paging.md' },
  { id: 'support', icon: 'LifeBuoy', title: 'Support', description: 'Support cases, named contacts, the three response targets and how first response is measured', doc: 'support.md' },
  // RUNBOOKS. Sub-directory docs used to be out of scope here, which left the
  // five operator procedures reachable only from the repository — and the Ask
  // agent, which DOES index `docs/runbooks/**`, could only cite them by linking
  // out to the public docs site, sending the reader away from the dashboard to
  // read something that could have been in it. They are the content someone
  // needs most urgently and is least able to go hunting for, so they belong in
  // the help centre next to everything else.
  { id: 'runbook-postgres-failover', icon: 'Siren', title: 'Runbook: Postgres Failover', description: 'Promote the streaming standby when the primary is gone — deciding to, the loss window, repointing the write path', doc: 'runbooks/postgres-failover.md' },
  { id: 'runbook-postgres-scaling', icon: 'Gauge', title: 'Runbook: Postgres Scaling', description: 'The resource ladder, read replicas, replication lag, and the slot that can stop the write path', doc: 'runbooks/postgres-scaling.md' },
  { id: 'runbook-secret-rotation', icon: 'KeyRound', title: 'Runbook: Secret Rotation', description: 'Rotate any secret with zero downtime — overlap windows, restart order, verification, rollback', doc: 'runbooks/secret-rotation.md' },
  { id: 'runbook-access-keys', icon: 'Lock', title: 'Runbook: Access Keys & Machine Credentials', description: 'Issue personal access keys and provision the stored machine credentials an install needs', doc: 'runbooks/access-key-cutover.md' },
  { id: 'runbook-ecosystem-moderation', icon: 'ShieldCheck', title: 'Runbook: Ecosystem Moderation', description: 'Work the publish-request queue: SLAs, two-person approval, takedowns, re-sign jobs', doc: 'runbooks/ecosystem-moderation.md' },
  { id: 'error-handling', icon: 'TriangleAlert', title: 'Error Handling', description: 'The error-to-HTTP convention and the typed AppError catalog', doc: 'error-handling.md' },
];

const camel = (id) => id.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';

/**
 * Strip inline markdown to plain text (the help renderer shows text, not markdown).
 * Iterates so nested emphasis (bold containing italic) fully unwraps, and never
 * strips a lone `_` so snake_case identifiers survive.
 */
function stripInline(s) {
  let prev;
  do {
    prev = s;
    s = s
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')       // images → alt text
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')         // links → text
      .replace(/`([^`]+)`/g, '$1')                      // inline code
      .replace(/\*\*([\s\S]+?)\*\*/g, '$1')             // bold (non-greedy; may wrap italic)
      .replace(/__([\s\S]+?)__/g, '$1')                 // bold (underscore)
      .replace(/\*([^*\s][\s\S]*?)\*/g, '$1');          // italic (paired *, not ** or a lone *)
  } while (s !== prev);
  return s.trim();
}

/** Parse a markdown table block (rows of `| a | b |`, with a `|---|` separator). */
function parseTable(lines) {
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => stripInline(c.trim()));
  const headers = cells(lines[0]);
  const rows = lines.slice(2).map(cells);
  return { type: 'table', headers, rows };
}

const SUBHEAD = ' H:'; // sentinel marking an H3+ heading captured as a lead-in

/**
 * Convert a block of markdown lines into typed ContentBlocks. Reusable so a
 * blockquote's inner content (after stripping `> `) is parsed the SAME way —
 * that's what keeps code fences, lists, and multi-paragraph text inside a
 * blockquote intact instead of leaking raw `>`-prefixed markup.
 */
function parseBlocks(lines) {
  const blocks = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    const t = stripInline(para.join(' ').replace(/\s+/g, ' ')).trim();
    if (t) blocks.push({ type: 'text', content: t });
    para = [];
  };
  const flushList = () => { if (list) { blocks.push({ type: 'list', items: list }); list = null; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // H3+ lead-in (captured by toSections as a sentinel) → a text block.
    if (line.startsWith(SUBHEAD)) { flushPara(); flushList(); blocks.push({ type: 'text', content: line.slice(SUBHEAD.length) }); continue; }

    // Fenced code block, by the rule `fenceTracker` (and the Ask chunker) uses:
    // ``` or ~~~, possibly indented (a fence inside a list item), closed only by
    // its own marker character at least as long. The fence's indentation is
    // stripped from its lines. An info string may follow the language.
    const fence = /^(\s*)(`{3,}|~{3,})\s*(\w*)/.exec(line);
    if (fence) {
      flushPara(); flushList();
      const [, indent, marker, lang] = fence;
      const closes = (l) => {
        const m = /^\s*(`{3,}|~{3,})\s*$/.exec(l);
        return !!m && m[1][0] === marker[0] && m[1].length >= marker.length;
      };
      const dedent = (l) => (l.startsWith(indent) ? l.slice(indent.length) : l.trimStart());
      const code = [];
      i++;
      while (i < lines.length && !closes(lines[i])) { code.push(dedent(lines[i])); i++; }
      blocks.push(lang ? { type: 'code', content: code.join('\n'), language: lang } : { type: 'code', content: code.join('\n') });
      continue;
    }

    // Table (header row + a |---| separator).
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      flushPara(); flushList();
      const tbl = [line];
      let j = i + 1;
      while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j])) { tbl.push(lines[j]); j++; }
      blocks.push(parseTable(tbl));
      i = j - 1;
      continue;
    }

    // Blockquote → accumulate the consecutive `>` lines, strip the prefix, and
    // recurse so nested code/lists/paragraphs are parsed properly. A short
    // single-paragraph quote becomes a note/warning callout; a rich multi-block
    // quote is inlined as its constituent blocks (correct content over styling).
    if (/^>/.test(line)) {
      flushPara(); flushList();
      const inner = [];
      while (i < lines.length && /^>/.test(lines[i])) { inner.push(lines[i].replace(/^>\s?/, '')); i++; }
      i--;
      const innerBlocks = parseBlocks(inner);
      if (innerBlocks.length === 1 && innerBlocks[0].type === 'text') {
        const c = innerBlocks[0].content;
        const warn = /^(⚠|warning|caution|danger)/i.test(c);
        blocks.push({ type: warn ? 'warning' : 'note', content: c });
      } else {
        blocks.push(...innerBlocks);
      }
      continue;
    }

    // List item (unordered or ordered) → fold into one list block.
    const li = line.match(/^\s*[-*+]\s+(.*)$/) || line.match(/^\s*\d+\.\s+(.*)$/);
    if (li) { flushPara(); if (!list) list = []; list.push(stripInline(li[1])); continue; }

    // Horizontal rule / blank → flush both (rule and blank both end a block).
    if (/^(---+|\*\*\*+)\s*$/.test(line)) { flushPara(); flushList(); continue; }
    if (line.trim() === '') { flushPara(); flushList(); continue; }

    // Paragraph text — flush any pending list FIRST so ordering stays correct
    // (a paragraph right after a list must come after the list block).
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return blocks;
}

/**
 * The fence rule the Ask chunker uses (packages/ai-core grounding.ts): a fence
 * opens on ``` or ~~~ and closes only on its own marker character with at least
 * the opening length. A `#` line inside one is code, not a heading — a shell
 * comment in an example used to be dropped as an H1 here, or split the section.
 */
function fenceTracker() {
  let fence;
  return (line) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (!fence || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence ? undefined : marker;
      return true;
    }
    return fence !== undefined;
  };
}

/** Convert a doc's markdown body into HelpSections (split on H2). */
function toSections(md) {
  // Strip Jekyll frontmatter + liquid tags ({% raw %}, {% endraw %}, …) and HTML
  // comments (the copyright header, and the BEGIN/END markers around generated
  // sections such as api-reference.md's route index), which are never prose.
  const body = md.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '').replace(/\{%[^%]*%\}/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const lines = body.split('\n');
  const inCode = fenceTracker();

  const sections = [];
  let current = { id: 'overview', title: 'Overview', lines: [], rawHeading: undefined };
  const push = () => {
    const blocks = parseBlocks(current.lines);
    if (blocks.length) sections.push({ id: current.id, title: current.title, blocks, rawHeading: current.rawHeading });
  };

  for (const line of lines) {
    const h = inCode(line) ? null : line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const title = stripInline(h[2]);
      if (level === 1) continue;                 // topic title comes from the manifest
      if (level === 2) { push(); current = { id: slug(title), title, lines: [], rawHeading: h[2].trim() }; continue; }
      current.lines.push(`${SUBHEAD}${title}`);  // H3+ → a lead-in text block
      continue;
    }
    current.lines.push(line);
  }
  push();
  return sections;
}

/**
 * The Ask chunker itself, from ai-core's BUILD output. A citation links
 * `#topic-<topic>/<anchor>` with the anchor the chunker gave the chunk, so the
 * section ids must be ITS anchors — recomputing them here drifted (a `##`
 * repeated after an identical `###` is numbered across every heading level; a
 * heading with no ASCII letters or digits becomes `section-<chunk count>`).
 */
const GROUNDING = join(FRONTEND, '..', 'packages', 'ai-core', 'lib', 'grounding.js');
if (!existsSync(GROUNDING)) {
  console.error(`generate-help needs the built ai-core (${GROUNDING}): run \`npx tsc --build\` in packages/ai-core first.`);
  process.exit(1);
}
const { chunkMarkdown } = await import(pathToFileURL(GROUNDING).href);

/** Every heading of the RAW doc, in order, as the chunker sees them. */
function rawHeadings(md) {
  const body = md.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
  const inCode = fenceTracker();
  const out = [];
  for (const line of body.split('\n')) {
    const m = inCode(line) ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (m) out.push({ level: m[1].length, text: m[2].trim() });
  }
  return out;
}

/**
 * Give each section the chunker's anchor for its heading (`anchor`) and the
 * anchors of the chunks under it (`subAnchors`: its `###` headings), so a
 * citation of any chunk — split parts share their section's anchor — lands on
 * the section holding it. The pre-`##` section, when no heading chunk covers
 * it, is `intro` (an intro chunk's citation carries no anchor).
 */
function withAnchors(md, sections, docId) {
  const headings = rawHeadings(md);
  // Each chunk's heading, as an index into `headings` (-1: before any heading).
  const chunkAnchors = [];
  let p = -1;
  for (const c of chunkMarkdown(md, { id: docId })) {
    if (!c.anchor) continue;
    const last = chunkAnchors[chunkAnchors.length - 1];
    if (last && last.anchor === c.anchor) continue; // a split part of the same section
    p++;
    while (p < headings.length && headings[p].text !== c.title) p++;
    if (p >= headings.length) throw new Error(`docs/${docId}: chunk "${c.id}" matches no heading`);
    chunkAnchors.push({ anchor: c.anchor, heading: p });
  }
  // Each `##` section's heading index (the body it was cut from has no HTML
  // comments, so match in order by text rather than by position).
  let q = -1;
  const starts = sections.map((s) => {
    if (s.rawHeading === undefined) return -1;
    q++;
    while (q < headings.length && !(headings[q].level === 2 && headings[q].text === s.rawHeading)) q++;
    if (q >= headings.length) throw new Error(`docs/${docId}: section "${s.title}" matches no heading`);
    return q;
  });
  const owned = sections.map(() => []);
  for (const ca of chunkAnchors) {
    let k = -1;
    starts.forEach((start, i) => { if (start <= ca.heading) k = i; });
    if (k < 0) throw new Error(`docs/${docId}: chunk anchor "${ca.anchor}" falls in no section`);
    owned[k].push(ca);
  }
  const seen = new Set();
  return sections.map(({ rawHeading: _raw, ...s }, i) => {
    const mine = owned[i];
    const own = mine.find((ca) => ca.heading === starts[i]) ?? mine[0];
    let anchor = own?.anchor;
    if (!anchor) {
      if (starts[i] !== -1) throw new Error(`docs/${docId}: section "${s.title}" has no chunk to anchor it`);
      anchor = 'intro';
    }
    const subAnchors = mine.map((ca) => ca.anchor).filter((a) => a !== anchor);
    for (const a of [anchor, ...subAnchors]) {
      if (seen.has(a)) throw new Error(`docs/${docId}: anchor "${a}" is used twice`);
      seen.add(a);
    }
    return { ...s, anchor, ...(subAnchors.length ? { subAnchors } : {}) };
  });
}

// `--sections <file>`: print the sections (title + anchors) one markdown file
// produces, and nothing else. test/ask-help-section-ids.test.tsx checks the
// anchors against the chunker on documents built to hit its edge cases.
const sectionsArg = process.argv.indexOf('--sections');
if (sectionsArg >= 0) {
  const file = process.argv[sectionsArg + 1];
  const md = readFileSync(file, 'utf8');
  const out = withAnchors(md, toSections(md), 'x.md').map(({ title, anchor, subAnchors }) => ({ title, anchor, ...(subAnchors ? { subAnchors } : {}) }));
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

/** Emit a topic module (icon import + typed HelpTopic export). */
function emit(entry, sections, sourceSha) {
  const varName = `${camel(entry.id)}Topic`;
  // The source doc's digest travels with the generated file so freshness is a
  // string comparison, not a regeneration: `test/help-corpus.test.ts` hashes
  // `docs/` and checks these, catching a docs edit that skipped
  // `npm run generate:help`.
  const header = `// GENERATED FROM docs/${entry.doc} — DO NOT EDIT.\n// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)\n// SOURCE-SHA256: ${sourceSha}\n// SPDX-License-Identifier: Apache-2.0\n`;
  const topic = {
    id: entry.id,
    title: entry.title,
    description: entry.description,
    sections,
    sourceDoc: `docs/${entry.doc}`,
  };
  // JSON.stringify the data, then splice in the runtime `icon` value (a lucide import).
  const dataJson = JSON.stringify(topic, null, 2).replace(/^{/, `{\n  "icon": "__ICON__",`);
  const body = dataJson.replace('"__ICON__"', entry.icon);
  return `${header}import { ${entry.icon} } from 'lucide-react';\nimport type { HelpTopic } from '../types';\n\nexport const ${varName}: HelpTopic = ${body};\n`;
}

/** filename (under OUT) -> contents. Written, or compared under --check. */
const outputs = new Map();
for (const entry of MANIFEST) {
  const md = readFileSync(join(DOCS, entry.doc), 'utf8');
  const sections = withAnchors(md, toSections(md), entry.doc);
  // Hash the bytes on disk, so the digest the drift guard recomputes is over
  // exactly the same input regardless of how the doc is read.
  const sourceSha = createHash('sha256').update(readFileSync(join(DOCS, entry.doc))).digest('hex');
  outputs.set(`${entry.id}.ts`, emit(entry, sections, sourceSha));
  if (!CHECK) console.log(`  generated ${entry.id}.ts  (${sections.length} sections)  ← docs/${entry.doc}`);
}
// The doc -> topic index, emitted alongside the topics.
//
// The Ask agent cites its grounding as `{ id: 'authentication.md', url:
// 'docs/authentication' }`, and the in-app help holds the SAME doc as a topic.
// Without a key joining them, a citation can only link out to the public docs
// site — sending the reader out of the dashboard to read what is already in it.
//
// Emitted as its OWN tiny module rather than read off the topics: resolving a
// citation must not pull the ~1 MB corpus chunk into the Ask panel. Keys match
// `docs/${source.doc}`.
const docMap = MANIFEST
  .map((e) => `  'docs/${e.doc}': { id: '${e.id}', title: ${JSON.stringify(e.title)} },`)
  .join('\n');
outputs.set('doc-map.ts', `// GENERATED — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SPDX-License-Identifier: Apache-2.0

/** A help topic, keyed by the \`docs/\` file it was generated from. */
export interface HelpTopicRef {
  id: string;
  title: string;
}

/**
 * \`docs/<file>.md\` -> the in-app help topic generated from it.
 *
 * Lets an Ask citation (\`{ doc: 'authentication.md' }\`) resolve to the topic
 * carrying the same content, so the reader stays in the dashboard. A doc with
 * no topic (the indexes, the contributor docs) is simply absent — callers fall
 * back to the public docs site.
 */
export const HELP_TOPIC_BY_DOC: Record<string, HelpTopicRef> = {
${docMap}
};
`);

// WHAT'S NEW. The newest dated release-notes entries, newest first (the file
// keeps them in that order). Release notes are the record of what shipped; a
// hand-kept feed beside them was months behind.
const WHATS_NEW_MAX = 5;
const WHATS_NEW_DOC = 'release-notes.md';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The first sentence of `text`, cut at a word boundary past `max` characters. */
function firstSentence(text, max = 180) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const end = flat.search(/[.!?](\s|$)/);
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat;
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

function whatsNewEntries(md) {
  const body = md.replace(/<!--[\s\S]*?-->/g, '');
  // Each entry links to ITS section of the release-notes topic, by the anchor the
  // topic gives that section (withAnchors) — the section's element id. Not the
  // chunker's heading anchor: a `##` with no text before its first `###` has no
  // chunk of its own, and its section takes its first child's anchor instead.
  const raw = toSections(md);
  const anchored = withAnchors(md, raw, WHATS_NEW_DOC);
  const anchorByHeading = new Map(raw.map((s, i) => [s.rawHeading, anchored[i].anchor]));
  const entries = [];
  for (const m of body.matchAll(/^## ([A-Z][a-z]+) (\d{4}): (.+)$/gm)) {
    const month = MONTHS.indexOf(m[1]);
    if (month < 0) throw new Error(`release-notes.md: "${m[0]}" does not start with a month name`);
    // The entry's summary: its opening paragraph, else its first bullet.
    const rest = body.slice(m.index + m[0].length);
    const next = rest.search(/^## /m);
    const blocks = parseBlocks((next >= 0 ? rest.slice(0, next) : rest).split('\n').filter((l) => !/^#{3,}\s/.test(l)));
    const lead = blocks.find((b) => b.type === 'text') ?? blocks.find((b) => b.type === 'list');
    const hint = lead ? firstSentence(lead.type === 'text' ? lead.content : lead.items[0]) : undefined;
    const title = stripInline(m[3]);
    const anchor = anchorByHeading.get(m[0].slice(3));
    if (!anchor) throw new Error(`release-notes.md: no chunk anchor for "${m[0]}"`);
    entries.push({
      when: `${m[1]} ${m[2]}`,
      date: `${m[2]}-${String(month + 1).padStart(2, '0')}`,
      title: title.charAt(0).toUpperCase() + title.slice(1),
      href: `/dashboard/help#topic-release-notes/${anchor}`,
      ...(hint ? { hint } : {}),
    });
    if (entries.length === WHATS_NEW_MAX) break;
  }
  if (entries.length === 0) throw new Error('release-notes.md has no "## <Month> <YYYY>: <title>" entries');
  return entries;
}

{
  const raw = readFileSync(join(DOCS, WHATS_NEW_DOC));
  const sha = createHash('sha256').update(raw).digest('hex');
  const entries = whatsNewEntries(raw.toString('utf8'));
  outputs.set('whats-new.ts', `// GENERATED FROM docs/${WHATS_NEW_DOC} — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: ${sha}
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

export const WHATS_NEW: ReadonlyArray<WhatsNewEntry> = ${JSON.stringify(entries, null, 2)};
`);
  if (!CHECK) console.log(`  generated whats-new.ts  (${entries.length} entries)  ← docs/${WHATS_NEW_DOC}`);
}

if (CHECK) {
  const problems = [];
  for (const [file, content] of outputs) {
    const path = join(OUT, file);
    if (!existsSync(path)) problems.push(`missing: ${file}`);
    else if (readFileSync(path, 'utf8') !== content) problems.push(`stale: ${file}`);
  }
  for (const file of readdirSync(OUT)) {
    if (file.endsWith('.ts') && !outputs.has(file)) problems.push(`not produced by the manifest: ${file}`);
  }
  if (problems.length) {
    console.error(`Generated help is out of date (run \`npm run generate:help\`):\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`Generated help is up to date (${outputs.size} files).`);
} else {
  mkdirSync(OUT, { recursive: true });
  // A topic dropped from the manifest must not linger as a dead module.
  for (const file of readdirSync(OUT)) {
    if (file.endsWith('.ts') && !outputs.has(file)) unlinkSync(join(OUT, file));
  }
  for (const [file, content] of outputs) writeFileSync(join(OUT, file), content);
  console.log(`Generated ${MANIFEST.length} help topics, doc-map.ts and whats-new.ts from docs/ → src/lib/help/generated/`);
}
