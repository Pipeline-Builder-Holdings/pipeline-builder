// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  RULE_FIELDS,
  SYSTEM_ACTOR_ID,
  createLogger,
  errorMessage,
  recordAudit,
  runWithAuditContext,
  isSystemOrgId,
  toComplianceAttributes,
  type ComplianceScanTarget,
  type PluginImageRow,
} from '@pipeline-builder/api-core';
import { incCounter, observe } from '@pipeline-builder/api-server';
import { schema, withTenantTx, runWithTenantContext, type RuleTarget } from '@pipeline-builder/pipeline-data';
import { eq, and, gt, lt, asc, count } from 'drizzle-orm';
import { logComplianceCheck } from './compliance-check-log.js';
import { notifyComplianceBlock, notifyComplianceWarnings } from './compliance-notifier.js';
import { ruleTargetsOf } from './compliance-vocabulary.js';
import { evaluateEntity } from './evaluate-entity.js';
import { resolveParentOrgId } from './org-hierarchy-client.js';
import { config } from '../config.js';
import type { ActiveExemption } from '../engine/rule-engine.js';
import { complianceExemptionService } from '../services/compliance-exemption-service.js';
import { complianceRuleService } from '../services/compliance-rule-service.js';

const logger = createLogger('scan-executor');

/** Progress update interval (every N entities). Override via
 *  `COMPLIANCE_SCAN_PROGRESS_BATCH_SIZE`. */
const PROGRESS_BATCH_SIZE = config.scan.progressBatchSize;

/** Per-batch concurrency for the entity-evaluation loop. Tunable for very large orgs. */
const SCAN_CONCURRENCY = config.scan.concurrency;

/** An entity to evaluate: its id + display name, and the compliance-safe
 *  attribute projection the rules run against. */
interface EntityRecord {
  id: string;
  name?: string;
  attributes: Record<string, unknown>;
}

/**
 * Project a full plugin/pipeline row into the evaluation record. `attributes`
 * goes through api-core's `toComplianceAttributes` — byte-for-byte what the
 * plugin/pipeline services emit on the live entity-event path — so a scan
 * evaluates the same field names (`name`, `pipelineName`, `env` keys, …) with the
 * same secret-value redaction; a bare `{id, name}` would leave every field-based
 * rule evaluating against nothing.
 */
function toEntityRecord(row: Record<string, unknown>, name: unknown): EntityRecord {
  return {
    id: row.id as string,
    name: typeof name === 'string' ? name : undefined,
    attributes: toComplianceAttributes(row) as Record<string, unknown>,
  };
}

/** A `running` scan whose `startedAt` is older than this is presumed orphaned
 *  (its executor crashed / the pod died mid-scan) and is failed by
 *  {@link recoverStaleScans}. Override via `COMPLIANCE_SCAN_STALE_TIMEOUT_MS`. */
const STALE_SCAN_TIMEOUT_MS = config.scan.staleTimeoutMs;

/**
 * Fail scans stuck in `running` past {@link STALE_SCAN_TIMEOUT_MS}.
 *
 * The executor only leaves `running` through its own terminal UPDATEs, so a
 * process crash mid-scan would strand the row in `running` forever — shown as
 * in-progress in the UI and (because manual and scheduled scans coalesce on an
 * existing pending/running scan for the org+target) silently suppressing every
 * later manual and scheduled scan for that org. Called at the start
 * of each scheduler sweep. The UPDATE is conditional on `status='running'`, so it
 * can't clobber a scan that finished or was cancelled concurrently; a live scan
 * that genuinely outruns the timeout sees its next progress write match zero
 * rows and aborts cleanly. Returns the number of scans recovered.
 */
export async function recoverStaleScans(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_SCAN_TIMEOUT_MS);
  const recovered = await runWithTenantContext({ isSuperAdmin: true }, () =>
    withTenantTx(async (tx) => tx.update(schema.complianceScan)
      .set({ status: 'failed', completedAt: now })
      .where(and(
        eq(schema.complianceScan.status, 'running'),
        lt(schema.complianceScan.startedAt, cutoff),
      ))
      .returning({ id: schema.complianceScan.id })));
  if (recovered.length > 0) {
    incCounter('compliance_scans_total', { outcome: 'failed' }, recovered.length);
    logger.warn('Recovered stale running scans (marked failed)', {
      count: recovered.length,
      scanIds: recovered.map((r: { id: string }) => r.id),
      timeoutMs: STALE_SCAN_TIMEOUT_MS,
    });
  }
  return recovered.length;
}

/**
 * Execute a compliance scan: count entities, then page through them evaluating rules
 * and writing audit entries page by page.
 * Handles status transitions (pending → running → completed/failed/cancelled).
 *
 * Runs as a privileged server-side scanner — establishes a sysadmin tenant
 * context for the whole run so the executor can read/write across orgs
 * (the scan record itself carries the orgId that bounds which org's data
 * gets evaluated; RLS isn't the right gate for that — application logic is).
 * Once RLS is FORCE'd, the inner CrudService calls would otherwise default
 * to an empty org_id and return zero rows.
 */
export async function executeScan(scanId: string): Promise<void> {
  // The scan id is the run id of every audit row this execution writes.
  return runWithAuditContext({ job: { jobId: 'compliance-scan', runId: scanId, trigger: 'queue' } }, () =>
    runWithTenantContext({ isSuperAdmin: true }, () => executeScanInternal(scanId)));
}

/**
 * The scan's OUTCOME on the durable trail. A scan can block entities that
 * passed before, on nobody's direct request (a schedule, a rule change), so
 * "when did this org's posture verdict change, and what did it find" must not
 * live only in a row the next scan overwrites. Counts only.
 */
function auditScanOutcome(scan: ScanRow, outcome: 'success' | 'failure', details: Record<string, unknown>): void {
  recordAudit({
    action: 'compliance.scan.complete',
    actorId: scan.userId || SYSTEM_ACTOR_ID,
    orgId: scan.orgId,
    targetType: 'scan',
    targetId: scan.id,
    outcome,
    details: { target: scan.target, triggeredBy: scan.triggeredBy, ...details },
  });
}

async function executeScanInternal(scanId: string): Promise<void> {
  const started = Date.now();
  const outcome = await runScan(scanId);
  // One observation per claimed scan, by its terminal outcome: the slowest job in the
  // service, so its tail (not a count) is what says a large org is starting to time out.
  if (outcome) observe('compliance_scan_duration_seconds', { target: outcome.target, outcome: outcome.outcome }, (Date.now() - started) / 1000);
}

/** How a claimed scan ended, for the duration histogram; null when nothing was claimed. */
type ScanEnd = { target: string; outcome: 'completed' | 'cancelled' | 'failed' | 'skipped_system_org' } | null;

async function runScan(scanId: string): Promise<ScanEnd> {
  // Atomic claim: transition pending → running in a single UPDATE … RETURNING.
  // If another scheduler tick (e.g. a peer replica) already grabbed this scan,
  // the RETURNING clause is empty and we bail without touching it — no
  // read-then-update window in which two workers could claim the same scan.
  const [scan] = await withTenantTx(async (tx) => tx
    .update(schema.complianceScan)
    .set({ status: 'running', startedAt: new Date() })
    .where(and(
      eq(schema.complianceScan.id, scanId),
      eq(schema.complianceScan.status, 'pending'),
    ))
    .returning());

  if (!scan) return null;
  const end = (outcome: NonNullable<ScanEnd>['outcome']): ScanEnd => ({ target: scan.target, outcome });

  // Domain metric — a scan was claimed and is now executing. Tagged by outcome
  // only; orgId is deliberately omitted to keep label cardinality bounded.
  incCounter('compliance_scans_total', { outcome: 'started' });

  const isDryRun = scan.triggeredBy === 'rule-dry-run';

  // System org is exempt from all compliance scans.
  if (isSystemOrgId(scan.orgId ?? undefined)) {
    logger.info('Skipping scan for system org (exempt)', { scanId });
    const completed = await updateRunningScan(scanId, {
      status: 'completed', completedAt: new Date(), passCount: 0, warnCount: 0, blockCount: 0, processedEntities: 0, totalEntities: 0,
    });
    if (!completed) {
      incCounter('compliance_scans_total', { outcome: 'cancelled' });
      return end('cancelled');
    }
    // Every `started` gets a terminal outcome and an audit row, so a claimed
    // scan never vanishes from the metric or the trail.
    incCounter('compliance_scans_total', { outcome: 'skipped_system_org' });
    auditScanOutcome(scan, 'success', {
      status: 'completed', skipped: 'system_org', totalEntities: 0, processedEntities: 0, passCount: 0, warnCount: 0, blockCount: 0, isDryRun,
    });
    return end('skipped_system_org');
  }

  try {
    // Resolve the org's parent once for the whole scan so rule lookup includes
    // the parent's `propagateToChildren` rules — matching the live validation
    // and entity-event paths. Scans are detached from any request, so this is
    // an internal platform lookup.
    // Fail-CLOSED: a resolve FAILURE throws here (caught below → scan marked
    // `failed`) rather than degrading to own-rules-only, which would skip a
    // team's inherited blocking rules and stamp a false-pass. A genuine root
    // org resolves to undefined (no parent) and proceeds normally.
    const parentOrgId = await resolveParentOrgId(scan.orgId);

    const targets = ruleTargetsOf(scan.target as ComplianceScanTarget);

    let passCount = 0;
    let warnCount = 0;
    let blockCount = 0;
    let processedEntities = 0;

    // The TOTAL up front, from a count rather than by loading every row first: progress
    // has a denominator from the start, and an org past the safety bound fails here —
    // honestly, before anything is evaluated or notified — instead of after its whole
    // estate was materialized in memory.
    const counts = new Map<RuleTarget, number>();
    for (const target of targets) {
      const n = await countEntities(target, scan.orgId);
      if (n > ENTITY_MAX_TOTAL) throw new Error(`entity count for ${target} exceeded safety bound ${ENTITY_MAX_TOTAL}`);
      counts.set(target, n);
    }
    const totalEntities = [...counts.values()].reduce((a, b) => a + b, 0);

    // Guarded like every progress write, so a scan cancelled meanwhile stops here.
    if (!(await updateRunningScan(scanId, { totalEntities }))) {
      logger.info('Scan no longer running, aborting executor', { scanId });
      incCounter('compliance_scans_total', { outcome: 'cancelled' });
      return end('cancelled');
    }

    const concurrency = Math.max(1, SCAN_CONCURRENCY);
    for (const target of targets) {
      const rules = await complianceRuleService.findActiveByOrgAndTarget(scan.orgId, target, parentOrgId);
      if (rules.length === 0) {
        // Nothing to evaluate: every entity passes, and none needs loading.
        const n = counts.get(target) ?? 0;
        processedEntities += n;
        passCount += n;
        continue;
      }

      // PAGE BY PAGE: each keyset page is evaluated (with its own exemptions) as it
      // arrives, so memory holds one page, never the org's whole estate. Progress is
      // written once at least PROGRESS_BATCH_SIZE entities have been processed since the
      // last write, and after the target's last page. The progress write is guarded on
      // status='running', so it doubles as the cancellation check: zero rows updated
      // means the scan was cancelled (or otherwise left running).
      let sinceLastProgress = 0;
      for await (const page of entityPages(target, scan.orgId)) {
        const exemptionMap = await fetchExemptions(scan.orgId, page.map((e) => e.id).filter(Boolean));
        for (let i = 0; i < page.length; i += concurrency) {
          const slice = page.slice(i, i + concurrency);
          const batch = await evaluateBatch(slice, rules, exemptionMap, { scanId, scan, target, isDryRun, parentOrgId });
          passCount += batch.pass;
          warnCount += batch.warn;
          blockCount += batch.block;
          processedEntities += slice.length;
          sinceLastProgress += slice.length;
          if (sinceLastProgress >= PROGRESS_BATCH_SIZE) {
            sinceLastProgress = 0;
            if (!(await updateRunningScan(scanId, { processedEntities, passCount, warnCount, blockCount }))) {
              logger.info('Scan no longer running, aborting executor', { scanId });
              incCounter('compliance_scans_total', { outcome: 'cancelled' });
              return end('cancelled');
            }
          }
        }
      }
      if (sinceLastProgress > 0 && !(await updateRunningScan(scanId, { processedEntities, passCount, warnCount, blockCount }))) {
        logger.info('Scan no longer running, aborting executor', { scanId });
        incCounter('compliance_scans_total', { outcome: 'cancelled' });
        return end('cancelled');
      }
    }

    // Mark completed — only if still running (don't clobber a concurrent cancel).
    const completed = await updateRunningScan(scanId, {
      status: 'completed',
      completedAt: new Date(),
      // What was actually processed when rows were added since the count; the count
      // otherwise. Never a total smaller than what was evaluated.
      totalEntities: Math.max(totalEntities, processedEntities),
      processedEntities,
      passCount,
      warnCount,
      blockCount,
    });

    if (!completed) {
      logger.info('Scan no longer running at completion (likely cancelled)', { scanId });
      incCounter('compliance_scans_total', { outcome: 'cancelled' });
      return end('cancelled');
    }

    // Domain metric — scan reached a terminal completed state. `passed` means
    // the scan found NO blocking violations; a completed scan with blocks is a
    // materially different outcome, so it gets its own `blocked` outcome.
    incCounter('compliance_scans_total', { outcome: blockCount > 0 ? 'blocked' : 'passed' });

    logger.info('Scan completed', {
      scanId,
      totalEntities,
      passCount,
      warnCount,
      blockCount,
      isDryRun,
    });
    auditScanOutcome(scan, 'success', { status: 'completed', totalEntities: Math.max(totalEntities, processedEntities), processedEntities, passCount, warnCount, blockCount, isDryRun });
    return end('completed');
  } catch (err) {
    // Domain metric — scan hit an unrecoverable error and will be marked failed.
    incCounter('compliance_scans_total', { outcome: 'failed' });
    logger.error('Scan failed', { scanId, error: errorMessage(err) });
    // Only flip to 'failed' if the scan is still running — preserve a
    // concurrent cancellation rather than overwriting it.
    if (await updateRunningScan(scanId, { status: 'failed', completedAt: new Date() })) {
      auditScanOutcome(scan, 'failure', { status: 'failed', isDryRun });
    }
    return end('failed');
  }
}

type ScanRow = typeof schema.complianceScan.$inferSelect;

/**
 * Apply `set` to the scan only while it is still `running`. Returns false when
 * no row matched — the scan was cancelled (or otherwise left `running`)
 * concurrently, and the caller must not treat its write as having landed.
 */
async function updateRunningScan(scanId: string, set: Partial<ScanRow>): Promise<boolean> {
  const rows = await withTenantTx(async (tx) => tx.update(schema.complianceScan)
    .set(set)
    .where(and(
      eq(schema.complianceScan.id, scanId),
      eq(schema.complianceScan.status, 'running'),
    ))
    .returning({ id: schema.complianceScan.id }));
  return rows.length > 0;
}

/** Per-batch outcome tallies. */
interface BatchCounts {
  pass: number;
  warn: number;
  block: number;
}

/**
 * Evaluate one batch of entities in parallel and tally the outcomes. Outside a
 * dry run each entity's check is logged and blocks/warnings notified before the
 * batch settles, so a large scan never queues an unbounded backlog of writes.
 *
 * An entity whose rules could not be evaluated is NOT a pass: it counts as
 * blocked so it surfaces, rather than a soft warning that reads as "mostly fine".
 */
async function evaluateBatch(
  slice: EntityRecord[],
  rules: Awaited<ReturnType<typeof complianceRuleService.findActiveByOrgAndTarget>>,
  exemptionMap: Map<string, ActiveExemption[]>,
  ctx: { scanId: string; scan: ScanRow; target: RuleTarget; isDryRun: boolean; parentOrgId?: string },
): Promise<BatchCounts> {
  const { scanId, scan, target, isDryRun, parentOrgId } = ctx;
  const settled = await Promise.allSettled(slice.map(async (entity) => {
    const exemptions = exemptionMap.get(entity.id) ?? [];
    // A pipeline's step facts are resolved per entity, and only when a rule reads them.
    const { result, unresolved } = await evaluateEntity({
      target, rules, attributes: entity.attributes, orgId: scan.orgId, parentOrgId, storedPlugin: true, exemptions,
    });
    // Rules over a fact compliance could not resolve were skipped: not a pass.
    // Thrown, so the entity counts as blocked below and no `pass` row is logged.
    if (unresolved.length > 0) throw new Error(`Compliance could not resolve ${unresolved.join(', ')} for ${entity.id}`);

    if (!isDryRun) {
      // Awaited inside the entity's task, so `config.scan.concurrency` bounds the
      // audit writes and notifications too. A failure is logged, never counted
      // against the entity.
      const name = entity.name ?? entity.id;
      const notify = result.blocked
        ? notifyComplianceBlock(scan.orgId, target, name, result.violations)
        : result.warnings.length > 0 ? notifyComplianceWarnings(scan.orgId, target, name, result.warnings) : undefined;
      const [audit, notified] = await Promise.allSettled([
        logComplianceCheck(scan.orgId, scan.userId ?? SYSTEM_ACTOR_ID, target, 'scan', entity.id, entity.name, result, scanId),
        notify,
      ]);
      if (audit.status === 'rejected') logger.warn('Audit write failed', { error: errorMessage(audit.reason) });
      if (notified.status === 'rejected') logger.warn('Notification failed', { error: errorMessage(notified.reason) });
    }
    return result;
  }));

  const counts: BatchCounts = { pass: 0, warn: 0, block: 0 };
  for (const s of settled) {
    if (s.status === 'fulfilled') {
      if (s.value.blocked) counts.block++;
      else if (s.value.warnings.length > 0) counts.warn++;
      else counts.pass++;
    } else {
      counts.block++;
      logger.error('Rule evaluation failed for entity — counting as blocked', { error: errorMessage(s.reason) });
    }
  }
  return counts;
}

/** Page size for entity pagination. Entities are fetched in keyset-paginated
 *  pages of this size, each evaluated before the next is read, and ALL pages are
 *  evaluated — there is no truncation.
 *  Override via `COMPLIANCE_SCAN_ENTITY_PAGE_SIZE`. */
const ENTITY_PAGE_SIZE = config.scan.entityPageSize;

/** Absolute safety bound on entities per target per scan. Checked against the
 *  up-front count (and again while paging, for rows added since), and exceeding it
 *  FAILS the scan (honest terminal state) rather than silently truncating to a green
 *  "all pass". Override via `COMPLIANCE_SCAN_ENTITY_MAX_TOTAL`. */
const ENTITY_MAX_TOTAL = config.scan.entityMaxTotal;

/**
 * The columns a scan reads: the id, the display name, every stored root a rule of the
 * target can read (rules are refused any other field), and — for a plugin — the stored
 * columns its derived image facts come from. Not `select()`: a pipeline's or plugin's
 * full row carries large config/JSON nothing here reads, multiplied by every page.
 */
const PLUGIN_IMAGE_COLUMNS = [
  'buildType', 'pluginType', 'imageDigest', 'scannedAt', 'vulnCritical', 'vulnHigh', 'vulnMedium', 'vulnLow',
  'vulnCriticalFixable', 'vulnHighFixable', 'runAsRoot', 'keywords', 'labels',
] as const satisfies readonly (keyof PluginImageRow)[];

/** Exported for tests: the column NAMES a scan of `target` selects. */
export function scanColumnNames(target: RuleTarget): string[] {
  const roots = RULE_FIELDS[target].filter((f) => !f.derived).map((f) => f.path.split('.')[0]!);
  const extra = target === 'plugin' ? ['name', ...PLUGIN_IMAGE_COLUMNS] : ['pipelineName'];
  return [...new Set(['id', ...extra, ...roots])];
}

function scanColumns(target: RuleTarget): Record<string, never> {
  const table = (target === 'plugin' ? schema.plugin : schema.pipeline) as unknown as Record<string, unknown>;
  return Object.fromEntries(scanColumnNames(target).filter((k) => table[k] !== undefined).map((k) => [k, table[k]])) as Record<string, never>;
}

/** The org's active entities of `target`. The scan's denominator and safety check. */
async function countEntities(target: RuleTarget, orgId: string): Promise<number> {
  const table = target === 'plugin' ? schema.plugin : schema.pipeline;
  const [row] = await withTenantTx(async (tx) => tx
    .select({ n: count() })
    .from(table)
    .where(and(eq(table.isActive, true), eq(table.orgId, orgId))));
  return Number((row as { n?: unknown } | undefined)?.n ?? 0);
}

/**
 * Every active entity of a target, one keyset (id-ordered) page at a time, until a
 * short page signals the end — a truncated fetch would report a green "all pass" that
 * never evaluated the rest. A generator, so the caller evaluates each page before the
 * next is loaded. `ENTITY_MAX_TOTAL` still bounds what is read (rows added after the
 * count included): past it the scan fails rather than completing over fewer entities
 * than the org has.
 */
async function* entityPages(target: RuleTarget, orgId: string): AsyncGenerator<EntityRecord[]> {
  const pageSize = Math.max(1, ENTITY_PAGE_SIZE);
  const table = target === 'plugin' ? schema.plugin : schema.pipeline;
  const columns = scanColumns(target);
  let read = 0;
  // Keyset cursor: the id of the last row of the previous page (id-ordered asc).
  // Keyset (id > cursor) rather than OFFSET so page N doesn't get slower as the
  // table grows.
  let cursor: string | undefined;
  try {
    // Only scan the org's own entities — system org entities are exempt from compliance
    for (;;) {
      const page = await withTenantTx(async (tx) => tx
        .select(columns)
        .from(table)
        .where(and(
          eq(table.isActive, true),
          eq(table.orgId, orgId),
          ...(cursor === undefined ? [] : [gt(table.id, cursor)]),
        ))
        .orderBy(asc(table.id))
        .limit(pageSize)) as Array<Record<string, unknown>>;
      const rows = page.map((r) => toEntityRecord(r, target === 'plugin' ? r.name : r.pipelineName));
      read += rows.length;

      // Checked BEFORE the page is handed out, so a short final page cannot carry the
      // total past the bound unnoticed.
      if (read > ENTITY_MAX_TOTAL) {
        throw new Error(`entity count for ${target} exceeded safety bound ${ENTITY_MAX_TOTAL}`);
      }
      if (rows.length > 0) yield rows;

      // A short page (fewer rows than requested) is the last page.
      if (rows.length < pageSize) return;

      // Advance the cursor to the last id we saw. If for some reason the id is
      // missing we can't paginate safely — fail rather than loop forever or
      // silently drop the tail.
      const lastId = rows[rows.length - 1]?.id;
      if (!lastId) {
        throw new Error(`cannot paginate ${target} entities: last row has no id`);
      }
      cursor = lastId;
    }
  } catch (err) {
    // Do NOT swallow — a failed entity load would look like "0 entities, all clear"
    // and the scan would complete green (false-positive pass). Rethrow so the caller
    // marks the scan `failed` (honest gating).
    logger.error(`Failed to fetch ${target} entities`, { orgId, error: errorMessage(err) });
    throw err;
  }
}

/**
 * Batch-fetch approved, non-expired exemptions for a set of entities.
 * Returns a Map of entityId → ActiveExemption[].
 */
async function fetchExemptions(
  orgId: string,
  entityIds: string[],
): Promise<Map<string, ActiveExemption[]>> {
  if (entityIds.length === 0) return new Map();
  try {
    // Single source of truth for the active-exemption predicate.
    return await complianceExemptionService.getActiveExemptionsForEntities(orgId, entityIds);
  } catch (err) {
    // Do NOT swallow to an empty Map. An empty Map means "no entity has an
    // approved exemption", so a transient DB error here would make every entity
    // with a VALID approved exemption evaluate as a violation/block and fire
    // notifyComplianceBlock — fabricated blocks from an infra failure. Rethrow
    // so the caller marks the scan `failed` (matches fetchEntities' fail-closed
    // choice) rather than emitting a dishonest report.
    logger.error('Failed to fetch exemptions for scan', { orgId, error: errorMessage(err) });
    throw err;
  }
}
