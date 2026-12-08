// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import { topoSort } from '../../src/template/topo-sort.js';

describe('topoSort', () => {
  it('orders a simple chain', () => {
    const { ordered, cycles } = topoSort([
      { key: 'c', deps: ['b'] },
      { key: 'b', deps: ['a'] },
      { key: 'a', deps: [] },
    ]);
    expect(cycles).toEqual([]);
    expect(ordered).toEqual(['a', 'b', 'c']);
  });

  it('orders disjoint components', () => {
    const { ordered, cycles } = topoSort([
      { key: 'a', deps: [] },
      { key: 'b', deps: [] },
    ]);
    expect(cycles).toEqual([]);
    expect(ordered.sort()).toEqual(['a', 'b']);
  });

  it('detects a 2-node cycle', () => {
    const { cycles } = topoSort([
      { key: 'a', deps: ['b'] },
      { key: 'b', deps: ['a'] },
    ]);
    expect(cycles.length).toBeGreaterThan(0);
  });

  it('detects a self-loop', () => {
    const { cycles } = topoSort([{ key: 'a', deps: ['a'] }]);
    expect(cycles).toEqual([['a', 'a']]);
  });

  it('ignores deps that are not nodes (external dependencies)', () => {
    const { ordered, cycles } = topoSort([
      { key: 'a', deps: ['external1', 'external2'] },
    ]);
    expect(cycles).toEqual([]);
    expect(ordered).toEqual(['a']);
  });

  it('diamond dependency', () => {
    const { ordered, cycles } = topoSort([
      { key: 'd', deps: ['b', 'c'] },
      { key: 'b', deps: ['a'] },
      { key: 'c', deps: ['a'] },
      { key: 'a', deps: [] },
    ]);
    expect(cycles).toEqual([]);
    expect(ordered[0]).toBe('a');
    expect(ordered[3]).toBe('d');
  });

  it('reports a cycle through 50 000 nodes without overflowing the stack', () => {
    // A 1 MB pipeline body holds tens of thousands of `vars` entries; a ring of
    // them used to recurse once per node in the cycle search and throw
    // RangeError (a 500) instead of reporting TEMPLATE_CYCLE.
    const n = 50_000;
    const nodes = Array.from({ length: n }, (_, i) => ({ key: `v${i}`, deps: [`v${(i + 1) % n}`] }));
    const { ordered, cycles } = topoSort(nodes);
    expect(ordered).toEqual([]);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toHaveLength(n + 1);
    expect(cycles[0]![0]).toBe(cycles[0]![n]);
  });

  it('reports the cycle, not the acyclic nodes downstream of it', () => {
    const { ordered, cycles } = topoSort([
      { key: 'a', deps: ['b'] },
      { key: 'b', deps: ['a'] },
      { key: 'c', deps: ['a'] },
      { key: 'd', deps: [] },
    ]);
    expect(ordered).toEqual(['d']);
    expect(cycles).toHaveLength(1);
    expect([...cycles[0]!].sort()).toEqual(['a', 'a', 'b']);
  });
});
