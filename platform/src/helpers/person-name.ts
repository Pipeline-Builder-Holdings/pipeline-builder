// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** How a notice names someone: username, else email, else `fallback` (the
 *  account may be gone by the time the notice is written). */
export function personName(user: unknown, fallback: string): string {
  const { username, email } = (user ?? {}) as { username?: string; email?: string };
  return username ?? email ?? fallback;
}
