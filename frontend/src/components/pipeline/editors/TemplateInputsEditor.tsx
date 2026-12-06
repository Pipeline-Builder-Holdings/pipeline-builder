// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useRowIds } from '@/hooks/useRowIds';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { TEMPLATE_INPUT_TYPES, type EditableInput } from '@/lib/template-inputs';

/** A row the editor can show; `replaces` is the create modal's extra column. */
type Row = EditableInput & { replaces?: string };

interface TemplateInputsEditorProps<T extends Row> {
  value: T[];
  onChange: (next: T[]) => void;
  /** The row "Add input" appends. */
  blank: T;
  disabled?: boolean;
  /** Show the "Value to replace" column (only when building from a pipeline). */
  withReplaces?: boolean;
  /** One line under the heading explaining what an input does here. */
  description: ReactNode;
  /** Extra header actions beside "Add input". */
  actions?: ReactNode;
}

/**
 * The declared-inputs list shared by the create and edit template modals.
 * Rows are keyed by {@link useRowIds}, so removing a row above the one being
 * typed in keeps focus — and the typed text — on the right row.
 */
export function TemplateInputsEditor<T extends Row>({
  value, onChange, blank, disabled, withReplaces = false, description, actions,
}: TemplateInputsEditorProps<T>) {
  const { ids, add, remove, update } = useRowIds(value, onChange, 'tpl-input');
  const set = (i: number, patch: Partial<T>) => update(i, (row) => ({ ...row, ...patch }));

  return (
    <div className="pt-2 border-t border-default">
      <div className="flex items-center justify-between mb-1">
        <span className="text-sm font-medium text-fg-muted">Inputs (parameters)</span>
        <div className="flex items-center gap-3">
          {actions}
          <Button type="button" variant="secondary" size="xs" onClick={() => add({ ...blank })} disabled={disabled}>
            <Plus className="w-3.5 h-3.5 mr-1 inline" aria-hidden="true" /> Add input
          </Button>
        </div>
      </div>
      <p className="text-xs text-fg-muted mb-2">{description}</p>
      {value.length === 0 ? (
        <p className="text-xs text-fg-subtle">No inputs — the template instantiates as a fixed clone. Add one to let users set the repo, branch, env, etc.</p>
      ) : (
        <div className="space-y-2">
          {value.map((row, i) => (
            <div key={ids[i]} className="rounded-lg border border-default p-2 space-y-2">
              <div className="flex items-center gap-2">
                <Input value={row.name} onChange={(e) => set(i, { name: e.target.value } as Partial<T>)} placeholder="name (repo)" aria-label="Input name" disabled={disabled} className="text-sm" />
                <Input value={row.label} onChange={(e) => set(i, { label: e.target.value } as Partial<T>)} placeholder="label (Repository URL)" aria-label="Input label" disabled={disabled} className="text-sm" />
                <Select value={row.type} onChange={(e) => set(i, { type: e.target.value as Row['type'] } as Partial<T>)} aria-label="Input type" disabled={disabled} className="text-sm !w-28">
                  {TEMPLATE_INPUT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </Select>
                <Button type="button" variant="ghost" size="xs" onClick={() => remove(i)} aria-label="Remove input" disabled={disabled} className="text-danger shrink-0">
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <Input value={row.default} onChange={(e) => set(i, { default: e.target.value } as Partial<T>)} placeholder="default (optional)" aria-label="Input default" disabled={disabled} className="text-sm" />
                <Input value={row.options} onChange={(e) => set(i, { options: e.target.value } as Partial<T>)} placeholder="options: a,b,c (optional)" aria-label="Input options" disabled={disabled} className="text-sm" />
                {withReplaces && (
                  <Input value={row.replaces ?? ''} onChange={(e) => set(i, { replaces: e.target.value } as Partial<T>)} placeholder="replaces value in config" aria-label="Value to replace" disabled={disabled} className="text-sm" />
                )}
                <label className="flex items-center gap-1 text-xs text-fg-muted whitespace-nowrap shrink-0">
                  <Checkbox checked={row.required} onChange={(e) => set(i, { required: e.target.checked } as Partial<T>)} disabled={disabled} className="h-4 w-4" /> req
                </label>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
