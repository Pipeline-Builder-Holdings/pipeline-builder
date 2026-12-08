// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Python source patch: pin `<pkg>==<fixed>` where the context declares the
 * package — a requirements*.txt / constraints*.txt line (extras, markers,
 * comments, a line continuation and CRLF line ends kept), or an argument of a
 * `pip install` command in the Dockerfile (an `ARG X_VERSION` the token reads
 * is bumped instead, in every stage that declares it). A hash-checked
 * requirements file (`--hash`) is never edited: the pinned line's hashes would
 * no longer match, and pip refuses it. A package declared nowhere has no source
 * patch (the overlay upgrades it in place).
 */

import { argReference, bumpPinnedArg, findPinnedArg } from '../dockerfile.js';

import { baseName, isSafeToken, type SourcePatcher } from './types.js';

/** PEP 503 name normalization. */
export const normalizePyName = (n: string): string => n.toLowerCase().replace(/[-_.]+/g, '-');

const REQ_FILE = /^(?:requirements|constraints)[^/]*\.(?:txt|in)$/i;
const REQ_LINE = /^(\s*)([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?(\s*[^;#]*?)(\s*;[^#]*)?(\s*#.*)?$/;
const HASHED = /(?:^|\s)--hash[=\s]/m;

function pinRequirements(text: string, pkg: string, version: string): string | null {
  if (HASHED.test(text)) return null;
  let changed = false;
  const lines = text.split('\n').map((line) => {
    if (/^\s*(?:#|-)/.test(line) || line.trim() === '') return line;
    const cr = line.endsWith('\r') ? '\r' : '';
    const body = cr ? line.slice(0, -1) : line;
    // A trailing `\` continues the requirement on the next line: kept as is.
    const cont = /\s*\\$/.exec(body)?.[0] ?? '';
    const m = REQ_LINE.exec(body.slice(0, body.length - cont.length));
    if (!m || normalizePyName(m[2]!) !== pkg) return line;
    const next = `${m[1]}${m[2]}${m[3] ?? ''}==${version}${m[5] ?? ''}${m[6] ?? ''}${cont}${cr}`;
    if (next !== line) changed = true;
    return next;
  });
  return changed ? lines.join('\n') : null;
}

/** A requirement token (quotes, extras and a version spec allowed). */
const PIP_TOKEN = /^(["']?)([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?(?:(==|>=|~=|<=|!=|<|>)([^\s"']*))?\1$/;
const SEPARATOR = /^(?:&&|\|\||;|\|)$/;
/** The words so far start a `pip install` (pip, pip3, a path to one, `python -m pip`, `uv pip`). */
const startsPipInstall = (words: readonly string[]): boolean => words.length >= 2 && words[words.length - 1] === 'install'
  && words.slice(0, -1).some((w) => /(?:^|\/)pip(?:3(?:\.\d+)?)?$/.test(w));

/**
 * Pin the package where it is an ARGUMENT of a `pip install` command in the
 * Dockerfile: the command runs from its `install` to the next `&&` / `||` /
 * `;` / `|` or the end of its (continued) line, so a token of a chained or
 * preceding command is never touched.
 */
function pinPipTokens(dockerfile: string, pkg: string, version: string): string | null {
  let out = dockerfile;
  let changed = false;
  let words: string[] = [];
  let active = false;
  const reset = () => { words = []; active = false; };
  const original = dockerfile.split('\n');
  const lines = original.map((line) => {
    if (/^\s*#/.test(line)) return line;
    const parts = line.split(/(\s+|&&|\|\||;)/);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (part === '' || /^\s+$/.test(part) || part === '\\') continue;
      if (SEPARATOR.test(part) || /^RUN$/i.test(part)) { reset(); continue; }
      if (!active) {
        words.push(part.replace(/^['"]|['"]$/g, ''));
        active = startsPipInstall(words);
        continue;
      }
      if (part.startsWith('-')) continue;
      const m = PIP_TOKEN.exec(part);
      if (!m || normalizePyName(m[2]!) !== pkg) continue;
      const ref = m[5] ? argReference(m[5]) : null;
      if (ref) {
        const arg = findPinnedArg(out, [ref]);
        if (arg) { out = bumpPinnedArg(out, arg, version); changed = true; }
        continue;
      }
      const pinned = `${m[1]}${m[2]}${m[3] ?? ''}==${version}${m[1]}`;
      if (pinned !== part) { parts[i] = pinned; changed = true; }
    }
    if (!/\\\s*$/.test(line)) reset();
    return parts.join('');
  });
  // ARG bumps edited `out` directly; token pins edited `lines`. Merge them.
  const merged = out.split('\n').map((l, i) => (lines[i] !== original[i] ? lines[i]! : l)).join('\n');
  return changed && merged !== dockerfile ? merged : null;
}

export const pythonPatcher: SourcePatcher = (tree, target, ctx) => {
  if (!isSafeToken(target.packageName) || !isSafeToken(target.fixVersion)) return null;
  const pkg = normalizePyName(target.packageName);
  const files = new Map<string, string>();
  for (const [path, text] of tree) {
    if (!REQ_FILE.test(baseName(path))) continue;
    const next = pinRequirements(text, pkg, target.fixVersion);
    if (next !== null) files.set(path, next);
  }
  const dockerfile = tree.get(ctx.dockerfile);
  if (dockerfile !== undefined) {
    const next = pinPipTokens(dockerfile, pkg, target.fixVersion);
    if (next !== null) files.set(ctx.dockerfile, next);
  }
  return files.size > 0 ? { purl: target.purl, packageType: 'python', files, regenerate: [], lockfiles: [] } : null;
};
