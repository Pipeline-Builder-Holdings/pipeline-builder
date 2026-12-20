// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether `err` is Mongoose's optimistic-concurrency refusal: a `save()` of a
 * document marked with `increment()` whose `__v` moved since it was read.
 */
export function isVersionConflict(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'VersionError';
}
