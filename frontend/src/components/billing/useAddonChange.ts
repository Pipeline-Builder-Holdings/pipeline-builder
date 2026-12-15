// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useRef, useState } from 'react';
import { useToast } from '@/components/ui/Toast';
import api, { ApiError } from '@/lib/api';
import { formatError } from '@/lib/constants';
import { useMutation } from '@/hooks/useMutation';
import type { AddonResult, Subscription } from '@/types';

export interface PendingAddon {
  bundleId: string;
  name: string;
  quantity: number;
}

/**
 * Two-step add-on change: preview the new price (dry run), then commit.
 *
 * A paid purchase blocked by 402 PAYMENT_METHOD_REQUIRED flips `paymentRequired`
 * so the confirm modal can swap in an "Add a payment method" CTA instead of a
 * dead-end error toast. `onChanged` runs after a successful commit.
 */
export function useAddonChange(subscription: Subscription | null, onChanged: () => Promise<void> | void) {
  const toast = useToast();
  const [pendingAddon, setPendingAddon] = useState<PendingAddon | null>(null);
  const [addonPreview, setAddonPreview] = useState<AddonResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [paymentRequired, setPaymentRequired] = useState(false);
  // Bumped by every new preview and every reset, so a price that answers after
  // the buyer moved on (closed the modal, staged another pack) is dropped
  // instead of landing under the newer change's title — where Confirm would buy
  // that change at the stale figure.
  const previewSeqRef = useRef(0);

  const reset = useCallback(() => {
    previewSeqRef.current += 1;
    setPendingAddon(null);
    setAddonPreview(null);
    // A preview still in flight is abandoned here, so its spinner (which also
    // locks the add-on controls) ends now rather than when it answers.
    setPreviewLoading(false);
    setPaymentRequired(false);
  }, []);

  /** Step 1: dry-run the change so the user sees the new price + effective limits
   *  before committing. Opens the confirm modal on success. */
  const requestAddonChange = async (bundleId: string, name: string, quantity: number) => {
    if (!subscription) return;
    const seq = ++previewSeqRef.current;
    const current = () => seq === previewSeqRef.current;
    setPendingAddon({ bundleId, name, quantity });
    setAddonPreview(null);
    setPaymentRequired(false);
    setPreviewLoading(true);
    try {
      const res = await api.previewAddon(subscription.id, bundleId, quantity);
      // No price is a failure: left null, the modal would sit on "Calculating…"
      // with Confirm disabled and nothing to say why.
      if (!res.success || !res.data) throw new Error(res.message || 'Failed to price this change');
      if (current()) setAddonPreview(res.data);
    } catch (err) {
      if (!current()) return;
      toast.error(formatError(err, 'Failed to price this change'));
      setPendingAddon(null);
    } finally {
      if (current()) setPreviewLoading(false);
    }
  };

  /** Step 2: commit the previewed change. The server re-checks the over-cap gate;
   *  its 409 message is surfaced verbatim. */
  // A `useMutation`: its lock is synchronous, so a double click on Confirm
  // buys the pack once (a state flag only disables the button a render later).
  const commit = useMutation({
    fn: async (sub: Subscription, change: PendingAddon) => {
      const { bundleId, quantity } = change;
      const res = quantity <= 0
        ? await api.removeAddon(sub.id, bundleId)
        : await api.addAddon(sub.id, bundleId, quantity);
      if (res.success) {
        toast.success('Add-ons updated');
        setPendingAddon(null);
        setAddonPreview(null);
        await onChanged();
      }
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.code === 'PAYMENT_METHOD_REQUIRED' || err.statusCode === 402)) {
        setPaymentRequired(true);
      } else {
        toast.error(formatError(err, 'Failed to update add-on'));
      }
    },
  });
  const committing = commit.pending;

  const confirmAddonChange = async () => {
    if (!subscription || !pendingAddon) return;
    await commit.run(subscription, pendingAddon);
  };

  const closeAddonChange = () => {
    if (!committing) reset();
  };

  return {
    pendingAddon,
    addonPreview,
    previewLoading,
    paymentRequired,
    committing,
    requestAddonChange,
    confirmAddonChange,
    closeAddonChange,
    cancelAddonChange: reset,
  };
}
