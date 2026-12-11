// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useId, useState } from 'react';
import { Select } from '@/components/ui/Select';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import {
  RELEASE_STATUS, compareReleaseVersions, followDefaultLabel, isReleaseSelectable, releaseWarnings,
  scanSummaryText, toolchainVersionsText,
} from '@/lib/toolchain';
import { toolchainReleaseList, type ToolchainReleaseRow } from '@/lib/toolchain-release-list';
import type { ToolchainEligibleView, ToolchainOrgDefaultView } from '@/types/toolchain';

interface Props {
  /** The pinned release, or `''` to follow the default (no `props.toolchain`). */
  value: string;
  onChange: (release: string) => void;
  disabled?: boolean;
}

/**
 * The pipeline editor's "Toolchain" selector
 * (docs/organization-benefits.md, "Pipeline toolchain default"): follow the default — the org's own,
 * or the platform's — or pin the whole managed release (build image +
 * `cdk-synth`) to one eligible version. Yanked and deprecated releases are
 * labelled and can't be NEWLY chosen; a pipeline already pinned to one keeps
 * it (and sees why it should move). A pin older than the effective default
 * shows "behind default".
 *
 * The same release list as the org card (`toolchainReleaseList`): the
 * releases that matter to the org first, the rest behind "Show N older
 * releases"; retired releases only while the org uses them; the pin's scan
 * only where it differs from the platform default's.
 */
export default function ToolchainReleaseSelector({ value, onChange, disabled }: Props) {
  const uid = useId();
  const [showOlder, setShowOlder] = useState(false);
  const read = useFetch(async (signal): Promise<{ view: ToolchainOrgDefaultView | null; eligible: ToolchainEligibleView | null }> => {
    const [viewRes, eligibleRes] = await Promise.all([
      api.getToolchainOrgDefault({ signal }),
      api.getToolchainEligible({ signal }),
    ]);
    return { view: viewRes.data ?? null, eligible: eligibleRes.data ?? null };
  }, []);
  const view = read.data?.view ?? null;
  const releases = read.data?.eligible?.releases ?? [];
  const retiredInUse = read.data?.eligible?.retiredInUse ?? [];
  const platformDefault = read.data?.eligible?.platformDefault ?? view?.platformDefault ?? null;

  const pinned = value.trim();
  const effectiveDefault = view?.effective.releaseVersion ?? null;
  const list = toolchainReleaseList({
    releases,
    retiredInUse,
    platformDefault,
    orgDefault: view?.orgDefault?.releaseVersion ?? null,
    effective: effectiveDefault,
    pinned: view?.pinnedReleases.map((p) => p.releaseVersion) ?? [],
    selected: pinned || null,
  });
  const pinnedRow = pinned ? list.shown.find((r) => r.release.releaseVersion === pinned) : undefined;
  const behind = !!pinned && !!effectiveDefault && compareReleaseVersions(pinned, effectiveDefault) < 0;
  const warnings = pinned && read.data ? releaseWarnings(pinned, platformDefault, releases, retiredInUse) : [];
  const selectId = `${uid}-release`;
  const option = ({ release: r }: ToolchainReleaseRow) => {
    const selectable = isReleaseSelectable(r) || r.releaseVersion === pinned;
    const tags = [RELEASE_STATUS[r.status].label, r.relation !== 'current' ? r.relation : null].filter(Boolean).join(', ');
    return (
      <option key={r.releaseVersion} value={r.releaseVersion} disabled={!selectable}>
        {r.releaseVersion} ({tags})
      </option>
    );
  };

  return (
    <div className="space-y-2" data-testid="toolchain-selector">
      <label className="label" htmlFor={selectId}>Toolchain release</label>
      <Select
        id={selectId}
        value={pinned}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      >
        <option value="">{followDefaultLabel(view)}</option>
        {/* Newest first: the older releases slot in among the shown ones once expanded. */}
        {(showOlder ? [...list.shown, ...list.older].sort((a, b) => compareReleaseVersions(b.release.releaseVersion, a.release.releaseVersion)) : list.shown).map(option)}
        {/* A pin the list no longer offers stays visible rather than silently reading as "follow". */}
        {pinned && !pinnedRow && read.data && <option value={pinned}>{pinned} (no longer offered)</option>}
        {pinned && !read.data && <option value={pinned}>{pinned}</option>}
      </Select>
      {list.older.length > 0 && (
        <button
          type="button"
          className="action-link"
          aria-expanded={showOlder}
          // The select it adds options to is always rendered.
          aria-controls={selectId}
          onClick={() => setShowOlder((v) => !v)}
        >
          {showOlder ? 'Hide older releases' : `Show ${list.older.length} older release${list.older.length === 1 ? '' : 's'}`}
        </button>
      )}
      <p className="text-xs text-fg-subtle">
        Pins the build image and the cdk-synth step together. Leave on the default to move with your organization&apos;s
        choice on each run.
      </p>
      {read.error && (
        <p className="text-xs text-danger">{formatError(read.error, 'Could not load the toolchain releases')}</p>
      )}
      {pinnedRow && (
        <p className="text-xs text-fg-muted" data-testid="toolchain-pin-details">
          {toolchainVersionsText(pinnedRow.release.toolchain)}
          {pinnedRow.showScan && <> · Scan: {scanSummaryText(pinnedRow.release.scan)}</>}
        </p>
      )}
      {pinnedRow?.worseScanThanDefault && (
        <p className="text-xs text-warning-strong" data-testid="toolchain-pin-worse">More vulnerabilities than the default</p>
      )}
      {behind && (
        <p className="text-xs text-warning-strong" data-testid="toolchain-behind">
          Behind default: unpinned pipelines run {effectiveDefault}.
        </p>
      )}
      {warnings.map((w) => <p key={w} className="text-xs text-warning-strong">{w}</p>)}
    </div>
  );
}
