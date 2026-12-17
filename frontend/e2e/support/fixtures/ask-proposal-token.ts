// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The signed proposal token ask-agent puts on each `proposal` event, beside the
 * draft id. The browser never reads it; it only sends it back, with the
 * proposer header, on every commit of that draft — so any opaque string stands
 * in for it here. Built in code: a JWT-shaped literal is the kind of string a
 * secret scanner flags.
 */
export const E2E_PROPOSAL_TOKEN = ['e2e', 'ask', 'draft'].map((s) => s.repeat(6)).join('.');

/** The server's refusal of a draft whose token is past its lifetime. */
export const PROPOSAL_EXPIRED_RESPONSE = {
  status: 400,
  json: { success: false, statusCode: 400, code: 'PROPOSAL_EXPIRED', message: 'This draft expired; ask again.' },
};
