// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The call platform makes to another service to re-wrap the secrets THAT
 * service stores, after a key change (runner-key-reencrypt.ts for pipeline,
 * plugin-secret-reencrypt.ts for plugin).
 *
 * Never throws and never swallows: every failure comes back as `ok: false` with
 * a reason, including rows the service could not re-wrap, because those stop
 * opening once the previous key is gone.
 */

import { createSafeClient, errorMessage, getServiceAuthHeader, SYSTEM_ORG_ID, type InternalCallResult } from '@pipeline-builder/api-core';

export interface RemoteReencryptCounts<F> {
  scanned: number;
  reencrypted: number;
  failures: F[];
}

/** `ok: false` = the job did not run or some rows stayed unreadable; `error` says which. */
export type RemoteReencryptResult<F> =
  | { ok: true; counts: RemoteReencryptCounts<F> }
  | { ok: false; error: string; counts?: RemoteReencryptCounts<F> };

interface RemoteReencryptJob<F> {
  /** The owning service, as messages name it. */
  service: string;
  /** What is re-wrapped, sentence-initial ("Runner signing key"). */
  subject: string;
  /** One unreadable row's noun ("key"). */
  unit: string;
  /** Read inside the guarded call, so a bad endpoint is a reported failure too. */
  endpoint: () => { host: string; port: number; timeout: number };
  call: (
    client: ReturnType<typeof createSafeClient>,
    options: { headers: { Authorization: string } },
  ) => Promise<InternalCallResult<RemoteReencryptCounts<F>>>;
  /** How one unreadable row is named in the error. */
  rowName: (failure: F) => string;
}

export async function runRemoteReencrypt<F>(job: RemoteReencryptJob<F>): Promise<RemoteReencryptResult<F>> {
  const { service, subject, unit, endpoint, call, rowName } = job;
  try {
    const result = await call(createSafeClient(endpoint()), {
      headers: { Authorization: getServiceAuthHeader({ serviceName: 'platform', orgId: SYSTEM_ORG_ID, role: 'owner' }) },
    });
    if (!result.ok) {
      const why = result.reason === 'unreachable' ? `${service} service unreachable`
        : result.reason === 'status' ? `${service} service responded HTTP ${result.status}`
          : `unreadable ${service} response (${result.error})`;
      return { ok: false, error: `${subject} re-encryption failed: ${why}` };
    }
    const counts = result.data;
    if (counts.failures.length > 0) {
      return {
        ok: false,
        counts,
        error: `${subject} re-encryption left ${counts.failures.length} ${unit}(s) unreadable: ${counts.failures.map(rowName).join(', ')}`,
      };
    }
    return { ok: true, counts };
  } catch (err) {
    return { ok: false, error: `${subject} re-encryption failed: ${errorMessage(err)}` };
  }
}
