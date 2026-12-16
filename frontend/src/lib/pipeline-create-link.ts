// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { CreatePipelineTab } from '@/components/pipeline/CreatePipelineModal';

/**
 * `?create=<value>` on the pipelines page → the tab Create pipeline opens on.
 * `git` names the Git URL tab (whose id is `ai`); any other value (`?create=1`,
 * the Quick Actions shortcut) opens on the dialog's default.
 */
const CREATE_QUERY_TABS = {
  git: 'ai',
  ai: 'ai',
  prompt: 'prompt',
  upload: 'upload',
  form: 'form',
} as const satisfies Record<string, CreatePipelineTab>;

type CreatePipelineQuery = keyof typeof CREATE_QUERY_TABS;

/** The tab `?create=<value>` opens on, or undefined for the dialog's default. */
export function createTabOf(value: string): CreatePipelineTab | undefined {
  return Object.hasOwn(CREATE_QUERY_TABS, value) ? CREATE_QUERY_TABS[value as CreatePipelineQuery] : undefined;
}

/** The pipelines page with Create pipeline open on `tab`. */
export function createPipelineHref(tab: CreatePipelineQuery): string {
  return `/dashboard/pipelines?create=${tab}`;
}
