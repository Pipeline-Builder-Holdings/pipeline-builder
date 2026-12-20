// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether `repo` holds published plugin images (`public/…`). Nobody may delete
 * from or copy into one through the images API, superadmins included (the
 * registry service's `canWriteRepo`), so the page offers neither.
 */
export const isAppendOnlyRepo = (repo: string): boolean => repo.startsWith('public/');
