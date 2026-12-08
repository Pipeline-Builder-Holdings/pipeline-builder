// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The host-port probe under LINUX socket semantics: while one socket of this
 * process listens on 0.0.0.0:<port>, binding 127.0.0.1:<port> fails with
 * EADDRINUSE (SO_REUSEADDR does not relax that on Linux; it does on macOS).
 * Probing both interfaces at the same time therefore reported every FREE port
 * as taken on Linux, and a docker provision aborted on a "port conflict" with
 * itself. `net` is replaced by a fake that enforces the Linux rule.
 */

import { EventEmitter } from 'node:events';
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/** Ports a fake server of this process listens on right now. */
const listening = new Set<number>();
/** Ports held by "another process" (always refused). */
const heldElsewhere = new Set<number>();

class FakeServer extends EventEmitter {
  private port?: number;
  listen(port: number, _host: string): this {
    setImmediate(() => {
      if (listening.has(port) || heldElsewhere.has(port)) {
        this.emit('error', Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }));
        return;
      }
      listening.add(port);
      this.port = port;
      this.emit('listening');
    });
    return this;
  }
  close(cb?: () => void): this {
    setImmediate(() => {
      if (this.port !== undefined) listening.delete(this.port);
      cb?.();
    });
    return this;
  }
}

const fakeNet = { createServer: () => new FakeServer() };
jest.unstable_mockModule('net', () => ({ default: fakeNet, ...fakeNet }));

const { checkHostPorts } = await import('../src/agent/ports.js');

beforeEach(() => {
  listening.clear();
  heldElsewhere.clear();
});

describe('checkHostPorts (Linux socket semantics)', () => {
  it('reports a free port as available (the two interface probes never overlap)', async () => {
    const [check] = await checkHostPorts([{ service: 'gateway', port: 8443 }]);
    expect(check).toEqual({ service: 'gateway', port: 8443, available: true });
  });

  it('reports a port another process holds as taken', async () => {
    heldElsewhere.add(5000);
    const checks = await checkHostPorts([{ service: 'registry', port: 5000 }, { service: 'gateway', port: 8443 }]);
    expect(checks.map((c) => [c.port, c.available])).toEqual([[5000, false], [8443, true]]);
  });
});
