// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import { config } from '../config.js';

/** Max top-level keys for attributes to prevent DoS. Override via
 *  `COMPLIANCE_MAX_ATTRIBUTE_KEYS`. */
const MAX_ATTRIBUTE_KEYS = config.validate.maxAttributeKeys;
/** Max nesting depth for attribute values to prevent stack-overflow DoS.
 *  Default 10 — real pipeline payloads forwarded from bulk routes nest 5+
 *  levels deep (`attributes.props.stages[].steps[].plugin.field`). A 5-level
 *  cap silently 400'd every bulk pipeline create until we noticed. Override
 *  via `COMPLIANCE_MAX_ATTRIBUTE_DEPTH`. */
const MAX_ATTRIBUTE_DEPTH = config.validate.maxAttributeDepth;

/** Recursively check that a value does not exceed the max nesting depth. */
function checkDepth(value: unknown, depth: number): boolean {
  if (depth > MAX_ATTRIBUTE_DEPTH) return false;
  if (value !== null && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).every(v => checkDepth(v, depth + 1));
  }
  return true;
}

/** Entity attributes a caller submits for evaluation (`/validate`, the subscription preview dry run). */
export const attributesSchema = z.record(z.string(), z.unknown())
  .refine(
    (obj) => Object.keys(obj).length <= MAX_ATTRIBUTE_KEYS,
    { message: `attributes must have at most ${MAX_ATTRIBUTE_KEYS} keys` },
  )
  .refine(
    (obj) => checkDepth(obj, 0),
    { message: `attributes must not exceed ${MAX_ATTRIBUTE_DEPTH} levels of nesting` },
  );
