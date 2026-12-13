// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { maskRepositoryText } from '@pipeline-builder/api-core';
import { REPOSITORY_BUILD_FILES, REPOSITORY_MAX_WORKFLOWS, REPOSITORY_WORKFLOWS_DIR } from '@pipeline-builder/api-core/pipeline-source';
import { isProjectManifest, type RepoFile } from './analysis-core.js';

/**
 * Which file CONTENTS an analysis reads for the prompt, and how much of each.
 *
 * These are the few files that actually say how a
 * repository builds ({@link REPOSITORY_BUILD_FILES}, shared with the runner's
 * inspect build, which collects the same files from a clone) — read through the analyzers' SSRF-safe
 * `fetchWithTimeout`, each response capped at {@link MAX_FILE_RESPONSE_BYTES},
 * at most {@link MAX_FILES} of them, and each summarized to
 * {@link MAX_FILE_CHARS} characters. Everything read is the repository owner's
 * text: the prompt fences it as untrusted data (`asPromptDataBlock`), and
 * nothing here logs it.
 */

/** Most files read per analysis (root + subdirectory + workflows together). */
export const MAX_FILES = 8;
/** Cap on one file read's RESPONSE (bytes) — a larger file is skipped, never streamed in. */
export const MAX_FILE_RESPONSE_BYTES = 128 * 1024;
/** Characters of one file's summary that reach the prompt. */
const MAX_FILE_CHARS = 6_000;
/**
 * Characters past the cut that are masked with it: longer than any single secret
 * the patterns match in practice (a JWT is typically under 2 KiB), and it bounds the
 * masking work per file regardless of the file's size.
 */
const MASK_MARGIN_CHARS = 4_096;


/** An entry of a directory listing. */
export interface DirEntry {
  name: string;
  type: 'file' | 'dir';
}

/** `dir/name`, or `name` at the root. */
function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

/** Whether a workflow file name is YAML. */
function isWorkflow(name: string): boolean {
  return /\.ya?ml$/i.test(name);
}

/**
 * The paths to read: the subdirectory's build files, then the root's (when a
 * subdirectory is analyzed), then up to {@link REPOSITORY_MAX_WORKFLOWS} workflows —
 * {@link MAX_FILES} in all.
 */
export function filesToRead(input: {
  subdirectory: string;
  dirEntries: DirEntry[];
  rootEntries: DirEntry[];
  workflowEntries: DirEntry[];
}): string[] {
  const out: string[] = [];
  const pick = (dir: string, entries: DirEntry[]) => {
    const names = new Set(entries.filter((e) => e.type === 'file').map((e) => e.name));
    for (const f of REPOSITORY_BUILD_FILES) if (names.has(f)) out.push(joinPath(dir, f));
  };
  pick(input.subdirectory, input.dirEntries);
  if (input.subdirectory) pick('', input.rootEntries);
  const workflows = input.workflowEntries.filter((e) => e.type === 'file' && isWorkflow(e.name)).slice(0, REPOSITORY_MAX_WORKFLOWS);
  for (const w of workflows) out.push(joinPath(REPOSITORY_WORKFLOWS_DIR, w.name));
  return [...new Set(out)].slice(0, MAX_FILES);
}

/**
 * The part of a file the prompt needs: a package.json's `scripts` only (its
 * dependency lists are noise and can be huge), any other file as text — both
 * capped at {@link MAX_FILE_CHARS}. Null when there is nothing usable.
 *
 * Secret VALUES are masked first ({@link maskRepositoryText}: the shared log
 * patterns, keeping `${{ secrets.X }}`-style references whole), because this is
 * the one place repository text enters every AI prompt — the public-host read and
 * the CodeConnections snapshot alike — and a committed token in a workflow must
 * never reach a model provider. Each package.json script is masked as its own
 * value, before JSON escaping (`\"`) can hide a quoted secret from the patterns.
 * Only the kept part plus {@link MASK_MARGIN_CHARS} is masked — a secret straddling
 * the cut is still whole there, so no unmasked prefix of it survives, and a
 * private key cut off before its END line is masked to the end — then cut.
 */
export function summarizeFile(path: string, text: string): string | null {
  if (!text.trim()) return null;
  if (path === 'package.json' || path.endsWith('/package.json')) {
    try {
      const pkg = JSON.parse(text) as { scripts?: unknown };
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts) ? pkg.scripts as Record<string, unknown> : {};
      const kept = Object.fromEntries(Object.entries(scripts)
        .filter((e): e is [string, string] => typeof e[1] === 'string')
        .slice(0, 40)
        .map(([name, command]) => [maskRepositoryText(name), maskRepositoryText(command.slice(0, MAX_FILE_CHARS + MASK_MARGIN_CHARS))]));
      const json = JSON.stringify({ scripts: kept });
      return json.length > MAX_FILE_CHARS ? json.slice(0, MAX_FILE_CHARS) : json;
    } catch {
      return null;
    }
  }
  const masked = maskRepositoryText(text.slice(0, MAX_FILE_CHARS + MASK_MARGIN_CHARS));
  return text.length > MAX_FILE_CHARS || masked.length > MAX_FILE_CHARS ? `${masked.slice(0, MAX_FILE_CHARS)}\n…[truncated]` : masked;
}

/**
 * Read `paths` with `read` (fail-soft: a file that errors, is too large or is
 * empty is skipped) and summarize each.
 */
async function readRepoFiles(paths: string[], read: (path: string) => Promise<string | null>): Promise<RepoFile[]> {
  const results = await Promise.all(paths.map(async (path) => {
    try {
      const text = await read(path);
      const content = text === null ? null : summarizeFile(path, text);
      return content === null ? null : { path, content };
    } catch {
      return null;
    }
  }));
  return results.filter((f): f is RepoFile => f !== null);
}

/**
 * Encode each segment of a repository path for a URL path. A `.` / `..` /
 * empty segment is refused outright — `encodeURIComponent` leaves dots alone,
 * so it would path-traverse within the provider's API host.
 */
export function encodePath(path: string): string {
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) throw new Error('Refused repository path');
  return segments.map(encodeURIComponent).join('/');
}

/**
 * The root and analyzed-directory listings, or a clear error when the CHOSEN
 * branch or subdirectory is not there (a `null` listing is a 404). The default
 * branch's root 404 is an empty repository, not an error.
 */
function requireTarget(
  root: DirEntry[] | null,
  dir: DirEntry[] | null | undefined,
  target: { branch: string; defaultBranch: string; subdirectory: string },
): { rootEntries: DirEntry[]; dirEntries: DirEntry[] } {
  if (root === null && target.branch !== target.defaultBranch) {
    throw new Error(`Branch "${target.branch}" was not found in the repository.`);
  }
  if (target.subdirectory && dir === null) {
    throw new Error(`Directory "${target.subdirectory}" was not found on branch "${target.branch}".`);
  }
  const rootEntries = root ?? [];
  return { rootEntries, dirEntries: target.subdirectory ? (dir ?? []) : rootEntries };
}

/**
 * Everything an analyzer reads below the repository metadata, on one
 * provider's `list` / `read`: the root and analyzed-directory listings
 * ({@link requireTarget}), the GitHub Actions workflows when the root has a
 * `.github` directory, and the build/CI files ({@link filesToRead},
 * {@link readRepoFiles}). `detectedFiles` is the analyzed directory's entry
 * names, plus {@link REPOSITORY_WORKFLOWS_DIR} when workflows were listed.
 */
export async function readRepoContents(opts: {
  branch: string;
  defaultBranch: string;
  subdirectory: string;
  /** A directory's entries; null when it is not there (404). */
  list: (path: string) => Promise<DirEntry[] | null>;
  /** A file's text; null when it cannot be read. */
  read: (path: string) => Promise<string | null>;
}): Promise<{ detectedFiles: string[]; files: RepoFile[]; projectDirectories: string[] }> {
  const { branch, defaultBranch, subdirectory, list, read } = opts;
  const { rootEntries, dirEntries } = requireTarget(await list(''), subdirectory ? await list(subdirectory) : undefined, { branch, defaultBranch, subdirectory });
  const hasGithubDir = rootEntries.some((e) => e.type === 'dir' && e.name === '.github');
  const workflowEntries = hasGithubDir ? (await list(REPOSITORY_WORKFLOWS_DIR) ?? []) : [];
  const files = await readRepoFiles(filesToRead({ subdirectory, dirEntries, rootEntries, workflowEntries }), read);
  const detectedFiles = dirEntries.map((e) => e.name);
  if (workflowEntries.length > 0) detectedFiles.push(REPOSITORY_WORKFLOWS_DIR);
  const projectDirectories = subdirectory ? [] : await findProjectDirectories(dirEntries, list);
  return { detectedFiles, files, projectDirectories };
}

/** At most this many project subdirectories are reported (and listed to find them). */
export const MAX_PROJECT_DIRECTORIES = 8;

/** Top-level directories that never hold the application (docs, tooling, site assets). */
const NON_PROJECT_DIRS: ReadonlySet<string> = new Set([
  'doc', 'docs', 'bin', 'scripts', 'script', 'tools', 'plugins', 'vendor', 'node_modules', 'test', 'tests', 'assets', 'images', 'site', 'public',
]);

/**
 * The top-level subdirectories that each hold a project, when the root holds
 * none — a multi-project ("samples", monorepo) repository. Empty when the root
 * is itself a project. One listing per candidate, at most
 * {@link MAX_PROJECT_DIRECTORIES} (dot- and `_`-directories and the
 * {@link NON_PROJECT_DIRS} are never candidates); a failed listing is skipped.
 */
async function findProjectDirectories(
  rootEntries: DirEntry[],
  list: (path: string) => Promise<DirEntry[] | null>,
): Promise<string[]> {
  if (rootEntries.some((e) => e.type === 'file' && isProjectManifest(e.name))) return [];
  const candidates = rootEntries
    .filter((e) => e.type === 'dir' && !/^[._]/.test(e.name) && !NON_PROJECT_DIRS.has(e.name.toLowerCase()))
    .map((e) => e.name)
    .sort()
    .slice(0, MAX_PROJECT_DIRECTORIES);
  const listed = await Promise.all(candidates.map(async (dir) => {
    const entries = await list(dir).catch(() => null);
    return entries?.some((e) => e.type === 'file' && isProjectManifest(e.name)) ? dir : null;
  }));
  return listed.filter((d): d is string => d !== null);
}
