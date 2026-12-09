// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `maskSecrets` — the masker every build output line passes before it is
 * logged, streamed to the owner's SSE stream or kept in a failure tail.
 */

import { describe, it, expect } from '@jest/globals';

const { maskSecrets } = await import('../src/helpers/build-process.js');

const SECRET = 'x'.repeat(24);

describe('maskSecrets', () => {
  it('masks KEY=value and KEY: value', () => {
    expect(maskSecrets(`TOKEN=${SECRET}`)).toBe('TOKEN=***');
    expect(maskSecrets(`password: ${SECRET}`)).toBe('password: ***');
  });

  it('REGRESSION: masks a QUOTED key and value (JSON / YAML output)', () => {
    // A tool printing its config as JSON quotes the key, so the separator is
    // `": "` and the value starts with a quote: neither matched before.
    for (const line of [
      `{"password": "${SECRET}"}`,
      `{"auth":"${SECRET}"}`,
      `api_key: '${SECRET}'`,
      `"SECRET" = "${SECRET}"`,
    ]) {
      expect(maskSecrets(line)).not.toContain(SECRET);
    }
  });

  it('leaves ordinary build output alone', () => {
    expect(maskSecrets('#4 RUN npm ci')).toBe('#4 RUN npm ci');
  });
});
