// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { useToast } from '@/components/ui/Toast';
import { useMutation } from '@/hooks/useMutation';
import { useResetOnChange } from '@/hooks/useResetOnChange';
import { formatError } from '@/lib/constants';

/** The envelope every settings write answers. */
interface SaveResponse {
  success: boolean;
  message?: string;
}

interface StepUpSaveOptions<T extends SaveResponse> {
  /** Whose setting this is. The settings page stays mounted across an org
   *  switch, so a change closes the confirmation (confirming it would save the
   *  previous org's draft to this one) and drops a write still in flight. */
  orgId: string | undefined;
  save: (stepUpToken: string) => Promise<T>;
  errorFallback: string;
  successMessage: string | ((res: T) => string);
  /** The write landed: re-read, or adopt the answer. */
  onSaved: (res: T) => void;
  /** A refusal another surface already explains: shown as no error here. */
  isExplainedElsewhere?: (err: unknown) => boolean;
}

export interface StepUpSave {
  /** Whether the confirmation (`StepUpModal`) is open. */
  confirming: boolean;
  /** Open the confirmation. */
  request: () => void;
  /** Close it without saving. */
  cancel: () => void;
  /** Run the write with the confirmed token (`StepUpModal.onConfirmed`). */
  confirm: (stepUpToken: string) => Promise<void>;
  pending: boolean;
  error: string | null;
  setError: (message: string | null) => void;
}

/**
 * "Save" on a step-up-gated settings card: one confirmation, one write, one
 * error line.
 *
 * A token that raced its expiry is refused again, and the GLOBAL dialog then
 * replays the write. That is not this card's error: the card finishes exactly
 * as a direct save does once the replay lands, and says the write did not
 * happen only if the person dismisses that dialog.
 */
export function useStepUpSave<T extends SaveResponse>({
  orgId, save, errorFallback, successMessage, onSaved, isExplainedElsewhere,
}: StepUpSaveOptions<T>): StepUpSave {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  useResetOnChange(orgId, () => setConfirming(false));

  const saved = (res: T) => {
    toast.success(typeof successMessage === 'function' ? successMessage(res) : res.message || successMessage);
    onSaved(res);
  };

  const write = useMutation({
    fn: async (stepUpToken: string) => {
      const res = await save(stepUpToken);
      if (!res.success) throw new Error(res.message || errorFallback);
      return res;
    },
    scopeKey: orgId,
    errorFallback,
    onSuccess: saved,
    onStepUpResumed: (replay) => saved(replay as T),
    onStepUpAbandoned: (reason) => write.setError(formatError(reason, errorFallback)),
    onError: (err) => { if (isExplainedElsewhere?.(err)) write.reset(); },
  });

  const confirm = async (stepUpToken: string) => {
    try {
      await write.run(stepUpToken);
    } finally {
      setConfirming(false);
    }
  };

  return {
    confirming,
    request: () => setConfirming(true),
    cancel: () => setConfirming(false),
    confirm,
    pending: write.pending,
    error: write.error,
    setError: write.setError,
  };
}
