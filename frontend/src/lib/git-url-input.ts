// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A Git repository URL as a person types or pastes it. Both places that take
 * one (the dashboard's field and the create modal's Git URL tab) check it here,
 * so a malformed one is refused inline — not by the server after the click.
 */

import { gitUrlCredentialProblem, repositoryLocation } from '@pipeline-builder/api-core/pipeline-source';

/** A known Git host's address without its scheme (`github.com/owner/repo`), as copied from an address bar. */
const SCHEMELESS_KNOWN_HOST = /^(?:www\.)?((?:github\.com|gitlab\.com|bitbucket\.org)\/.+)$/i;

/** Shown for anything that isn't a repository URL. */
const GIT_URL_FORMAT_MESSAGE = 'Enter the repository’s full URL, for example https://github.com/owner/repo.';

/**
 * The URL to send: as typed when it already parses, `https://` added to a
 * known host's address typed without one, otherwise as typed (trimmed).
 */
export function normalizeGitUrlInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || repositoryLocation(trimmed)) return trimmed;
  const bare = SCHEMELESS_KNOWN_HOST.exec(trimmed);
  return bare ? `https://${bare[1]}` : trimmed;
}

/** Why `value` can't be generated from (credentials in it, or not a repository URL); null when it can, or is empty. */
export function gitUrlInputProblem(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return gitUrlCredentialProblem(trimmed) ?? (repositoryLocation(normalizeGitUrlInput(trimmed)) ? null : GIT_URL_FORMAT_MESSAGE);
}
