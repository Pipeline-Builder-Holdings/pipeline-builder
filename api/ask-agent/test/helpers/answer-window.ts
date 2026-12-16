// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A stand-in for ai-core `askAnswerWindow` built from two mocked windows (Ask's
 * and the Platform model's), so a route suite sets each window as before. The
 * real join — the earlier close, the first instant both are open — is ai-core's
 * ask-window suite; this keeps only its precedence: no Platform model, then
 * Ask closed, then the model closed.
 */
interface Window { state: string; message: string | null; resumesAt: string | null; closesAt: string | null }

export function joinedWindow(ask: Window, platform: Window): unknown {
  if (platform.state === 'disabled') return { state: 'platform-model-disabled' };
  if (ask.state === 'closed') return { state: 'closed', closed: 'ask', message: ask.message, resumesAt: ask.resumesAt };
  if (platform.state === 'closed') return { state: 'closed', closed: 'platform-model', message: platform.message, resumesAt: platform.resumesAt };
  const closes = [ask.closesAt, platform.closesAt].filter((c): c is string => c !== null).sort();
  return { state: 'open', closesAt: closes[0] ?? null };
}
