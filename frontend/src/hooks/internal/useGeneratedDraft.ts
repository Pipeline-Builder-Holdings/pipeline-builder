// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useState } from 'react';
import type { BuilderProps } from '@/types';
import { formatJSON } from '@/lib/constants';
import type { AIServedByInfo, AIUsageInfo } from '@/components/ui/AIServedBy';

/** What a generation (or a refinement) answers with in its `done` event. */
export interface GeneratedDraftResult {
  props: BuilderProps;
  description?: string;
  keywords?: string[];
  servedBy?: AIServedByInfo;
  usage?: AIUsageInfo;
  draftId?: string;
  validationWarnings?: string[];
}

/**
 * Everything {@link useGeneratedDraft} holds about one draft — taken before a
 * run replaces it, and put back when the run produced nothing (failed, was
 * cancelled, didn't finish) or a refinement is undone.
 */
export interface DraftSnapshot {
  props: BuilderProps;
  description: string;
  keywords: string;
  projectOverride: string;
  served: { servedBy?: AIServedByInfo; usage?: AIUsageInfo; draftId?: string } | null;
  validationWarnings: string[];
  /** The draft as the generator answered it — what {@link useGeneratedDraft} `edited` compares against. */
  baseline: { props: BuilderProps; project: string };
}

/**
 * The generated draft both AI create tabs hold (Git URL, From prompt): the
 * props, the streamed stage count, the description / keywords, the project
 * override the review edits, who served it, and the generator's warnings.
 *
 * `reset` clears it for a new run; `onPartial` counts streamed stages; `accept`
 * takes a `done` answer — a generation replaces everything, a refinement keeps
 * the description, keywords and project it doesn't answer with; `editJson` is
 * the wrapper JSON Edit JSON moves into the Upload tab. `snapshot` / `restore`
 * keep a draft across a run that replaces it; `edited` says whether the review
 * changed it since the generator answered (a regeneration would lose that).
 */
export function useGeneratedDraft(setPreviewJson: (json: string) => void) {
  const [generatedProps, setGeneratedProps] = useState<BuilderProps | null>(null);
  const [stageCount, setStageCount] = useState(0);
  const [description, setDescription] = useState('');
  const [keywords, setKeywords] = useState('');
  const [projectOverride, setProjectOverride] = useState('');
  const [served, setServed] = useState<{ servedBy?: AIServedByInfo; usage?: AIUsageInfo; draftId?: string } | null>(null);
  const [validationWarnings, setValidationWarnings] = useState<string[]>([]);
  // The draft as answered: a plugin swap or removal replaces `generatedProps`, a typed project the override.
  const [baseline, setBaseline] = useState<{ props: BuilderProps; project: string } | null>(null);

  const reset = useCallback(() => {
    setGeneratedProps(null);
    setStageCount(0);
    setDescription('');
    setKeywords('');
    setProjectOverride('');
    setServed(null);
    setValidationWarnings([]);
    setBaseline(null);
  }, []);

  const onPartial = useCallback((data: unknown) => {
    const stages = (data as { stages?: unknown } | null)?.stages;
    if (Array.isArray(stages)) setStageCount(stages.length);
  }, []);

  const accept = useCallback((data: GeneratedDraftResult, kind: 'generate' | 'refine') => {
    const whole = kind === 'generate';
    setGeneratedProps(data.props);
    setPreviewJson(formatJSON(data.props));
    if (whole || data.description) setDescription(data.description || '');
    if (whole || Array.isArray(data.keywords)) setKeywords(Array.isArray(data.keywords) ? data.keywords.join(', ') : '');
    if (whole || data.props.project) setProjectOverride(data.props.project || '');
    setBaseline((b) => ({ props: data.props, project: whole || data.props.project ? data.props.project || '' : b?.project ?? '' }));
    setValidationWarnings(Array.isArray(data.validationWarnings) ? data.validationWarnings : []);
    // The draft id rides with the served info: a refined draft is a new draft, reported under its own id.
    setServed({ servedBy: data.servedBy, usage: data.usage, ...(data.draftId ? { draftId: data.draftId } : {}) });
  }, [setPreviewJson]);

  const snapshot = useCallback((): DraftSnapshot | null => (generatedProps && baseline ? {
    props: generatedProps, description, keywords, projectOverride, served, validationWarnings, baseline,
  } : null), [generatedProps, baseline, description, keywords, projectOverride, served, validationWarnings]);

  const restore = useCallback((snap: DraftSnapshot) => {
    setGeneratedProps(snap.props);
    setPreviewJson(formatJSON(snap.props));
    setStageCount(0);
    setDescription(snap.description);
    setKeywords(snap.keywords);
    setProjectOverride(snap.projectOverride);
    setServed(snap.served);
    setValidationWarnings(snap.validationWarnings);
    setBaseline(snap.baseline);
  }, [setPreviewJson]);

  const edited = !!generatedProps && !!baseline
    && (generatedProps !== baseline.props || projectOverride.trim() !== baseline.project.trim());

  const editJson = useCallback((current: BuilderProps): string => formatJSON({
    ...(description ? { description } : {}),
    ...(keywords ? { keywords: keywords.split(',').map((k) => k.trim()).filter(Boolean) } : {}),
    props: current,
  }), [description, keywords]);

  return {
    generatedProps, setGeneratedProps,
    stageCount,
    generatedDescription: description,
    generatedKeywords: keywords,
    projectOverride, setProjectOverride,
    servedBy: served?.servedBy,
    usage: served?.usage,
    draftId: served?.draftId,
    validationWarnings,
    edited,
    reset, onPartial, accept, editJson, snapshot, restore,
  };
}
