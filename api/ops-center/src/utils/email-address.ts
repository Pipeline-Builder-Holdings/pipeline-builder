// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { isSingleEmailAddress } from '@pipeline-builder/api-core';

/**
 * Whether `value` is ONE `local@domain`. No dotted TLD is needed: the shipped
 * default super-admin is `admin@internal`.
 *
 * The platform relay's own rule, not a copy: an email destination is delivered
 * through `/internal/notify-email`, whose contract refuses an address LIST. A
 * looser local rule saved destinations like `a@x.com,b` that then failed every
 * alert they were meant to deliver.
 */
export function isValidEmail(value: string): boolean {
  return isSingleEmailAddress(value);
}
