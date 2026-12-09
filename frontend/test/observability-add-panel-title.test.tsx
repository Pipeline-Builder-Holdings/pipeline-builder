// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * AddPanelModal pre-fills the panel title from the picked catalog query. Picking
 * a DIFFERENT query must move that suggested title with it — it used to stay on
 * the first pick, so a panel charting `error_rate` was added titled
 * "request rate". A title the operator typed is theirs and is kept. The picked
 * query is announced as pressed, not only shown by colour.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen } from '@testing-library/react';
import { AddPanelModal } from '../src/components/observability/AddPanelModal';
import type { CatalogEntry } from '@/types/observability';

const entry = (key: string): CatalogEntry => ({ key, source: 'prometheus-range', allowedVars: [], orgScoped: true });
const catalog = [entry('request_rate'), entry('error_rate')];

const renderModal = (onAdd = jest.fn<AnyFn>()) => {
  render(<AddPanelModal catalog={catalog} onClose={jest.fn<AnyFn>()} onAdd={onAdd} />);
  return onAdd;
};
const pick = (key: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(key) }));
const titleInput = () => screen.getByRole('textbox', { name: 'Title' });

describe('AddPanelModal title suggestion', () => {
  it('follows the picked query until the operator edits it', () => {
    const onAdd = renderModal();
    pick('request_rate');
    expect(titleInput()).toHaveValue('request rate');
    pick('error_rate');
    expect(titleInput()).toHaveValue('error rate');

    fireEvent.change(titleInput(), { target: { value: 'Errors' } });
    pick('request_rate');
    expect(titleInput()).toHaveValue('Errors');

    fireEvent.click(screen.getByRole('button', { name: 'Add panel' }));
    expect(onAdd).toHaveBeenCalledWith(catalog[0], 'Errors', 'line', 6);
  });

  it('marks the picked query as pressed', () => {
    renderModal();
    pick('error_rate');
    expect(screen.getByRole('button', { name: /error_rate/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /request_rate/ })).toHaveAttribute('aria-pressed', 'false');
  });
});
