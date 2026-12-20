// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The inputs editor's row model, shared by the create and edit template modals.
 *
 * Both modals edit the same thing — a template's declared `inputs` — and both had their own
 * copy of this: the row interface, the name rule, and the row↔API conversions. The two
 * conversion bodies were byte-identical after normalisation, which is how they were found.
 *
 * The one that mattered is `INPUT_NAME_RE`. A VALIDATION rule in two files is a rule that
 * drifts: tighten it in the create modal and the edit modal keeps accepting what the create
 * modal now rejects, so a template you cannot create can still be saved. The two
 * conversions drifting would be milder but the same shape — an input that round-trips
 * through edit differently from how create wrote it.
 */

import type { TemplateInput } from '@/types';

/** The input types a template may declare, in the order the editor offers them. */
export const TEMPLATE_INPUT_TYPES = ['string', 'number', 'boolean'] as const satisfies readonly TemplateInput['type'][];

/** A fresh, empty row. */
export const BLANK_EDITABLE_INPUT: EditableInput = { name: '', label: '', type: 'string', required: false, default: '', options: '', description: '' };

/** A row in the inputs editor — the editable counterpart of a {@link TemplateInput}. */
export interface EditableInput {
  name: string;
  label: string;
  type: (typeof TEMPLATE_INPUT_TYPES)[number];
  required: boolean;
  default: string;
  /** Comma-separated in the editor; a string[] on the API. */
  options: string;
  /**
   * The input's help text (shown under the field when instantiating). The editor has no
   * field for it — it arrives from an imported or API-written template — so it is carried
   * through untouched; dropping it would erase it on every edit-modal save.
   */
  description: string;
}

/**
 * A legal input name.
 *
 * Identifier-shaped because the name becomes a `{{ vars.<name> }}` reference in the saved
 * props — anything else produces a substitution that silently resolves to nothing.
 */
const INPUT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Seed editor rows from a template's declared inputs. */
export function toEditableInputs(inputs: TemplateInput[] | undefined): EditableInput[] {
  return (inputs || []).map((inp) => ({
    name: inp.name,
    label: inp.label ?? '',
    type: inp.type,
    required: Boolean(inp.required),
    default: inp.default !== undefined ? String(inp.default) : '',
    options: (inp.options ?? []).join(', '),
    description: inp.description ?? '',
  }));
}

/** The server's per-input bounds (api-core `TemplateInputSchema`). */
const INPUT_NAME_MAX = 64;
const INPUT_LABEL_MAX = 120;
const INPUT_OPTION_MAX = 255;
const INPUT_OPTIONS_MAX = 50;
const INPUTS_MAX = 100;
const RESERVED_INPUT_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

/** A boolean default as typed — the values instantiate reads as true / false — or undefined when it is neither. */
function parseBooleanDefault(raw: string): boolean | undefined {
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return undefined;
}

/** A number default as typed, or undefined when it is not a finite number (NaN would be sent as `null`). */
function parseNumberDefault(raw: string): number | undefined {
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Why the editor's rows cannot be saved, or null. The template service's input rules
 * (identifier names, reserved names, length bounds) and the ones instantiate applies to a
 * default (a number default must be a number, a boolean one true / false, and a default
 * must be one of the input's options) — so a template that saves is one that instantiates.
 * Nameless rows are skipped: {@link toTemplateInputs} drops them.
 */
export function templateInputsProblem(rows: readonly EditableInput[]): string | null {
  const named = rows.filter((r) => r.name.trim());
  if (named.length > INPUTS_MAX) return `A template declares at most ${INPUTS_MAX} inputs.`;
  const seen = new Set<string>();
  for (const r of named) {
    const name = r.name.trim();
    if (!INPUT_NAME_RE.test(name)) return `Input name "${name}" must be a valid identifier (letters, digits and underscores, not starting with a digit).`;
    if (RESERVED_INPUT_NAMES.has(name)) return `Input name "${name}" is reserved; choose another.`;
    if (name.length > INPUT_NAME_MAX) return `Input name "${name}" is longer than ${INPUT_NAME_MAX} characters.`;
    if (seen.has(name)) return `Input name "${name}" is declared twice.`;
    seen.add(name);
    if (r.label.trim().length > INPUT_LABEL_MAX) return `The label of input "${name}" is longer than ${INPUT_LABEL_MAX} characters.`;
    const opts = r.options.split(',').map((o) => o.trim()).filter(Boolean);
    if (opts.length > INPUT_OPTIONS_MAX) return `Input "${name}" has more than ${INPUT_OPTIONS_MAX} options.`;
    if (opts.some((o) => o.length > INPUT_OPTION_MAX)) return `An option of input "${name}" is longer than ${INPUT_OPTION_MAX} characters.`;
    const raw = r.default.trim();
    if (!raw) continue;
    if (r.type === 'number' && parseNumberDefault(raw) === undefined) return `The default of input "${name}" must be a number.`;
    if (r.type === 'boolean' && parseBooleanDefault(raw) === undefined) return `The default of input "${name}" must be true or false.`;
    if (opts.length > 0) {
      const value = r.type === 'number' ? String(parseNumberDefault(raw)) : r.type === 'boolean' ? String(parseBooleanDefault(raw)) : r.default;
      if (!opts.includes(value)) return `The default of input "${name}" must be one of its options (${opts.join(', ')}).`;
    }
  }
  return null;
}

/**
 * Build the API `inputs` from the editable rows.
 *
 * Drops nameless rows, splits `options` on commas, and coerces `default` to the row's
 * declared type — a `number` input whose default stayed a string would be written back as
 * `"3"` and then fail its own type on the next read.
 */
export function toTemplateInputs(rows: EditableInput[]): TemplateInput[] {
  return rows
    .filter((r) => r.name.trim())
    .map((r) => {
      const opts = r.options.split(',').map((o) => o.trim()).filter(Boolean);
      const inp: TemplateInput = { name: r.name.trim(), type: r.type };
      if (r.label.trim()) (inp as { label?: string }).label = r.label.trim();
      if (r.required) (inp as { required?: boolean }).required = true;
      if (opts.length) (inp as { options?: string[] }).options = opts;
      if (r.description.trim()) (inp as { description?: string }).description = r.description.trim();
      if (r.default.trim()) {
        const d = r.type === 'number' ? parseNumberDefault(r.default) : r.type === 'boolean' ? parseBooleanDefault(r.default) : r.default;
        if (d !== undefined) (inp as { default?: unknown }).default = d;
      }
      return inp;
    });
}
