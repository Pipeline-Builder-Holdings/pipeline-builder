// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { Card } from '@/components/ui/Card';

const WIDTH = { sm: 'max-w-sm', md: 'max-w-md', '4xl': 'max-w-4xl' } as const;

export interface AuthPageShellProps {
  /** The page's name; the document title is `<title> - Pipeline Builder`. */
  title: string;
  /** Extra `<Head>` children (description, social cards). */
  head?: ReactNode;
  /** The back link above the card. None when absent. */
  backHref?: string;
  /** The back link's text. Defaults to "Back". */
  backLabel?: string;
  /** The column width. Defaults to `sm`. */
  width?: keyof typeof WIDTH;
  /** Wrap the content in a Card (the default). A page that lays out its own
   *  cards (registration's form beside its panel) passes false. */
  card?: boolean;
  /** Classes for that Card. Defaults to `p-8`. */
  cardClassName?: string;
  /** The content announces its changes (a callback completing, a link being
   *  verified): the Card becomes a polite live status region. */
  status?: boolean;
  /** Centre the column vertically, for a page with no back link. */
  centered?: boolean;
  children: ReactNode;
}

/**
 * The shell every signed-out flow page shares: sign-up, password reset, email
 * verification, the OAuth and SSO callbacks, device approval, invitations and
 * the AWS Marketplace landing.
 *
 * Each page used to hand-roll the same back link + column + card, and none of
 * them rendered a `<main>` landmark — the dashboard and public layouts do, but
 * these pages sit outside both. Several also had no heading at all, their title
 * being a bold `<p>`. These are the pages people land on from an email link or
 * an identity provider's redirect, so a screen-reader user arrived with no main
 * region and nothing to jump to (WCAG 1.3.1, 2.4.1, 2.4.6). Every state of a
 * page names itself with {@link AuthPageShell.Heading}, which is the page's one
 * `<h1>`.
 */
export function AuthPageShell({
  title, head, backHref, backLabel = 'Back', width = 'sm', card = true, cardClassName = 'p-8', status = false,
  centered = false, children,
}: AuthPageShellProps) {
  const column = `${WIDTH[width]} mx-auto`;
  return (
    <>
      <Head>
        <title>{`${title} - Pipeline Builder`}</title>
        {head}
      </Head>
      <div className={centered ? 'min-h-screen flex flex-col justify-center px-4 py-10' : 'min-h-screen px-6 py-10'}>
        {backHref && (
          <div className={`${column} mb-6`}>
            <Link href={backHref} className="inline-flex items-center gap-1 text-sm text-fg-muted hover:text-fg transition-colors">
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" /> {backLabel}
            </Link>
          </div>
        )}
        <main id="main" className={`page-reveal w-full ${column}`}>
          {card
            ? (
              <Card className={cardClassName} {...(status ? { role: 'status', 'aria-live': 'polite' as const } : {})}>
                {children}
              </Card>
            )
            : children}
        </main>
      </div>
    </>
  );
}

/** The page's `<h1>`, styled like the bold line each state used to open with. */
function AuthPageHeading({ className = '', children, ...props }: ComponentPropsWithoutRef<'h1'>) {
  return <h1 className={['font-bold', className].filter(Boolean).join(' ')} {...props}>{children}</h1>;
}

AuthPageShell.Heading = AuthPageHeading;
