// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A stored run, projected to ids and numbers: what `GET /runs/:id/digest` returns.
 *
 * WHY A PROJECTION AND NOT THE RUN. `GET /runs/:id` returns the whole run for the
 * review screen: each section's raw `current`/`previous` results (pipeline names,
 * failure evidence), note prose, the lead's notes, the AI draft, the failure reason
 * and delivery detail. A reader that only needs "what did this run say" (Ask's
 * `explain_report_run`) would have to strip all of that itself, and every field the
 * snapshot gains later would become a privacy question in two services. So the
 * projection happens here, once, by allowlist.
 *
 * IDS AND NUMBERS ONLY. A section is its registry id (the reader maps it to the
 * catalog's label), its state, its headline number with the composer's own fixed
 * label, its change versus the previous period, its sample size, and the CODES of
 * the notes the composer attached to it. Every string that crosses is from a closed
 * vocabulary; anything outside one is dropped rather than passed through.
 *
 * THE SAMPLE VERDICT IS THE RUN'S OWN. Low and insufficient samples are read from the
 * notes the composer wrote (`low_sample`, and `insufficient_sample` for the DORA
 * bands), not re-derived from a threshold, so a run says what it said when it was
 * made. The AI summary's facts read the same verdicts through the same helpers.
 *
 * A run with no snapshot (failed, or still composing) gives its status and no
 * sections; the failure reason is free text and never crosses.
 */

import {
  isValidFeatureFlag,
  REPORT_RUN_STATUSES,
  REPORT_SECTION_IDS,
  type FeatureFlag,
  type ReportRunStatus,
  type ReportSectionId,
} from '@pipeline-builder/api-core';
import type { ComposedSection, DataQualityNote, ReportRun, TrendDirection } from '@pipeline-builder/pipeline-data';

/** The note codes the composer writes (`DataQualityNote['code']`). */
const NOTE_CODES = [
  'missing_deploy_tag', 'missing_commit_data', 'low_sample', 'insufficient_sample', 'section_failed', 'section_locked', 'rule_unavailable',
] as const satisfies ReadonlyArray<DataQualityNote['code']>;
export type DigestNoteCode = (typeof NOTE_CODES)[number];

/**
 * The headline labels the composer writes (`headlineOf` in pipeline-data's compose.ts).
 * A label outside this set is dropped, not passed: a new composer label then shows as
 * a bare number until it is added here, which fails safe.
 */
const HEADLINE_LABELS = ['Success rate', 'Total', 'Deploys', 'Outdated'] as const;
const HEADLINE_UNITS = ['%'] as const;

const SECTION_STATES = ['ok', 'locked', 'failed'] as const satisfies ReadonlyArray<ComposedSection['state']>;
const DIRECTIONS = ['up', 'down', 'flat', 'unknown'] as const satisfies ReadonlyArray<TrendDirection>;

/** How much a section's numbers rest on, by the composer's own verdict. */
export type SampleVerdict = 'ok' | 'low' | 'insufficient';

const VERDICT_OF: Readonly<Partial<Record<DigestNoteCode, Exclude<SampleVerdict, 'ok'>>>> = {
  low_sample: 'low',
  insufficient_sample: 'insufficient',
};

const isOneOf = <T extends string>(set: readonly T[], v: unknown): v is T => typeof v === 'string' && (set as readonly string[]).includes(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Each section's sample verdict, from the run's notes: the first sample note a section
 * has decides it. Shared with the AI summary's hedges.
 */
export function sampleVerdicts(notes: ReadonlyArray<Partial<DataQualityNote>> | undefined): Map<string, Exclude<SampleVerdict, 'ok'>> {
  const out = new Map<string, Exclude<SampleVerdict, 'ok'>>();
  for (const note of notes ?? []) {
    const verdict = isOneOf(NOTE_CODES, note.code) ? VERDICT_OF[note.code] : undefined;
    if (verdict && typeof note.sectionId === 'string' && !out.has(note.sectionId)) out.set(note.sectionId, verdict);
  }
  return out;
}

/** A section's numbers as stored, each checked for shape; the label and unit are not vetted here. */
export interface SectionNumbers {
  headline: { label: string; value: number; unit?: string } | null;
  /** Includes `direction: 'unknown'`: "could not be compared", which a reader must not drop silently. */
  change: { absolute: number; percent: number | null; direction: TrendDirection } | null;
  sampleSize: number | null;
}

/** The per-section numbers both the digest and the AI summary's facts read. */
export function sectionNumbers(raw: Partial<ComposedSection>): SectionNumbers {
  const h = raw.headline;
  const c = raw.change;
  return {
    headline: h && finite(h.value)
      ? { label: typeof h.label === 'string' ? h.label : '', value: h.value, ...(typeof h.unit === 'string' && h.unit ? { unit: h.unit } : {}) }
      : null,
    change: c && finite(c.absolute) && isOneOf(DIRECTIONS, c.direction)
      ? { absolute: c.absolute, percent: finite(c.percent) ? c.percent : null, direction: c.direction }
      : null,
    sampleSize: finite(raw.sampleSize) ? raw.sampleSize : null,
  };
}

/** One section of a digest. */
export interface DigestSection {
  id: ReportSectionId;
  state: ComposedSection['state'];
  /** The feature the org lacked when the run was made, on a locked section. */
  requiresFeature?: FeatureFlag;
  headline?: { label?: (typeof HEADLINE_LABELS)[number]; value: number; unit?: (typeof HEADLINE_UNITS)[number] };
  change?: { absolute: number; percent: number | null; direction: TrendDirection };
  sampleSize?: number;
  sample: SampleVerdict;
  /** The codes of the notes the composer attached to this section, once each. */
  notes: DigestNoteCode[];
}

/** What `GET /runs/:id/digest` returns. */
export interface RunDigest {
  runId: string;
  definitionId: string;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
  version: number;
  status: ReportRunStatus;
  publishedAt: string | null;
  /** The newer version that replaced this run, or null. */
  supersededBy: string | null;
  sections: DigestSection[];
  /** The codes of the notes about the report as a whole (no section), once each. */
  notes: DigestNoteCode[];
}

/** Project a stored run to its digest. Pure; reads nothing else. */
export function snapshotDigest(run: ReportRun): RunDigest {
  // A failed or composing run has nothing to say yet, whatever a stale snapshot holds.
  const composed = run.status !== 'failed' && run.status !== 'drafting';
  const snapshot = (composed ? run.snapshot ?? null : null) as { sections?: unknown; notes?: unknown } | null;
  const rawSections = Array.isArray(snapshot?.sections) ? snapshot.sections as Array<Partial<ComposedSection>> : [];
  const rawNotes = Array.isArray(snapshot?.notes) ? snapshot.notes as Array<Partial<DataQualityNote>> : [];

  const verdicts = sampleVerdicts(rawNotes);
  const codesBySection = new Map<string, DigestNoteCode[]>();
  const reportNotes: DigestNoteCode[] = [];
  for (const note of rawNotes) {
    if (!isOneOf(NOTE_CODES, note.code)) continue;
    if (note.sectionId === undefined || note.sectionId === null) {
      if (!reportNotes.includes(note.code)) reportNotes.push(note.code);
      continue;
    }
    if (typeof note.sectionId !== 'string') continue;
    const list = codesBySection.get(note.sectionId) ?? [];
    if (!list.includes(note.code)) list.push(note.code);
    codesBySection.set(note.sectionId, list);
  }

  const sections: DigestSection[] = [];
  for (const raw of rawSections) {
    if (!raw || !isOneOf(REPORT_SECTION_IDS, raw.id) || !isOneOf(SECTION_STATES, raw.state)) continue;
    const { headline, change, sampleSize } = sectionNumbers(raw);
    sections.push({
      id: raw.id,
      state: raw.state,
      ...(typeof raw.requiresFeature === 'string' && isValidFeatureFlag(raw.requiresFeature) ? { requiresFeature: raw.requiresFeature } : {}),
      ...(headline ? {
        headline: {
          ...(isOneOf(HEADLINE_LABELS, headline.label) ? { label: headline.label } : {}),
          value: headline.value,
          ...(isOneOf(HEADLINE_UNITS, headline.unit) ? { unit: headline.unit } : {}),
        },
      } : {}),
      ...(change ? { change } : {}),
      ...(sampleSize !== null ? { sampleSize } : {}),
      sample: verdicts.get(raw.id) ?? 'ok',
      notes: codesBySection.get(raw.id) ?? [],
    });
  }

  return {
    runId: run.id,
    definitionId: run.definitionId,
    periodLabel: run.periodLabel,
    periodStart: run.periodStart.toISOString(),
    periodEnd: run.periodEnd.toISOString(),
    version: run.version,
    status: isOneOf(REPORT_RUN_STATUSES, run.status) ? run.status : 'failed',
    publishedAt: run.publishedAt?.toISOString() ?? null,
    supersededBy: run.supersededBy ?? null,
    sections,
    notes: reportNotes,
  };
}
