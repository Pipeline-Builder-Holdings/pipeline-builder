// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The address a service account is identified by in tokens and audit rows. It
 * has no mailbox: `.invalid` is reserved (RFC 2606), so the address can never
 * collide with, or be mistaken for, a person's.
 */
export function serviceAccountAddress(name: string): string {
  return `${name}@service-account.invalid`;
}
