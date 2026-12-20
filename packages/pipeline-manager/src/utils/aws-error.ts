// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** An AWS SDK error's `name`, or ''. Its own module: the bundled Lambdas import it too. */
export const errName = (err: unknown): string => String((err as { name?: string })?.name ?? '');
