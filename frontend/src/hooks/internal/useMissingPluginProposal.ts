// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useState } from 'react';
import type { StreamEvent } from '@/lib/api/client/stream';
import { useMutation } from '@/hooks/useMutation';
import api from '@/lib/api';
import type { MissingPluginProposal, PluginCreationStatus } from './useRepoAnalysis';

/**
 * The plugins a generated draft needs that the org does not have, for a
 * generation stream that is not the Git URL tab's (which keeps its own, tied to
 * its draft snapshot): the stream's `checking-plugins` / `missing-plugins`
 * events, and the explicit "Create N placeholder plugins" confirmation.
 * Nothing is created until the user confirms; the server re-checks each name.
 */
export function useMissingPluginProposal(setError: (message: string | null) => void) {
  const [checkingPlugins, setCheckingPlugins] = useState(false);
  const [missingPlugins, setMissingPlugins] = useState<MissingPluginProposal | null>(null);
  const [pluginStatus, setPluginStatus] = useState<PluginCreationStatus | null>(null);

  /** Forward the generation stream's non-core events here (`onEvent`). */
  const onEvent = useCallback((event: StreamEvent) => {
    if (event.type === 'checking-plugins') setCheckingPlugins(true);
    if (event.type === 'missing-plugins') {
      setCheckingPlugins(false);
      if (event.data) setMissingPlugins(event.data as MissingPluginProposal);
    }
  }, []);

  /** A new generation starts the proposal over. */
  const reset = useCallback(() => {
    setCheckingPlugins(false);
    setMissingPlugins(null);
    setPluginStatus(null);
  }, []);

  const create = useMutation({
    fn: (names: string[]) => api.createMissingPlugins(names),
    invalidates: ['plugins'],
    errorFallback: 'Failed to create the plugins.',
    onSuccess: (res) => {
      if (res.data) setPluginStatus(res.data);
      setMissingPlugins(null);
    },
    onError: (_err, message) => setError(message),
  });
  const { run: runCreate } = create;
  const confirm = useCallback(async (names: string[]) => {
    if (names.length === 0) return;
    setError(null);
    await runCreate(names);
  }, [setError, runCreate]);

  return { checkingPlugins, missingPlugins, pluginStatus, creating: create.pending, onEvent, reset, confirm };
}
