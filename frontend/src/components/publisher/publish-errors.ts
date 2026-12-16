// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { ApiError } from '@/lib/api/errors';
import { formatError } from '@/lib/constants';
import type { PublishGate } from '@/types/ecosystem';

/** The publisher-facing sentence per contract error code. */
const PUBLISH_ERROR_TEXT: Record<string, (err: ApiError) => string> = {
  PUBLISH_GATE_FAILED: () => 'Some publishing checks failed. Fix them and submit again.',
  // The server's sentence names the quota, the reset date and the upgrade
  // page; retiring a listing is the one remedy specific to this form.
  QUOTA_EXCEEDED: (err) => `${err.message} You can also retire a listing first.`,
  PUBLISHER_REQUIRED: () => 'Create your publisher profile first (Profile tab).',
  PUBLISHER_TERMS_REQUIRED: () => 'Accept the current publisher terms first (Profile tab).',
  PUBLISHER_ROOT_ORG_REQUIRED: () => 'Publishing happens from your root organization, not a team.',
  PUBLISHER_SUSPENDED: () => 'Your publisher is suspended; new requests are refused.',
  PLUGIN_PUBLISHING_DISABLED: () => 'Publishing to the ecosystem is turned off on this instance.',
  DUPLICATE_ENTRY: (err) => err.message || 'An open request of this kind already exists.',
};

/** A submit failure in words the publisher can act on (contract error codes). */
export function describePublishError(err: unknown): { message: string; gates?: PublishGate[] } {
  const text = err instanceof ApiError && err.code && Object.hasOwn(PUBLISH_ERROR_TEXT, err.code) ? PUBLISH_ERROR_TEXT[err.code] : undefined;
  if (err instanceof ApiError && text) {
    const gates = err.code === 'PUBLISH_GATE_FAILED' && Array.isArray(err.details?.gates) ? err.details.gates as PublishGate[] : undefined;
    return { message: text(err), ...(gates ? { gates } : {}) };
  }
  return { message: formatError(err, 'The request could not be submitted') };
}

/** Run a publish-request write, rethrowing a failure as {@link describePublishError}'s sentence (for a dialog's `onSubmit`). */
export async function explainPublishError<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new Error(describePublishError(err).message);
  }
}
