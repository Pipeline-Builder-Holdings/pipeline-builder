// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A stand-in for the signed proposal token ask-agent puts on each `proposal`
 * event. The browser never inspects it — it only carries it back on the commit
 * — so any opaque string will do. Built in code: a JWT-shaped literal is the
 * kind of string a secret scanner flags.
 */
export const TEST_PROPOSAL_TOKEN = ['e', 'p', 's'].map((c) => c.repeat(16)).join('.');

/** The provenance option every Ask commit passes to the api client. */
export const TEST_PROVENANCE = { proposalToken: TEST_PROPOSAL_TOKEN } as const;
