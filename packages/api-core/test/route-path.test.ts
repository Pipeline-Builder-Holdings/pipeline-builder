// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import { joinRoutePath } from '../src/middleware/route-path.js';

describe('joinRoutePath', () => {
  it.each([
    ['', '/', '/'],
    ['', '', '/'],
    ['/api', '/pipelines', '/api/pipelines'],
    ['/api/', 'pipelines/', '/api/pipelines'],
    ['/api///', '///pipelines/:id///', '/api/pipelines/:id'],
    ['/reports/stakeholder', '/definitions/:id', '/reports/stakeholder/definitions/:id'],
  ])('joins %j and %j as %j', (prefix, path, expected) => {
    expect(joinRoutePath(prefix, path)).toBe(expected);
  });

  it('stays linear on a long run of slashes', () => {
    const slashes = '/'.repeat(200_000);
    const started = Date.now();
    expect(joinRoutePath(`${slashes}x${slashes}`, `${slashes}y${slashes}`)).toBe(`${slashes}x/y`);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
