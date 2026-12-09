// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** MongoDB's duplicate-key error code (E11000): a unique index refused the write. */
export const MONGO_DUPLICATE_KEY = 11000;

/**
 * Whether `err` is Mongo's duplicate-key error — a unique index refused the
 * write (a concurrent writer usually got there first). Null-safe: a thrown
 * non-object is simply not one.
 */
export function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === MONGO_DUPLICATE_KEY;
}
