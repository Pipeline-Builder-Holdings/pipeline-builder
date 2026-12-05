// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Display helpers for the plugin health score. The
 * score is computed server-side (api-core `computeHealthScore`); its component
 * names and display bands come from the browser-safe `plugin-catalog` subpath,
 * and these add the labels.
 */

import { HEALTH_COMPONENTS, healthBand, type HealthBand, type HealthComponent } from '@pipeline-builder/api-core/plugin-catalog';
import type { HealthBreakdown } from './types';

export { healthBand, type HealthBand };

const HEALTH_COMPONENT_LABELS: Record<HealthComponent, string> = {
  runtime: 'Runtime success (30 days)',
  vulns: 'Known vulnerabilities',
  freshness: 'Freshness',
  signed: 'Signed image',
  smokeTest: 'Smoke test declared',
  docs: 'README and license',
  rating: 'Rating',
};

/** Why a component may be left out (shown instead of a score). */
export const HEALTH_COMPONENT_MISSING: Record<string, string> = {
  runtime: 'Fewer than 20 runs in the last 30 days',
  vulns: 'Not scanned yet',
  freshness: 'No release date recorded',
  rating: 'Fewer than 3 ratings',
};

export const HEALTH_BAND_LABELS: Record<HealthBand, string> = {
  good: 'Good',
  fair: 'Fair',
  poor: 'Poor',
  unknown: 'Not enough data',
};

export interface HealthRow {
  id: string;
  label: string;
  weight: number;
  /** 0..1, or null when left out of the score. */
  score: number | null;
  /** This component's share of the final score (weights renormalized over the known ones), 0..1. */
  share: number | null;
}

/** The breakdown as ordered rows, with each known component's effective share. */
export function healthRows(breakdown: HealthBreakdown | null | undefined): HealthRow[] {
  if (!breakdown) return [];
  const ids = [...HEALTH_COMPONENTS.filter((id) => breakdown[id]), ...Object.keys(breakdown).filter((k) => !(HEALTH_COMPONENTS as readonly string[]).includes(k))];
  const known = ids.reduce((a, id) => a + (breakdown[id]?.score === null ? 0 : breakdown[id]?.weight ?? 0), 0);
  return ids.map((id) => {
    const c = breakdown[id]!;
    return {
      id,
      label: HEALTH_COMPONENT_LABELS[id as HealthComponent] ?? id,
      weight: c.weight,
      score: c.score,
      share: c.score === null || known === 0 ? null : c.weight / known,
    };
  });
}
