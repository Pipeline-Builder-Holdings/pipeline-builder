// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, useId } from 'react';
import { useFetch } from '@/hooks/useFetch';
import { useFormState } from '@/hooks/useFormState';
import { Modal } from '@/components/ui/Modal';
import { ModalFooter } from '@/components/ui/ModalFooter';
import { Input } from '@/components/ui/Input';
import { Checkbox } from '@/components/ui/Checkbox';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { RetryError } from '@/components/ui/RetryError';
import { WarningAlert } from '@/components/ui/WarningAlert';
import { InlineLoading } from '@/components/ui/Loading';
import { ReadOnlyNotice } from '@/components/ui/ReadOnlyNotice';
import { formatError } from '@/lib/constants';
import api from '@/lib/api';
import type { Campaign } from '@/types';
import { formatCents, minorUnitsToInput, toMinorUnits } from '@/lib/format';
import { localDay, localDayEndIso, localDayStartIso } from '@/lib/local-day';

interface EditCampaignModalProps {
  campaign: Campaign;
  onClose: () => void;
  /** Called after an edit was saved. */
  onSaved: () => void;
  /**
   * A read-only (impersonation) session: the detail read works, but the PATCH
   * would 403, so the form is shown disabled with the reason.
   */
  readOnly?: boolean;
}

/** ISO instant → the LOCAL `YYYY-MM-DD` an `<input type="date">` holds (the
 *  UTC slice would read as the next day for an end-of-day instant west of UTC). */
const dateField = (iso?: string) => (iso ? localDay(new Date(iso)) : '');

/**
 * Inspect and edit one campaign.
 *
 * The top half is the server's detail read: how many codes the campaign holds
 * (and how many are still live), and spend AS THE LEDGER HAS IT next to the
 * cached `spentCents` the list shows. The two are shown side by side on purpose
 * — the ledger is the authority, and a drift between them is the signal that a
 * budget release failed somewhere, so it is called out rather than averaged
 * away.
 *
 * The bottom half edits name, budget, window and the one-per-account rule in
 * place, so changing a budget no longer means ending the campaign (which
 * deactivates every code) and minting a new one. Only changed fields are sent.
 * The server refuses a budget below what is already committed; that refusal is
 * shown in its own words. Ending stays on the list's End action, because it
 * also deactivates the codes.
 */
export function EditCampaignModal({ campaign, onClose, onSaved, readOnly = false }: EditCampaignModalProps) {
  const uid = useId();
  const detail = useFetch(async (signal) => {
    const res = await api.getCampaign(campaign.id, { signal });
    if (!res.success || !res.data) throw new Error(res.message || 'Could not load the campaign');
    return res.data;
  }, [campaign.id]);

  const [name, setName] = useState(campaign.name);
  // Amounts are in the campaign's own currency (BILLING_CURRENCY), typed in major units.
  const money = (cents: number) => formatCents(cents, campaign.currency);
  const [budget, setBudget] = useState(campaign.budgetCents != null ? minorUnitsToInput(campaign.budgetCents, campaign.currency) : '');
  const [exclusive, setExclusive] = useState(!!campaign.exclusive);
  const [startsAt, setStartsAt] = useState(dateField(campaign.startsAt));
  const [endsAt, setEndsAt] = useState(dateField(campaign.endsAt));
  const form = useFormState();
  const locked = form.loading || readOnly;

  const handleSave = async () => {
    if (readOnly) return;
    // `null` clears a field on the server: an emptied budget box makes the
    // campaign unlimited, an emptied date opens that side of the window.
    const body: { name?: string; budgetCents?: number | null; exclusive?: boolean; startsAt?: string | null; endsAt?: string | null } = {};
    if (name.trim() && name.trim() !== campaign.name) body.name = name.trim();

    const dollars = budget.trim() ? Number(budget.trim()) : undefined;
    if (dollars !== undefined && (!Number.isFinite(dollars) || dollars <= 0)) {
      form.setError('Budget must be a positive amount.');
      return;
    }
    const cents = dollars !== undefined ? toMinorUnits(dollars, campaign.currency) : undefined;
    if (cents === undefined && campaign.budgetCents != null) body.budgetCents = null;
    else if (cents !== undefined && cents !== campaign.budgetCents) body.budgetCents = cents;

    if (exclusive !== !!campaign.exclusive) body.exclusive = exclusive;
    if (startsAt && endsAt && new Date(startsAt).getTime() > new Date(endsAt).getTime()) {
      form.setError('The start date must be before the end date.');
      return;
    }
    if (!startsAt && campaign.startsAt) body.startsAt = null;
    else if (startsAt && startsAt !== dateField(campaign.startsAt)) body.startsAt = localDayStartIso(startsAt);
    if (!endsAt && campaign.endsAt) body.endsAt = null;
    // The END day is inclusive: the campaign runs through its last instant. The
    // server treats `endsAt < now` as over, so midnight would end it a day early.
    else if (endsAt && endsAt !== dateField(campaign.endsAt)) body.endsAt = localDayEndIso(endsAt);

    if (Object.keys(body).length === 0) { onClose(); return; }
    await form.run(async () => {
      const res = await api.updateCampaign(campaign.id, body);
      if (!res.success) throw new Error(res.message || 'Could not save the campaign');
    }, { onSuccess: () => onSaved() });
  };

  const d = detail.data;
  const drift = d ? d.ledgerSpend.cents - d.campaign.spentCents : 0;

  return (
    <Modal
      title={`Campaign · ${campaign.name}`}
      onClose={onClose}
      footer={
        <ModalFooter
          onCancel={onClose}
          onConfirm={handleSave}
          confirmLabel="Save changes"
          loading={form.loading}
          confirmDisabled={readOnly || !name.trim()}
        />
      }
    >
      <div className="space-y-4">
        <ReadOnlyNotice show={readOnly} />
        {form.error && <ErrorAlert message={form.error} />}

        <section aria-label="Campaign detail" className="rounded-md border border-default p-3 text-sm">
          <code className="text-xs text-fg-subtle font-mono">{campaign.id}</code>
          {detail.error ? (
            <RetryError message={formatError(detail.error, 'Could not load the campaign')} onRetry={detail.refetch} />
          ) : !d ? (
            <InlineLoading className="py-2 text-fg-muted" />
          ) : (
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1">
              <dt className="text-fg-muted">Codes</dt>
              <dd className="tabular-nums" data-testid="campaign-codes">{d.codes.active} live of {d.codes.total}</dd>
              <dt className="text-fg-muted">Spend (ledger)</dt>
              <dd className="tabular-nums" data-testid="campaign-ledger-spend">
                {money(d.ledgerSpend.cents)} · {d.ledgerSpend.grants} {d.ledgerSpend.grants === 1 ? 'grant' : 'grants'}
              </dd>
              <dt className="text-fg-muted">Spend (cached)</dt>
              <dd className="tabular-nums">{money(d.campaign.spentCents)}</dd>
            </dl>
          )}
          {d && drift !== 0 && (
            <WarningAlert
              className="mt-2"
              message={`The cached spend is ${money(Math.abs(drift))} ${drift > 0 ? 'below' : 'above'} the ledger. The ledger is the authority — a drift means a budget commit or release did not land.`}
            />
          )}
        </section>

        <div className="space-y-1">
          <label className="block text-xs font-medium text-fg-muted" htmlFor={`${uid}-name`}>Name</label>
          <Input id={`${uid}-name`} type="text" value={name}
            onChange={(e) => setName(e.target.value)} className="text-sm" disabled={locked} />
        </div>

        <div className="space-y-1">
          <label className="block text-xs font-medium text-fg-muted" htmlFor={`${uid}-budget`}>Budget ({campaign.currency.toUpperCase()})</label>
          <Input id={`${uid}-budget`} type="number" min="0" step="0.01" placeholder="Unlimited"
            value={budget} onChange={(e) => setBudget(e.target.value)} className="text-sm" disabled={locked} />
          <p className="text-xs text-fg-subtle">
            The total across every code in the campaign. It cannot go below what is already committed.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="block text-xs font-medium text-fg-muted" htmlFor={`${uid}-starts`}>Starts</label>
            <Input id={`${uid}-starts`} type="date" value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)} className="text-sm" disabled={locked} />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-fg-muted" htmlFor={`${uid}-ends`}>Ends</label>
            <Input id={`${uid}-ends`} type="date" value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)} className="text-sm" disabled={locked} />
          </div>
        </div>

        <div className="flex gap-2">
          <Checkbox
            id={`${uid}-exclusive`}
            checked={exclusive}
            onChange={(e) => setExclusive(e.target.checked)}
            disabled={locked}
            className="mt-0.5"
          />
          <label className="block text-xs font-medium text-fg-muted" htmlFor={`${uid}-exclusive`}>
            One redemption per account
          </label>
        </div>
      </div>
    </Modal>
  );
}
