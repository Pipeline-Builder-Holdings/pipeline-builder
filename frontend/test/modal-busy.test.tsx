// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A busy Modal (a create in flight) can't be dismissed: Escape, the backdrop
 * and the X do nothing, so the page never loses the result of a request it is
 * still waiting on. Once it's no longer busy, they close it again.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react';
import { Modal } from '../src/components/ui/Modal';

function renderModal(busy: boolean) {
  const onClose = jest.fn();
  const view = render(<Modal title="Create pipeline" onClose={onClose} busy={busy}><p>body</p></Modal>);
  return { onClose, view };
}
const backdrop = () => document.querySelector('.modal-backdrop') as HTMLElement;
function clickBackdrop() {
  fireEvent.pointerDown(backdrop());
  fireEvent.mouseDown(backdrop());
  fireEvent.click(backdrop());
}

describe('Modal busy', () => {
  it('ignores Escape, the backdrop and the X while busy', () => {
    const { onClose } = renderModal(true);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    clickBackdrop();
    const x = screen.getByRole('button', { name: 'Close dialog' });
    expect(x).toBeDisabled();
    fireEvent.click(x);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on each again once it is not busy', () => {
    const { onClose } = renderModal(false);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    clickBackdrop();
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
