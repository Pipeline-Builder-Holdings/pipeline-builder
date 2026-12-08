// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The template inputs editor's row model against the template service's
 * `TemplateInputSchema` and instantiate's `buildTemplateVars`: what the editor
 * lets through must be what the service stores AND can instantiate, and an
 * edit-modal round trip must not lose a field the editor does not show.
 */

import { describe, it, expect } from '@jest/globals';
import { BLANK_EDITABLE_INPUT, templateInputsProblem, toEditableInputs, toTemplateInputs, type EditableInput } from '../src/lib/template-inputs';

const row = (over: Partial<EditableInput>): EditableInput => ({ ...BLANK_EDITABLE_INPUT, name: 'x', ...over });

describe('templateInputsProblem', () => {
  it('accepts well-formed rows and skips nameless ones', () => {
    expect(templateInputsProblem([
      row({ name: 'repo', required: true }),
      row({ name: 'replicas', type: 'number', default: '3' }),
      row({ name: 'debug', type: 'boolean', default: 'false' }),
      row({ name: 'env', default: 'dev', options: 'dev, prod' }),
      row({ name: '' }),
    ])).toBeNull();
  });

  it('refuses a name the service refuses: not an identifier, reserved, or over 64 characters', () => {
    expect(templateInputsProblem([row({ name: '9lives' })])).toMatch(/must be a valid identifier/);
    expect(templateInputsProblem([row({ name: 'constructor' })])).toMatch(/reserved/);
    expect(templateInputsProblem([row({ name: '__proto__' })])).toMatch(/reserved/);
    expect(templateInputsProblem([row({ name: 'a'.repeat(65) })])).toMatch(/longer than 64/);
  });

  it('refuses the same name twice (the second would silently shadow the first)', () => {
    expect(templateInputsProblem([row({ name: 'repo' }), row({ name: 'repo' })])).toMatch(/declared twice/);
  });

  it('refuses a label, option or option count over the service bounds', () => {
    expect(templateInputsProblem([row({ label: 'l'.repeat(121) })])).toMatch(/label/);
    expect(templateInputsProblem([row({ options: 'o'.repeat(256) })])).toMatch(/option/);
    expect(templateInputsProblem([row({ options: Array.from({ length: 51 }, (_, i) => `o${i}`).join(',') })])).toMatch(/more than 50 options/);
  });

  it('refuses a number default that is not a number (it would be sent as null and refused)', () => {
    expect(templateInputsProblem([row({ type: 'number', default: 'three' })])).toMatch(/must be a number/);
  });

  it('refuses a boolean default other than true / false / 1 / 0 (it was silently saved as false)', () => {
    expect(templateInputsProblem([row({ type: 'boolean', default: 'yes' })])).toMatch(/true or false/);
  });

  it('refuses a default outside the input’s options (every default instantiate would be a 400)', () => {
    expect(templateInputsProblem([row({ default: 'staging', options: 'dev, prod' })])).toMatch(/one of its options/);
  });
});

describe('toTemplateInputs', () => {
  it('reads a boolean default of 1 / True as true and 0 as false, as instantiate does', () => {
    const [a, b, c] = toTemplateInputs([
      row({ name: 'a', type: 'boolean', default: '1' }),
      row({ name: 'b', type: 'boolean', default: 'True' }),
      row({ name: 'c', type: 'boolean', default: '0' }),
    ]);
    expect(a?.default).toBe(true);
    expect(b?.default).toBe(true);
    expect(c?.default).toBe(false);
  });

  it('keeps an input’s description through an edit round trip', () => {
    const inputs = [{ name: 'repo', type: 'string' as const, label: 'Repository', description: 'owner/name of the service repo' }];
    expect(toTemplateInputs(toEditableInputs(inputs))).toEqual(inputs);
  });
});
