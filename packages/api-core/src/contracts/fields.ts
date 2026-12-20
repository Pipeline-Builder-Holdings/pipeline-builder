// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** Field schemas more than one internal contract uses (not part of the package's public surface). */

import { z } from 'zod';

/** Organization ids are 24-hex ObjectIds. */
export const ORG_ID = /^[a-f0-9]{24}$/i;
export const ORG_ID_MESSAGE = 'orgId must be an organization id';

/** An organization id off the wire, matched by `pattern` and lowercased. */
export const orgIdField = (pattern: RegExp = ORG_ID) =>
  z.string({ error: ORG_ID_MESSAGE }).regex(pattern, ORG_ID_MESSAGE).transform((s) => s.toLowerCase());

/** A list of strings, non-strings dropped; anything but an array reads as `[]`. */
export const stringList = z.unknown().optional().transform((v): string[] => (
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
));

/** A posture count, coerced and floored at 0. */
export const postureCount = z.unknown().optional().transform((v): number => {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  return Number.isFinite(n) && n >= 0 ? n : 0;
});
