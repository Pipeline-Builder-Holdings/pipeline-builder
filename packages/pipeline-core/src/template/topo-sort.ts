// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

export interface TopoNode {
  /** Unique key identifying this node (e.g. source field path) */
  key: string;
  /** Dependency keys that must resolve before this node */
  deps: string[];
}

export interface TopoResult {
  ordered: string[];
  cycles: string[][];
}

/**
 * Topologically sort a set of nodes by their declared dependency keys.
 * Returns `ordered` in resolution order, plus any detected cycles.
 * Nodes whose deps reference keys not in the node set are treated as
 * depending on "external" values and ordered first (no cycle risk).
 */
export function topoSort(nodes: TopoNode[]): TopoResult {
  const keys = new Set(nodes.map(n => n.key));
  const graph = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();

  // Init
  for (const n of nodes) {
    graph.set(n.key, new Set());
    inDegree.set(n.key, 0);
  }

  // Self-loops short-circuit — detected before topo-sort so single-node
  // cycles are reported even when Kahn's would otherwise accept them.
  const selfLoops: string[][] = [];
  for (const n of nodes) {
    if (n.deps.includes(n.key)) selfLoops.push([n.key, n.key]);
  }

  // Edges only between internal nodes (external deps resolve before pass starts)
  for (const n of nodes) {
    for (const dep of n.deps) {
      if (!keys.has(dep)) continue;
      if (dep === n.key) continue; // self-dep → already captured above
      // Edge: dep -> n.key (dep must come first)
      if (!graph.get(dep)!.has(n.key)) {
        graph.get(dep)!.add(n.key);
        inDegree.set(n.key, (inDegree.get(n.key) ?? 0) + 1);
      }
    }
  }

  // Kahn's algorithm. A read index instead of `queue.shift()`, and a Set for
  // membership, so a large document (a 1 MB body holds tens of thousands of
  // `vars`) is sorted in linear time.
  const ordered: string[] = [];
  const queue: string[] = [];
  for (const [k, d] of inDegree) if (d === 0) queue.push(k);
  for (let head = 0; head < queue.length; head++) {
    const k = queue[head]!;
    ordered.push(k);
    for (const next of graph.get(k) ?? []) {
      const d = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, d);
      if (d === 0) queue.push(next);
    }
  }

  // Detect cycles: any node not in `ordered` is part of a cycle or downstream
  // of one. (`graph` is keyed by unique key, so compare against its size —
  // callers may pass several nodes sharing a key.)
  const cycles: string[][] = [...selfLoops];
  if (ordered.length < graph.size) {
    const done = new Set(ordered);
    const remaining = new Set([...graph.keys()].filter(k => !done.has(k)));
    const visited = new Set<string>();
    for (const start of remaining) {
      if (visited.has(start)) continue;
      const cycle = findCycle(start, graph, visited, remaining);
      if (cycle) cycles.push(cycle);
    }
  }

  return { ordered, cycles };
}

/**
 * Depth-first search from `start` for a cycle among `remaining`, returned as
 * `[a, b, …, a]`. Iterative with an explicit stack: the recursive form threw
 * `RangeError` (stack overflow) on a cycle a few thousand nodes long.
 */
function findCycle(
  start: string,
  graph: Map<string, Set<string>>,
  visited: Set<string>,
  remaining: Set<string>,
): string[] | null {
  if (!remaining.has(start)) return null;
  const path: string[] = [];
  const onPath = new Map<string, number>(); // node → its index in `path`
  const stack: Array<{ node: string; next: Iterator<string> }> = [];
  const enter = (node: string): void => {
    visited.add(node);
    onPath.set(node, path.length);
    path.push(node);
    stack.push({ node, next: (graph.get(node) ?? new Set<string>()).values() });
  };
  enter(start);
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    const step = frame.next.next();
    if (step.done) {
      stack.pop();
      path.pop();
      onPath.delete(frame.node);
      continue;
    }
    const next = step.value;
    const idx = onPath.get(next);
    if (idx !== undefined) return [...path.slice(idx), next];
    if (visited.has(next) || !remaining.has(next)) continue;
    enter(next);
  }
  return null;
}
