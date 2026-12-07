// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import Link from 'next/link';
import { Callout } from '@/components/ui/Callout';
import { SECURITY_HREF } from '@/lib/security-links';

/**
 * Deploying runs behind a two-factor sign-in (the deploys route requires
 * assurance 2): said up front, with the way to set it up, wherever a deploy
 * would otherwise start — never a password step-up the server then refuses.
 * `meanwhile`: what still works without it (the create form's Create only).
 */
export function DeployNeedsMfa({ meanwhile }: { meanwhile?: string }) {
  return (
    <Callout variant="warning" title="Deploying needs MFA.">
      <p>
        Deploying runs behind a two-factor sign-in. Add a passkey or an authenticator app, then sign in again with it —{' '}
        <Link href={SECURITY_HREF} className="action-link">set it up</Link>.{meanwhile ? ` ${meanwhile}` : ''}
      </p>
    </Callout>
  );
}
