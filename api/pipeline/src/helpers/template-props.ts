// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A template's props without a toolchain release pin: pipeline templates never
 * carry `toolchain` — a template
 * is a starting point, and a pin is a per-pipeline decision with its own
 * eligibility check. Stripped on save, ignored on instantiate.
 */
export function withoutToolchainPin<T extends Record<string, unknown> | null | undefined>(props: T): T {
  if (!props || typeof props !== 'object' || !('toolchain' in props)) return props;
  const { toolchain: _toolchain, ...rest } = props as Record<string, unknown>;
  return rest as T;
}

/**
 * Whether an update changes the body a pipeline is made from: new `props` or
 * `inputs` that differ from the stored ones. Compared by value (key order
 * aside), so re-sending the same body — the sample seeder PUTs every template
 * on each run — is no change.
 */
export function templateBodyChanged(
  existing: { props?: unknown; inputs?: unknown },
  props: Record<string, unknown> | undefined,
  inputs: unknown[] | undefined,
): boolean {
  if (props !== undefined && canonical(props) !== canonical(existing.props ?? {})) return true;
  if (inputs !== undefined && canonical(inputs) !== canonical(existing.inputs ?? [])) return true;
  return false;
}

/** JSON with object keys sorted, so equal values compare equal as strings. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v
  ));
}
