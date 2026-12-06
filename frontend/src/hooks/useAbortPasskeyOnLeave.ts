// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef } from 'react';
import Router from 'next/router';
import { cancelPasskeyCeremony } from '@/lib/passkeys';

/**
 * Abort the passkey ceremony a component started when the component goes away
 * — unmounted, or the page navigating elsewhere (not a shallow query update) —
 * while it is still `pending`.
 *
 * Only one WebAuthn request may be outstanding per page, and the browser's
 * sheet is not tied to any React tree: a request that outlives the dialog or
 * panel that asked for it leaves nobody waiting on it, and blocks the next
 * ceremony the app tries to start. With nothing pending this touches nothing.
 *
 * Uses the `next/router` singleton's events (not `useRouter`), so it also
 * works in a tree rendered outside a mounted router.
 *
 * Returns a ref that turns true once it has aborted, so the caller can keep
 * the abort it caused from surfacing as an error on a page that has moved on.
 */
export function useAbortPasskeyOnLeave(pending: boolean): { readonly current: boolean } {
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const abortedRef = useRef(false);

  useEffect(() => {
    if (pending) abortedRef.current = false;
  }, [pending]);

  useEffect(() => {
    const abort = () => {
      if (!pendingRef.current) return;
      abortedRef.current = true;
      void cancelPasskeyCeremony();
    };
    // A shallow change is the same page updating its query: nothing is leaving.
    const onRouteChangeStart = (_url: string, opts?: { shallow?: boolean }) => {
      if (!opts?.shallow) abort();
    };
    Router.events.on('routeChangeStart', onRouteChangeStart);
    return () => {
      Router.events.off('routeChangeStart', onRouteChangeStart);
      abort();
    };
  }, []);

  return abortedRef;
}
