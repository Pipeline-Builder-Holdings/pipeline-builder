// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useMemo } from 'react';
import type { Permission } from '@pipeline-builder/api-core/permissions';
import { useAuth } from '@/hooks/useAuth';
import { useBillingEnabled } from '@/hooks/useBillingEnabled';
import { useFeatures } from '@/hooks/useFeatures';
import { hasPermission, isMutationPermission } from '@/lib/auth-helpers';
import { isSystemOrgActive } from '@/lib/ecosystem-access';
import type { NavVisibilityContext } from '@/lib/nav';
import type { User } from '@/types';

/**
 * The gating the sidebar and the ⌘K palette share, so both reach exactly the
 * same pages: the nav-visibility context, and whether a quick action is offered
 * (permitted AND not a write blocked by a read-only impersonation session).
 */
export function useNavContext(user: User | null, isAdmin: boolean, isSuperAdmin: boolean) {
  const billingEnabled = useBillingEnabled();
  const { isEnabled: isFeatureEnabled } = useFeatures();
  const { isReadOnly } = useAuth();
  return useMemo(() => {
    const navCtx: NavVisibilityContext = {
      isAdmin,
      isSuperAdmin,
      hasPermission: (p: Permission) => hasPermission(user, p),
      billingEnabled,
      isFeatureEnabled,
      isSystemOrg: isSystemOrgActive(user),
    };
    const quickActionAllowed = (perm?: Permission) =>
      !perm || (hasPermission(user, perm) && !(isReadOnly && isMutationPermission(perm)));
    return { navCtx, quickActionAllowed };
  }, [user, isAdmin, isSuperAdmin, billingEnabled, isFeatureEnabled, isReadOnly]);
}
