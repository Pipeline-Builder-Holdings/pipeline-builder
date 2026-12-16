// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import Link from 'next/link';
import { storedTokenOffered, storedTokenUnavailable } from '@/components/pipeline/stored-token';
import type { Proposal } from './proposal';
import { createPipelineHref } from '@/lib/pipeline-create-link';

/** The refusals of a repository READ, where another way of reading it is worth naming. */
const REPOSITORY_READ_CODES: ReadonlySet<string> = new Set(['REPOSITORY_NOT_ACCESSIBLE', 'REPOSITORY_RATE_LIMITED']);

/** Create pipeline on its Git URL tab, which can read with the stored token. */
const CREATE_FROM_GIT_HREF = createPipelineHref('git');

/**
 * On a draft declined because its repository couldn't be read: how it could be
 * read instead. Ask itself reads only anonymously or with the panel's own
 * token; Create pipeline → Git URL can also read with the org's stored GitHub
 * token, so the note says whether that token is on offer (or why not), the
 * way RepoReadPrompt asks it there.
 */
export function RepositoryReadNote({ p }: { p: Proposal }) {
  if (!p.error || !p.code || !REPOSITORY_READ_CODES.has(p.code)) return null;
  const storedToken = p.details?.storedToken;
  const offered = storedTokenOffered(storedToken);
  const unavailable = storedTokenUnavailable(storedToken);
  const link = <Link href={CREATE_FROM_GIT_HREF} className="underline hover:text-brand">Create pipeline → Git URL</Link>;
  return (
    <p className="mt-1 text-2xs text-fg-muted" data-testid="ask-repository-read">
      {offered
        ? <>Your organization&apos;s stored GitHub token can read it: open {link} and choose &quot;Use the stored GitHub token&quot;.</>
        : <>{unavailable ? `${unavailable} ` : ''}{link} can also read it through a CodeConnections connection or a pasted token.</>}
    </p>
  );
}
