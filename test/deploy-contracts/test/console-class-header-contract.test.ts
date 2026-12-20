// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import { read } from '../src/index.js';

/**
 * nginx forwards the browser's own headers on an `auth_request` subrequest, so
 * every console check must set `X-PB-Console` itself: blank on the server whose
 * consoles are told apart by path, the class name on the object store's own
 * server. Left unset, the class the gate reads is the client's word.
 */
const checkBlock = (file: string): string => {
  const body = read(file);
  const block = /location = \/_pb_\w*console_check \{[^}]*\}/.exec(body)?.[0];
  if (!block) throw new Error(`${file} has no console-check location`);
  return block;
};

describe.each(['ec2', 'eks'])('aws/%s console checks state the console class themselves', (target) => {
  it('clears it where the path decides', () => {
    expect(checkBlock(`deploy/aws/${target}/nginx/admin-consoles.conf`)).toMatch(/proxy_set_header X-PB-Console "";/);
  });

  it('names the object store on its own server', () => {
    expect(checkBlock(`deploy/aws/${target}/nginx/rustfs-console.conf`)).toMatch(/proxy_set_header X-PB-Console "objectstore";/);
  });
});
