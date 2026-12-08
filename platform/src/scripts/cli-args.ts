// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The one argument parser the operator scripts share. Not a command itself.
 *
 * Each script used to hand-roll `argv[++i]`, which takes the NEXT token as a
 * value whatever it is — so `rate-limit-unlock --ip --dry-run` read `--dry-run`
 * as the address and then deleted keys instead of listing them. Here a value
 * flag followed by nothing, or by another `--flag`, is refused, as is any
 * argument the script does not declare.
 */

export interface CliSpec {
  /** Flags that take a value (`--email <address>`). */
  values: readonly string[];
  /** Boolean flags (`--dry-run`). */
  flags?: readonly string[];
}

export interface ParsedCli {
  /** Each value flag given, by its name (`values['--email']`). The last one wins. */
  values: Partial<Record<string, string>>;
  /** The boolean flags given. */
  flags: Set<string>;
  /** Why the line was refused; the script prints it with its usage and exits 1. */
  invalid?: string;
}

export function parseCliArgs(argv: readonly string[], spec: CliSpec): ParsedCli {
  const out: ParsedCli = { values: {}, flags: new Set() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (spec.values.includes(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) return { ...out, invalid: `${arg} needs a value` };
      out.values[arg] = value;
      i += 1;
    } else if (spec.flags?.includes(arg)) {
      out.flags.add(arg);
    } else {
      return { ...out, invalid: `Unknown argument: ${arg}` };
    }
  }
  return out;
}
