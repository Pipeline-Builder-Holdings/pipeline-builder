// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A read-only Input must LOOK read-only. The Organization field in the create
 * dialogs (and the org slug) were drawn exactly like an editable box, so users
 * asked whether they could overwrite them. `readOnly` now adds `input-readonly`,
 * which globals.css draws as a muted, non-editable value.
 */

import { describe, it, expect } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Input } from '@/components/ui/Input';
import { FormField } from '@/components/ui/FormField';

describe('Input readOnly', () => {
  it('marks a read-only input with input-readonly, keeping it selectable', () => {
    render(<Input aria-label="Organization" value="system" readOnly />);
    const input = screen.getByLabelText('Organization');
    expect(input).toHaveClass('input', 'input-readonly');
    expect(input).toHaveAttribute('readonly');
    expect(input).not.toBeDisabled();
  });

  it('leaves an editable input unmarked', () => {
    render(<Input aria-label="Project" value="" onChange={() => {}} />);
    expect(screen.getByLabelText('Project')).not.toHaveClass('input-readonly');
  });

  it('keeps the marker when FormField clones it', () => {
    render(<FormField label="Organization" id="org"><Input value="system" readOnly /></FormField>);
    expect(screen.getByLabelText('Organization')).toHaveClass('input-readonly');
  });

  it('has a style for input-readonly', () => {
    const css = readFileSync(join(__dirname, '../src/styles/globals.css'), 'utf8');
    expect(css).toMatch(/\.input-readonly\s*\{/);
  });
});
