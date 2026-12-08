// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Request } from 'express';

/**
 * One cookie's value from the raw `Cookie` header, or undefined (absent, empty,
 * or a malformed percent-escape — which can't be a value we set).
 *
 * Parsed here rather than with cookie-parser: the platform reads only its own
 * two cookies (the browser's refresh token and the login binding), and Node's raw header
 * needs no dependency to split. The first occurrence wins.
 */
export function readCookie(req: Pick<Request, 'headers'>, name: string): string | undefined {
  const header = req.headers?.cookie;
  if (typeof header !== 'string') return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    if (!value) return undefined;
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}
