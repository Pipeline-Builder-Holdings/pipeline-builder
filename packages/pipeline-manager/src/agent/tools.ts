// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * On-demand fetch of single-binary prerequisites (e.g. `yq`) so provision can
 * satisfy a missing host tool WITHOUT a system install (no brew/apt). The binary
 * is downloaded into a per-user cache dir; the caller prepends that dir to PATH
 * so both the prereq checks (`has()` → `command -v`) and the deploy (`bash -lc`,
 * which inherits process.env.PATH) find it.
 */

import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Cache dir for fetched tool binaries (kept across runs so we fetch once). */
export const TOOLS_DIR = path.join(os.homedir(), '.pipeline-manager', 'tools');

/** GET a small text resource (a version or checksum file) with curl — an argument array, no shell. */
function fetchText(url: string): string {
  return execFileSync('curl', ['-fsSL', url], { timeout: 15000 }).toString();
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** The first token of a `<hex>` or `<hex>  <file>` checksum file, when it is a SHA-256. */
function firstSha256(text: string): string {
  const hex = (text.trim().split(/\s+/)[0] ?? '').toLowerCase();
  if (!SHA256_HEX.test(hex)) throw new Error('the published checksum is not a SHA-256');
  return hex;
}

/**
 * yq's release `checksums`: one line per asset — its name, then one hash per
 * algorithm in the order `checksums_hashes_order` lists them (one per line).
 */
function yqSha256(asset: string, checksums: string, order: string): string {
  const column = order.split('\n').map((l) => l.trim()).filter(Boolean).indexOf('SHA-256');
  if (column < 0) throw new Error('yq\'s checksums list no SHA-256');
  const line = checksums.split('\n').map((l) => l.trim().split(/\s+/)).find((t) => t[0] === asset);
  const hex = (line?.[column + 1] ?? '').toLowerCase();
  if (!SHA256_HEX.test(hex)) throw new Error(`yq's checksums carry no SHA-256 for ${asset}`);
  return hex;
}

/** Where to download a tool from, and the SHA-256 its publisher lists for exactly that file. */
interface ToolSource {
  readonly url: string;
  readonly sha256: () => string;
}

/**
 * Tools that are a single self-contained binary we can fetch on demand, keyed by
 * the prereq-check name. Each entry builds the release-asset URL for the host's
 * OS + arch (assets use darwin|linux and arm64|amd64) and how to read the
 * SHA-256 its publisher lists beside it. Builders may resolve a version first
 * (kubectl) — failures throw and fetchTool() reports them.
 *
 * NOT fetchable here (they aren't relocatable single binaries — keep the
 * system/external install + the prereq block's instruction):
 *   - git      → Xcode Command Line Tools (`xcode-select --install`) or `brew install git`
 *   - docker / docker compose → Docker Desktop (external host requirement)
 *   - aws      → AWS CLI v2 is a pkg/zip installer, not a drop-in binary
 *   - openssl  → ships with macOS/Linux; install via the system package manager
 */
const FETCHABLE: Record<string, (osId: string, arch: string) => ToolSource> = {
  yq: (osId, arch) => {
    const base = 'https://github.com/mikefarah/yq/releases/latest/download';
    const asset = `yq_${osId}_${arch}`;
    return { url: `${base}/${asset}`, sha256: () => yqSha256(asset, fetchText(`${base}/checksums`), fetchText(`${base}/checksums_hashes_order`)) };
  },
  minikube: (osId, arch) => {
    const url = `https://storage.googleapis.com/minikube/releases/latest/minikube-${osId}-${arch}`;
    return { url, sha256: () => firstSha256(fetchText(`${url}.sha256`)) };
  },
  kubectl: (osId, arch) => {
    const ver = fetchText('https://dl.k8s.io/release/stable.txt').trim();
    const url = `https://dl.k8s.io/release/${ver}/bin/${osId}/${arch}/kubectl`;
    return { url, sha256: () => firstSha256(fetchText(`${url}.sha256`)) };
  },
};

/** True when `tool` is a single-binary prereq provision knows how to fetch. */
export function isFetchable(tool: string): boolean {
  return tool in FETCHABLE;
}

/** Host OS + arch in the naming the release assets use. */
function hostOsArch(): { osId: string; arch: string } {
  const osId = process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  return { osId, arch };
}

/**
 * Download `tool` into {@link TOOLS_DIR} (idempotent — skips if already present)
 * and mark it executable. Returns true on success. curl runs with an argument
 * array (no shell), so neither the path nor a remotely-served version string can
 * alter the command; `tool` is only ever a known key from {@link FETCHABLE}.
 *
 * The binary is downloaded beside its final name and installed only once its
 * SHA-256 matches the one its publisher lists for that file: provision then
 * EXECUTES it, so a corrupted, truncated or substituted download — or one whose
 * checksum cannot be read — is deleted and never lands on PATH.
 */
export function fetchTool(tool: string): boolean {
  const sourceFor = FETCHABLE[tool];
  if (!sourceFor) return false;
  const dest = path.join(TOOLS_DIR, tool);
  if (existsSync(dest)) return true;
  const partial = `${dest}.download`;
  const { osId, arch } = hostOsArch();
  try {
    mkdirSync(TOOLS_DIR, { recursive: true });
    const source = sourceFor(osId, arch);
    execFileSync('curl', ['-fsSL', '--output', partial, source.url], { stdio: 'ignore', timeout: 120000 });
    const expected = source.sha256();
    const actual = createHash('sha256').update(readFileSync(partial)).digest('hex');
    if (actual !== expected) throw new Error(`${tool}: SHA-256 ${actual} is not the published ${expected}`);
    chmodSync(partial, 0o755);
    renameSync(partial, dest);
    return existsSync(dest);
  } catch {
    // A failed, partial or unverified download must never be mistaken for an installed tool.
    rmSync(partial, { force: true });
    return false;
  }
}

/** Prepend the tools cache dir to PATH so fetched binaries are discoverable. */
export function withToolsOnPath(): void {
  if (!process.env.PATH?.split(path.delimiter).includes(TOOLS_DIR)) {
    process.env.PATH = `${TOOLS_DIR}${path.delimiter}${process.env.PATH ?? ''}`;
  }
}
