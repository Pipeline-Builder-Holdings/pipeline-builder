// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import { isDuplicateKeyError } from '../src/utils/mongo-errors.js';

describe('isDuplicateKeyError', () => {
  it('recognises E11000 only', () => {
    expect(isDuplicateKeyError(Object.assign(new Error('dup'), { code: 11000 }))).toBe(true);
    expect(isDuplicateKeyError(Object.assign(new Error('other'), { code: 112 }))).toBe(false);
  });

  it.each([null, undefined, 'E11000', 11000])('is false for a thrown %s', (thrown) => {
    expect(isDuplicateKeyError(thrown)).toBe(false);
  });
});
