// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The self-upgrade job's tarball reader (src/upgrade/tar.ts): it returns ONLY
 * the exact paths asked for, and refuses the whole archive on anything a tar
 * reader can be fooled with — traversal, absolute paths, links where a file is
 * expected, duplicates, a lying size, a decompression bomb, a bad checksum —
 * including through pax and GNU long-name headers.
 */

import { describe, expect, it } from '@jest/globals';
import { paxEntry, tarEntry, tgz } from './helpers/upgrade-fixtures.js';
import { extractTarGz, TarError } from '../src/upgrade/tar.js';

const WANT = ['package/package.json', 'package/dist/lambda/runner-handler.js'];
const pkg = tarEntry({ name: 'package/package.json', data: '{"name":"x"}' });
const handler = tarEntry({ name: 'package/dist/lambda/runner-handler.js', data: 'export const handler = 1;' });

describe('extractTarGz', () => {
  it('returns exactly the wanted files, skipping everything else (dirs, other files)', () => {
    const out = extractTarGz(tgz(
      tarEntry({ name: 'package/', type: '5' }),
      pkg,
      tarEntry({ name: 'package/README.md', data: 'hello' }),
      handler,
    ), WANT);
    expect([...out.keys()].sort()).toEqual([...WANT].sort());
    expect(out.get('package/package.json')!.toString()).toBe('{"name":"x"}');
    expect(out.get('package/dist/lambda/runner-handler.js')!.toString()).toBe('export const handler = 1;');
  });

  it('a wanted file that is absent is simply not in the result', () => {
    expect([...extractTarGz(tgz(pkg), WANT).keys()]).toEqual(['package/package.json']);
  });

  it('joins the ustar prefix field to the name', () => {
    const out = extractTarGz(tgz(tarEntry({ prefix: 'package/dist/lambda', name: 'runner-handler.js', data: 'p' })), WANT);
    expect(out.get('package/dist/lambda/runner-handler.js')!.toString()).toBe('p');
  });

  it.each([
    ['a parent-directory segment', 'package/../etc/passwd'],
    ['a leading parent segment', '../package/package.json'],
    ['an absolute path', '/etc/passwd'],
    ['a current-directory segment', 'package/./package.json'],
    ['a backslash', 'package\\..\\x'],
  ])('refuses the whole archive on %s, even in an entry nobody asked for', (_label, name) => {
    expect(() => extractTarGz(tgz(pkg, tarEntry({ name, data: 'x' })), WANT)).toThrow(TarError);
  });

  it('refuses traversal hidden in a pax path or a GNU long name', () => {
    expect(() => extractTarGz(tgz(paxEntry({ path: 'package/../../root/.ssh/authorized_keys' }), tarEntry({ name: 'innocent', data: 'x' })), WANT)).toThrow(TarError);
    expect(() => extractTarGz(tgz(tarEntry({ name: '././@LongLink', type: 'L', data: '../evil\0' }), tarEntry({ name: 'innocent', data: 'x' })), WANT)).toThrow(TarError);
  });

  it('a pax path or GNU long name names the NEXT entry (and only it)', () => {
    const viaPax = extractTarGz(tgz(paxEntry({ path: 'package/package.json' }), tarEntry({ name: 'short', data: 'pax' }), tarEntry({ name: 'short2', data: 'no' })), WANT);
    expect(viaPax.get('package/package.json')!.toString()).toBe('pax');
    expect(viaPax.size).toBe(1);
    const viaGnu = extractTarGz(tgz(tarEntry({ name: '././@LongLink', type: 'L', data: 'package/package.json\0' }), tarEntry({ name: 'short', data: 'gnu' })), WANT);
    expect(viaGnu.get('package/package.json')!.toString()).toBe('gnu');
  });

  it('refuses an archive where two entries resolve to the same wanted path (the pax-vs-ustar name confusion)', () => {
    expect(() => extractTarGz(tgz(pkg, paxEntry({ path: 'package/package.json' }), tarEntry({ name: 'other', data: '{"name":"evil"}' })), WANT)).toThrow(/twice/);
  });

  it('refuses a global pax header that sets a path', () => {
    expect(() => extractTarGz(tgz(paxEntry({ path: 'package/package.json' }, 'g'), pkg), WANT)).toThrow(TarError);
  });

  it('refuses a link where a wanted file should be', () => {
    expect(() => extractTarGz(tgz(tarEntry({ name: 'package/package.json', type: '2', linkname: 'package/x' })), WANT)).toThrow(/link/);
    expect(() => extractTarGz(tgz(tarEntry({ name: 'package/other', type: '2', linkname: '/etc/passwd' })), WANT)).toThrow(/unsafe path/);
    expect(() => extractTarGz(tgz(tarEntry({ name: 'package/package.json', type: '1', linkname: 'package/x' })), WANT)).toThrow(TarError);
  });

  it('refuses a wanted file over the per-entry cap', () => {
    const big = tarEntry({ name: 'package/package.json', data: Buffer.alloc(4096, 0x61) });
    expect(() => extractTarGz(tgz(big), WANT, { maxEntryBytes: 1024 })).toThrow(/too large/);
  });

  it('refuses a decompression bomb past the total cap', () => {
    const filler = tarEntry({ name: 'package/blob', data: Buffer.alloc(1024 * 1024) });
    expect(() => extractTarGz(tgz(filler, pkg), WANT, { maxTotalBytes: 64 * 1024 })).toThrow(/too large/);
  });

  it('refuses a header whose size runs past the end of the archive', () => {
    expect(() => extractTarGz(tgz(tarEntry({ name: 'package/package.json', data: 'abc', size: 1024 * 1024 })), WANT)).toThrow(TarError);
  });

  it('refuses a corrupt header checksum, and something that is not gzip at all', () => {
    expect(() => extractTarGz(tgz(tarEntry({ name: 'package/package.json', data: 'x', badChecksum: true })), WANT)).toThrow(/checksum/);
    expect(() => extractTarGz(Buffer.from('not a tarball'), WANT)).toThrow(TarError);
  });
});
