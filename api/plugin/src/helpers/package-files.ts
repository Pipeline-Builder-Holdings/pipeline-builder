// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Run the malware heuristics over an extracted plugin package, and report the
 * text files they could not read. Reading is bounded: at most {@link MAX_PACKAGE_FILES}
 * files, each capped at {@link HEURISTICS_MAX_FILE_BYTES} + 1 bytes (enough for
 * the scanner to see it is oversized and skip it without reading it all), and
 * only regular files — zip-extract never writes anything else, but the walk
 * doesn't follow links regardless.
 *
 * The scanner skips a file that is binary, over its size cap, or past its total
 * budget. A skipped TEXT file must not pass silently, so it is added to the
 * report as a `file-not-scanned` finding: `high` (it fails the gate) when it is
 * a script or a Dockerfile, `medium` (moderators see it) otherwise. A skipped
 * binary is expected and adds nothing.
 */

import * as fs from 'fs/promises';
import path from 'path';

import {
  HEURISTICS_MAX_FILE_BYTES, HEURISTICS_MAX_FINDINGS, scanPluginSourceHeuristics,
  type HeuristicFinding, type HeuristicsInputFile, type HeuristicsReport, type UnscannedTextFile,
} from '@pipeline-builder/api-core';

/** Files read per package (the extract entry cap bounds it too). */
const MAX_PACKAGE_FILES = 2_000;

/** Every regular file under `root`, package-relative (POSIX separators), sorted. */
async function readPackageFiles(root: string): Promise<HeuristicsInputFile[]> {
  const out: HeuristicsInputFile[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= MAX_PACKAGE_FILES) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = path.relative(root, full).split(path.sep).join('/');
      const handle = await fs.open(full, 'r');
      try {
        const buf = Buffer.alloc(HEURISTICS_MAX_FILE_BYTES + 1);
        const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
        out.push({ path: rel, content: buf.subarray(0, bytesRead) });
      } finally {
        await handle.close();
      }
    }
  };
  await walk(root);
  return out;
}

const DOCKERFILE_NAME = /(^|\/)(Dockerfile(\.[^/]+)?|[^/]+\.Dockerfile)$/i;
const SCRIPT_NAME = /(^|\/)(Makefile|Rakefile|Gemfile)$|\.(sh|bash|zsh|ksh|fish|ps1|bat|cmd|py|rb|pl|php|lua|groovy|js|mjs|cjs|jsx|ts|mts|cts|tsx)$/i;

const UNSCANNED_MESSAGE: Record<UnscannedTextFile['reason'], string> = {
  file_too_large: 'Text file too large to scan',
  package_budget_spent: 'Text file not scanned: the package is over the total scan size',
};

/** A `file-not-scanned` finding for each skipped TEXT file, the ones that fail the gate first. */
function unscannedTextFindings(files: readonly HeuristicsInputFile[], unscanned: readonly UnscannedTextFile[], dockerfile: string | null): HeuristicFinding[] {
  const contentOf = new Map(files.map((file) => [file.path, file.content]));
  return unscanned.map(({ path: filePath, reason }): HeuristicFinding => {
    const shebang = Buffer.from(contentOf.get(filePath)?.slice(0, 2) ?? []).toString() === '#!';
    const executable = filePath === dockerfile || DOCKERFILE_NAME.test(filePath) || SCRIPT_NAME.test(filePath) || shebang;
    return {
      id: 'file-not-scanned',
      severity: executable ? 'high' : 'medium',
      path: filePath,
      line: 1,
      excerpt: '',
      message: UNSCANNED_MESSAGE[reason],
    };
  }).sort((a, b) => Number(b.severity === 'high') - Number(a.severity === 'high')).slice(0, HEURISTICS_MAX_FINDINGS);
}

/** The heuristics report of an extracted package; `dockerfile` is the package-relative one its spec builds. */
export async function scanPackageSource(root: string, dockerfile: string | null): Promise<HeuristicsReport> {
  const files = await readPackageFiles(root);
  const report = scanPluginSourceHeuristics(files);
  if (report.unscannedTextFiles.length === 0) return report;
  return { ...report, findings: [...unscannedTextFindings(files, report.unscannedTextFiles, dockerfile), ...report.findings] };
}
