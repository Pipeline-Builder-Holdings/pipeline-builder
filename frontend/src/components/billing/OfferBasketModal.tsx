// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Modal } from '@/components/ui/Modal';
import { ModalFooter } from '@/components/ui/ModalFooter';
import { useToast } from '@/components/ui/Toast';
import { formatPrice } from './helpers';
import { useMutation } from '@/hooks/useMutation';
import api from '@/lib/api';
import type { AccountOffer, Bundle, BillingInterval } from '@/types';

/**
 * The basket a compose offer proposed, bought in ONE step.
 *
 * `AddonGrid` sells one add-on at a time and `AddonPreviewModal` previews one,
 * so before this the answer to "three dimensions are under pressure" was three
 * separate purchases — which asks the account to assemble the offer itself and
 * leaves a half-bought basket as a reachable state.
 *
 * **It shows a COMBINED total and makes one call.** The total because the offer
 * was sized as a whole and three prices in three dialogs is not the same
 * information; the single call because the server applies the whole set under
 * one concurrency guard, so either all of it lands or none of it does.
 *
 * Items whose bundle is not in the account's catalogue are dropped rather than
 * priced as unknown: the catalogue is tier-filtered, so a bundle the account
 * cannot buy must not appear in a total it is about to confirm.
 *
 * **An offer's quantity is what it ADDS; the route SETS the held quantity.**
 * So each stackable item is sent as held + offered (clamped to the bundle's
 * cap), and the total prices only the increase. A one-per-account bundle the
 * account already holds is dropped: buying it again adds nothing.
 */
export function OfferBasketModal({
  offer,
  subscriptionId,
  bundles,
  heldAddons = [],
  interval,
  onClose,
  onApplied,
}: {
  offer: AccountOffer;
  subscriptionId: string;
  bundles: readonly Bundle[];
  /** What the subscription holds now — the base each offered quantity adds to. */
  heldAddons?: ReadonlyArray<{ bundleId: string; quantity: number }>;
  /** The SUBSCRIPTION's billing interval (what the basket is charged at). */
  interval: BillingInterval;
  onClose: () => void;
  onApplied: () => void;
}) {
  const toast = useToast();

  const heldOf = (bundleId: string) => heldAddons.find((a) => a.bundleId === bundleId)?.quantity ?? 0;
  type Item = { bundle: Bundle; held: number; added: number; target: number };
  const items = offer.targetBundles
    .map((t): Item | null => {
      const bundle = bundles.find((b) => b.id === t.bundleId);
      if (!bundle) return null;
      const held = heldOf(bundle.id);
      const wanted = bundle.stackable ? held + Math.max(1, Math.trunc(t.quantity)) : 1;
      const target = bundle.maxQuantity !== undefined ? Math.min(wanted, bundle.maxQuantity) : wanted;
      return target > held ? { bundle, held, added: target - held, target } : null;
    })
    .filter((x): x is Item => x !== null);

  const per = interval === 'annual' ? 'year' : 'month';
  const priceOf = (b: Bundle) => (interval === 'annual' ? b.prices.annual : b.prices.monthly);
  const [firstItem] = items;
  const totalCents = items.reduce((sum, i) => sum + priceOf(i.bundle) * i.added, 0);

  const applyM = useMutation({
    fn: () => api.addAddonBasket(subscriptionId, items.map((i) => ({ bundleId: i.bundle.id, quantity: i.target }))),
    scopeKey: subscriptionId,
    // One failure means NOTHING was applied — the server's atomicity is what
    // makes that message honest, so say it rather than leaving the account to
    // wonder which part went through.
    errorFallback: 'Nothing was changed — the basket was not applied',
    toast: { error: true },
    onSuccess: () => {
      // Toasted before `onApplied`, which typically closes (unmounts) this dialog.
      toast.success('Add-ons applied');
      onApplied();
    },
  });
  const busy = applyM.pending;
  const apply = applyM.run;

  return (
    <Modal
      title={items.length === 1 && firstItem ? `Add ${firstItem.bundle.name}` : `Add ${items.length > 1 ? `${items.length} add-ons` : 'add-ons'} together`}
      onClose={onClose}
      footer={
        <ModalFooter
          onCancel={onClose}
          onConfirm={() => void apply()}
          confirmLabel={items.length > 0 ? `Add ${items.length === 1 ? 'add-on' : `${items.length} add-ons`}` : 'Nothing to add'}
          loading={busy}
          confirmDisabled={items.length === 0}
        />
      }
    >
      <div className="space-y-4">
        {firstItem === undefined ? (
          <p className="text-sm text-fg-muted">
            None of the suggested add-ons are available to add: your current plan doesn&apos;t sell them, or you
            already hold as many as you can. Comparing plans is the better route from here.
          </p>
        ) : (
          <>
            <p className="text-sm text-fg-muted">
              These are applied together, in one change. If any part of it cannot be applied, none of it is.
            </p>
            <ul className="divide-y divide-default rounded-lg border border-default">
              {items.map((i) => (
                <li key={i.bundle.id} className="flex items-baseline justify-between gap-3 px-3 py-2">
                  <span className="text-sm text-fg">
                    {i.bundle.name}
                    {i.added > 1 && <span className="text-fg-muted"> × {i.added}</span>}
                    {i.held > 0 && <span className="text-fg-muted"> ({i.held} → {i.target})</span>}
                  </span>
                  <span className="text-sm tabular-nums text-fg-muted">
                    {formatPrice(priceOf(i.bundle) * i.added, i.bundle.currency)}/{per}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-sm text-fg" data-testid="offer-basket-total">
              Total <strong className="tabular-nums">{formatPrice(totalCents, firstItem.bundle.currency)}</strong> per {per}, added to
              your current bill.
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
