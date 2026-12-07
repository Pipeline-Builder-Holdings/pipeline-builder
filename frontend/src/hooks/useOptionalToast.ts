// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useToast } from '@/components/ui/Toast';

/**
 * The toast API when a provider (or a test's mock) supplies one, else null —
 * for components and hooks also rendered without a `ToastProvider` above.
 */
export function useOptionalToast(): ReturnType<typeof useToast> | null {
  try {
    return useToast();
  } catch {
    return null;
  }
}
