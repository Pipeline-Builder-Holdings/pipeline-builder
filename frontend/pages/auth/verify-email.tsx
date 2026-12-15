// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { LinkButton } from '@/components/ui/LinkButton';
import { CheckCircle, XCircle } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/Loading';
import { AuthPageShell } from '@/components/auth/AuthPageShell';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';

/**
 * Email-verification landing page.
 *
 * The verification email links here (`/auth/verify-email?token=…`, set in
 * platform `sendVerificationEmail`). Reads the token from the query, calls
 * `POST /auth/verify-email` (public), and reports success/failure. No auth
 * required — the token itself proves ownership.
 */
export default function VerifyEmailPage() {
  const router = useRouter();
  const [status, setStatus] = useState<'pending' | 'success' | 'error'>('pending');
  const [message, setMessage] = useState<string>('');
  // Guard against the effect running twice (React 18 strict-mode / query
  // hydration) verifying the same single-use token twice.
  const started = useRef(false);

  useEffect(() => {
    if (!router.isReady || started.current) return;
    const token = typeof router.query.token === 'string' ? router.query.token : '';
    if (!token) {
      setStatus('error');
      setMessage('No verification token was provided in the link.');
      return;
    }
    started.current = true;
    api.verifyEmail(token)
      .then((res) => {
        if (res.success) {
          setStatus('success');
          setMessage(res.message || 'Your email has been verified.');
        } else {
          setStatus('error');
          setMessage(res.message || 'This verification link is invalid or has expired.');
        }
      })
      .catch((err) => {
        setStatus('error');
        setMessage(formatError(err, 'This verification link is invalid or has expired.'));
      });
  }, [router.isReady, router.query.token]);

  return (
    <AuthPageShell title="Verify email" backHref="/" cardClassName="p-8 text-center" status>
      {status === 'pending' && (
        <>
          <LoadingSpinner size="md" className="mx-auto mb-3" />
          <AuthPageShell.Heading>Verifying your email…</AuthPageShell.Heading>
        </>
      )}
      {status === 'success' && (
        <>
          <CheckCircle className="w-10 h-10 text-success mx-auto mb-3" />
          <AuthPageShell.Heading>Email verified</AuthPageShell.Heading>
          <p className="text-sm text-fg-muted mt-1">{message}</p>
          <LinkButton href="/dashboard" fullWidth className="text-sm mt-4">
            Go to dashboard
          </LinkButton>
        </>
      )}
      {status === 'error' && (
        <>
          <XCircle className="w-10 h-10 text-danger mx-auto mb-3" />
          <AuthPageShell.Heading>Verification failed</AuthPageShell.Heading>
          <p className="text-sm text-fg-muted mt-1">{message}</p>
          <LinkButton href="/dashboard/settings?tab=profile" variant="secondary" fullWidth className="text-sm mt-4">
            Resend from settings
          </LinkButton>
        </>
      )}
    </AuthPageShell>
  );
}
