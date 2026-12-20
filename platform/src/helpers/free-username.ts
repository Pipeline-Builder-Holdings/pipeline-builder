// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The username for an account nobody typed one for: a first social / SSO
 * sign-in, an invitation accepted through a provider, a SCIM-provisioned member.
 */

import { randomBytes } from 'crypto';
import type { ClientSession } from 'mongoose';
import { User } from '../models/index.js';

/** Longest name kept before a suffix is added. */
const MAX_BASE_LENGTH = 30;

/** Numbered suffixes tried before a random one. Common names (`info`, `user`)
 *  would otherwise cost one query per account that already took the name. */
const MAX_NUMBERED_PROBES = 20;

const normalize = (raw: string): string => raw.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, MAX_BASE_LENGTH);

/**
 * A free username from the first source with any usable character, else `user`.
 * A name written in another script normalizes to nothing, so an empty result
 * must fall through: `username` is required, and an empty one fails the save.
 *
 * @param sources candidates in order of preference (display name, email local part).
 * @param opts.reserved a name never handed out, as if somebody already had it.
 */
export async function freeUsername(
  sources: ReadonlyArray<string | undefined>,
  opts: { session?: ClientSession; reserved?: string } = {},
): Promise<string> {
  const base = sources.map((s) => normalize(s ?? '')).find(Boolean) ?? 'user';
  const taken = async (username: string): Promise<boolean> => {
    if (username === opts.reserved) return true;
    const probe = User.exists({ username });
    return !!(await (opts.session ? probe.session(opts.session) : probe));
  };
  let username = base;
  for (let suffix = 1; await taken(username); suffix += 1) {
    username = `${base}${suffix <= MAX_NUMBERED_PROBES ? suffix : randomBytes(4).toString('hex')}`;
  }
  return username;
}
