// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A minimal, refusing reader of a gzipped ustar archive (an npm tarball) for
 * the self-upgrade job. It never writes to disk: it returns the bytes of
 * EXACTLY the paths asked for and nothing else. It refuses the whole archive
 * — not just the entry — on anything a tar reader can be fooled with:
 *
 * - a path that is absolute, has a `..` / `.` / empty segment, a backslash or
 *   a NUL (in the ustar name, a pax `path`, or a GNU long name);
 * - a wanted path that is a link, or that two entries resolve to (the "ustar
 *   name says one thing, pax path another" confusion);
 * - a global pax header that sets a path;
 * - a header with a bad checksum, a base-256 size, or a size past the end;
 * - more than `maxTotalBytes` once decompressed (a gzip bomb), or a wanted
 *   file over `maxEntryBytes`.
 */

import { gunzipSync } from 'node:zlib';

export class TarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TarError';
  }
}

export interface TarLimits {
  /** The largest wanted file (bytes). */
  maxEntryBytes?: number;
  /** The most the archive may decompress to (bytes). */
  maxTotalBytes?: number;
}

const DEFAULT_MAX_ENTRY = 16 * 1024 * 1024;
const DEFAULT_MAX_TOTAL = 256 * 1024 * 1024;
const BLOCK = 512;

/** Reads a NUL-terminated field. */
function field(h: Buffer, start: number, len: number): string {
  const raw = h.subarray(start, start + len);
  const nul = raw.indexOf(0);
  return raw.subarray(0, nul === -1 ? raw.length : nul).toString('utf8');
}

function octalField(h: Buffer, start: number, len: number, what: string): number {
  if (h[start]! >= 0x80) throw new TarError(`base-256 ${what} field is not supported`);
  const s = field(h, start, len).trim();
  if (s === '') return 0;
  if (!/^[0-7]+$/.test(s)) throw new TarError(`malformed ${what} field`);
  return parseInt(s, 8);
}

/** Refuse any path a careless extractor could write outside its directory with. */
function checkPath(p: string): string {
  if (p === '' || p.includes('\0') || p.includes('\\') || p.startsWith('/')) throw new TarError(`unsafe path in archive: ${JSON.stringify(p)}`);
  const segments = p.replace(/\/$/, '').split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) throw new TarError(`unsafe path in archive: ${JSON.stringify(p)}`);
  return p;
}

/** pax records: `<len> <key>=<value>\n` repeated. */
function parsePax(body: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < body.length) {
    if (body[i] === 0) break;
    const sp = body.indexOf(0x20, i);
    if (sp === -1) throw new TarError('malformed pax header');
    const len = Number(body.subarray(i, sp).toString('ascii'));
    if (!Number.isInteger(len) || len <= sp - i || i + len > body.length) throw new TarError('malformed pax header');
    const record = body.subarray(sp + 1, i + len - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq === -1 || body[i + len - 1] !== 0x0a) throw new TarError('malformed pax header');
    out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

/**
 * The bytes of each `wanted` path present in the gzipped tarball `gz` (a
 * wanted path that is absent is not in the map). Throws {@link TarError} on
 * anything listed in the module doc.
 */
export function extractTarGz(gz: Buffer, wanted: readonly string[], limits: TarLimits = {}): Map<string, Buffer> {
  const maxEntry = limits.maxEntryBytes ?? DEFAULT_MAX_ENTRY;
  const maxTotal = limits.maxTotalBytes ?? DEFAULT_MAX_TOTAL;
  let tar: Buffer;
  try {
    tar = gunzipSync(gz, { maxOutputLength: maxTotal });
  } catch (e) {
    if (e instanceof RangeError || (e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new TarError(`archive too large (over ${maxTotal} bytes decompressed)`);
    throw new TarError('not a gzip archive');
  }
  const want = new Set(wanted);
  const out = new Map<string, Buffer>();
  let nextPath: string | undefined;
  let nextSize: number | undefined;
  let offset = 0;
  while (offset + BLOCK <= tar.length) {
    const h = tar.subarray(offset, offset + BLOCK);
    if (h.every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!;
    if (octalField(h, 148, 8, 'checksum') !== sum) throw new TarError('header checksum mismatch');
    const type = String.fromCharCode(h[156]!);
    const headerSize = octalField(h, 124, 12, 'size');
    const size = nextSize ?? headerSize;
    const dataStart = offset + BLOCK;
    if (dataStart + size > tar.length) throw new TarError('entry runs past the end of the archive');
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x' || type === 'g') {
      const pax = parsePax(data);
      if (type === 'g') {
        if ('path' in pax || 'linkpath' in pax) throw new TarError('global pax header sets a path');
        continue;
      }
      if ('path' in pax) nextPath = checkPath(pax.path!);
      if ('linkpath' in pax) checkPath(pax.linkpath!);
      if ('size' in pax) {
        if (!/^\d+$/.test(pax.size!)) throw new TarError('malformed pax size');
        nextSize = Number(pax.size);
      }
      continue;
    }
    if (type === 'L' || type === 'K') {
      const name = data.subarray(0, data.indexOf(0) === -1 ? data.length : data.indexOf(0)).toString('utf8');
      checkPath(name);
      if (type === 'L') nextPath = name;
      continue;
    }

    const prefix = field(h, 345, 155);
    const ustarName = field(h, 0, 100);
    const name = checkPath(nextPath ?? (prefix ? `${prefix}/${ustarName}` : ustarName));
    const linkname = field(h, 157, 100);
    if (linkname) checkPath(linkname);
    nextPath = undefined;
    nextSize = undefined;

    if (!want.has(name)) continue;
    if (type !== '0' && type !== '\0' && type !== '7') throw new TarError(`${name} is a link or special file, not a regular file`);
    if (out.has(name)) throw new TarError(`${name} appears twice in the archive`);
    if (size > maxEntry) throw new TarError(`${name} is too large (${size} bytes, cap ${maxEntry})`);
    out.set(name, Buffer.from(data));
  }
  return out;
}
