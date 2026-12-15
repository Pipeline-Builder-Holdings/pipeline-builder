// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { loadHelpGroups, type HelpTopicGroup } from '.';
import { searchHelp, type HelpSearchResult } from './search';
import { useHelpSearchMiss } from './use-search-miss';

export interface HelpSearch {
  /** Categories with their topics, or null while the corpus chunk is arriving. */
  groups: HelpTopicGroup[] | null;
  /** Every topic, flattened. Empty until the corpus lands. */
  topics: HelpSearchResult['topic'][];
  /** Ranked matches for the current query; empty for an empty query. */
  results: HelpSearchResult[];
  /** Whether to show results instead of the category browse. */
  searching: boolean;
  /**
   * The corpus failed to load (a chunk import rejected — deploy skew, a flaky
   * network, a 502). Callers render a Retry instead of skeletons, which would
   * otherwise spin forever. Null while loading and once loaded.
   */
  error: Error | null;
  /** Load the corpus again after {@link error}. */
  retry: () => void;
}

/**
 * Load the help corpus and search it.
 *
 * Both surfaces that render help topics — the Help page and the Ask drawer's
 * fallback view — need the same five things, and had grown their own copies of
 * all of them: the load effect with its `alive` guard, the flatten, the
 * `searchHelp` memo, the "is the reader searching" flag, and the miss
 * reporting. Two copies of a load effect is how one of them quietly keeps a
 * `setState` after unmount, or forgets to gate miss reporting on the corpus
 * having arrived — which would count a slow chunk as a gap in the docs.
 *
 * The corpus is megabytes of generated source behind a dynamic import, so it is
 * fetched on mount rather than imported at module scope: the caller paints its
 * search box immediately and the topics arrive into skeletons.
 *
 * @param query - The current search text, owned by the caller (the Help page
 *   mirrors it into the URL; the drawer keeps it local).
 */
export function useHelpSearch(query: string): HelpSearch {
  const [groups, setGroups] = useState<HelpTopicGroup[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  // Bumped by `retry` to re-run the load effect. `loadHelpGroups` drops its
  // memo on a rejection, so the re-run really fetches again.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    loadHelpGroups().then(
      (g) => { if (alive) setGroups(g); },
      (err: unknown) => { if (alive) setError(err instanceof Error ? err : new Error(String(err))); },
    );
    return () => { alive = false; };
  }, [attempt]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  const topics = useMemo(() => (groups ?? []).flatMap((g) => g.topics), [groups]);
  // Searched on the DEFERRED query: the corpus is megabytes, and ranking it on
  // the urgent render made every keystroke wait for the search to finish.
  const deferredQuery = useDeferredValue(query);
  const results = useMemo(() => searchHelp(topics, deferredQuery), [topics, deferredQuery]);
  const ready = groups !== null;

  // Gated on `ready`: while the corpus is still arriving every query matches
  // nothing, and reporting that would blame the docs for a slow network.
  useHelpSearchMiss(deferredQuery, results.length, ready);

  return { groups, topics, results, searching: query.trim().length > 0, error, retry };
}
