// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { runWithTenantContext, withTenantTx } from '@pipeline-builder/pipeline-data';

type Tx = Parameters<Parameters<typeof withTenantTx>[0]>[0];

/** Run `fn` in a transaction that sees every org's rows: the caller must scope it by explicit ids. */
export function asSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return runWithTenantContext({ isSuperAdmin: true }, () => withTenantTx(fn));
}

/** The rows of a raw `tx.execute`, whichever driver shape it answers with (an array, or `{ rows }`). */
export function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : ((result as { rows?: unknown[] })?.rows ?? [])) as T[];
}
