// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Choosing the pipeline runner a pipeline is registered with (Register
 * deployment) or run with (Run pipeline when no runner is linked): the runners
 * from `GET /pipelines/:id/register-runners`, the pick, and the form part that
 * asks about the only runner, lists several, or says why there is none.
 */

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Callout } from '@/components/ui/Callout';
import { InlineLoading } from '@/components/ui/Loading';
import { RetryError } from '@/components/ui/RetryError';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import { ACCOUNT_CONNECTORS_HREF, RUNNERS_UNAVAILABLE_COPY } from '@/lib/pipeline-runners';
import type { RegisterRunnersDto } from '@/lib/api/domains/pipelines';
import { soleEntry } from '@/lib/arrays';

export type RegisterRunner = RegisterRunnersDto['runners'][number];

/** A runner's name as the dialogs show it (a parent org's shared runner names that org). */
function runnerName(r: Pick<RegisterRunner, 'label' | 'isOwn' | 'ownerOrgName'>): string {
  return !r.isOwn && r.ownerOrgName ? `${r.label} (shared by ${r.ownerOrgName})` : r.label;
}

/** The runners a pipeline can use, and which one is chosen. */
export interface RunnerChoiceState {
  facts: RegisterRunnersDto | null;
  /** The first read is in flight. */
  loading: boolean;
  /** The read failed and nothing is loaded. */
  error: string | null;
  refetch: () => void;
  /** Every eligible runner (empty while runners are unavailable). */
  runners: RegisterRunner[];
  /** The ones that answer (only these can be chosen). */
  usable: RegisterRunner[];
  /** The pick, else the runner it is linked to now, else the only usable one. */
  runner: RegisterRunner | null;
  /** Several usable runners and none chosen yet. */
  needsPick: boolean;
  /** Runners paused, none, or none that answer. */
  noneUsable: boolean;
  pick: (runnerId: string) => void;
}

/** Read the runners `pipelineId` can use and keep the pick (cleared when the pipeline changes). */
export function useRunnerChoice(pipelineId: string): RunnerChoiceState {
  const info = useFetch(
    async (signal) => (await api.getRegisterRunners(pipelineId, { signal })).data ?? null,
    [pipelineId],
    { enabled: !!pipelineId },
  );
  // Keyed by pipeline: a pick made for one pipeline never carries over to another.
  const [picked, setPicked] = useState<{ pipelineId: string; runnerId: string } | null>(null);

  const facts = info.data;
  const runners: RegisterRunner[] = facts?.available ? facts.runners : [];
  const usable = runners.filter((r) => r.health === 'healthy');
  const pickedId = picked?.pipelineId === pipelineId ? picked.runnerId : null;
  const runner = usable.find((r) => r.id === pickedId)
    ?? usable.find((r) => r.id === facts?.linkedRunnerId)
    ?? soleEntry(usable)
    ?? null;

  return {
    facts,
    loading: !!pipelineId && info.loading && !facts,
    error: info.error && !facts ? formatError(info.error, 'Could not load the account connectors') : null,
    refetch: info.refetch,
    runners,
    usable,
    runner,
    needsPick: usable.length > 1 && !runner,
    noneUsable: !!facts && usable.length === 0,
    pick: (runnerId) => setPicked({ pipelineId, runnerId }),
  };
}

/** The wording of {@link RunnerChoice} for registering, or for running with a runner. */
const CHOICE_COPY = {
  register: {
    verb: 'Register',
    choose: 'Choose the account connector to register this pipeline with.',
    readFailed: 'You can still register it without a connector; one links it when it finds the pipeline.',
    unavailable: 'No account connector can link it right now, so it registers without one; a connector links it once connectors are back.',
    none: 'Your organization has no account connector, so it registers without one.',
    onlyDown: (label: string) => `It registers without a connector; ${label} links it once it answers again.`,
    allDown: 'Every connector is unreachable: it registers without one, and a connector links it once it answers again.',
  },
  run: {
    verb: 'Run',
    choose: 'No account connector is linked to this pipeline. Choose the one to run it with; it is linked once it finds the pipeline.',
    readFailed: 'You can still run it: every account connector is asked to find it.',
    unavailable: 'Runs are paused until connectors are back.',
    none: 'Your organization has no account connector to run it with.',
    onlyDown: (label: string) => `Runs through ${label} are paused until it answers again.`,
    allDown: 'Every connector is unreachable: runs are paused until one answers again.',
  },
} as const;

/** The runner part of a form: ask about the only runner, list several, or say why there is none. */
export function RunnerChoice({ mode, uid, state, pipelineLabel, disabled }: {
  mode: keyof typeof CHOICE_COPY;
  /** Names the radio group (the form's `useId`). */
  uid: string;
  state: RunnerChoiceState;
  pipelineLabel: string;
  disabled: boolean;
}): ReactNode {
  const copy = CHOICE_COPY[mode];
  const { facts, loading, error, refetch, runners, usable, runner, pick } = state;
  if (loading) {
    return <InlineLoading className="text-fg-muted">Finding account connectors…</InlineLoading>;
  }
  if (error) {
    return (
      <div className="space-y-1">
        <RetryError message={error} onRetry={refetch} />
        <p className="text-xs text-fg-muted">{copy.readFailed}</p>
      </div>
    );
  }
  if (!facts) return null;
  if (!facts.available) {
    const c = RUNNERS_UNAVAILABLE_COPY[facts.unavailableReason ?? 'paused'];
    return (
      <Callout variant="warning" title={c.title}>
        <p>{copy.unavailable}</p>
      </Callout>
    );
  }
  if (runners.length === 0) {
    return (
      <p className="text-xs text-fg-muted">
        {copy.none}{' '}
        <Link href={ACCOUNT_CONNECTORS_HREF} className="action-link">Install an account connector</Link>
      </p>
    );
  }
  const only = soleEntry(runners);
  if (only) {
    if (only.health !== 'healthy') {
      return (
        <Callout variant="warning" title={`The account connector ${runnerName(only)} is unreachable.`}>
          <p>{copy.onlyDown(only.label)}</p>
        </Callout>
      );
    }
    return (
      <p className="text-fg">
        {copy.verb} <strong>{pipelineLabel}</strong> with the account connector <strong>{runnerName(only)}</strong>?
      </p>
    );
  }
  return (
    <fieldset className="space-y-2">
      <legend className="label">Account connector</legend>
      <p className="text-xs text-fg-muted">{copy.choose}</p>
      {runners.map((r) => {
        const down = r.health !== 'healthy';
        return (
          <label key={r.id} className={`flex items-center gap-2${down ? ' text-fg-subtle' : ''}`}>
            <input
              type="radio"
              name={`${uid}-runner`}
              value={r.id}
              checked={runner?.id === r.id}
              onChange={() => pick(r.id)}
              disabled={disabled || down}
            />
            {runnerName(r)}{down ? ' — unreachable' : ''}{r.id === facts.linkedRunnerId ? ' — linked now' : ''}
          </label>
        );
      })}
      {usable.length === 0 && (
        <p className="text-xs text-warning">{copy.allDown}</p>
      )}
    </fieldset>
  );
}
