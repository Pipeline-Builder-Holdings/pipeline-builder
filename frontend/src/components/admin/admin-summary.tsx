// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type api from '@/lib/api';
import { Badge, type BadgeColor } from '@/components/ui/Badge';

/** What `GET /admin/summary` answers, read by the sysadmin home and Platform settings. */
export type AdminSummary = NonNullable<Awaited<ReturnType<typeof api.getAdminSummary>>['data']>;

type RlsMode = AdminSummary['rls']['contextMode'];

/** Badge colour per RLS context mode: only `strict` is the production posture. */
const RLS_MODE_COLOR = {
  strict: 'green',
  warn: 'yellow',
  silent: 'gray',
} as const satisfies Record<RlsMode, BadgeColor>;

export function RlsModeBadge({ mode }: { mode: RlsMode }) {
  return <Badge color={RLS_MODE_COLOR[mode]}>{mode}</Badge>;
}
