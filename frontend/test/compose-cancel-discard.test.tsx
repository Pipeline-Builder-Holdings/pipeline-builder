// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Compose → the footer Cancel.
 *
 * Drafts are not persisted, so the modal asks before discarding one. The footer
 * Cancel used to call `onClose` directly and threw a half-written message away
 * without asking. An untouched compose — including one whose support alias
 * arrived after the first render, and one reopened after a send — closes at once.
 */

import { it, expect, jest, describe, beforeEach } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { ComposeModal } from '@/components/message/ComposeModal';

jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: false, isLoaded: true, flag: 'support_premium', label: 'Premium Support', reason: '' }),
}));

const onSend = jest.fn<AnyFn>(async () => true);
const onClose = jest.fn<AnyFn>();

const props = { onClose, onSend: onSend as never, canWrite: false, isSuperAdmin: false };
const cancel = () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
const discardPrompt = () => screen.queryByText(/hasn't been sent/i);

beforeEach(() => { jest.clearAllMocks(); });

describe('ComposeModal footer Cancel', () => {
  it('asks before discarding a written draft', () => {
    render(<ComposeModal isOpen {...props} supportAlias="support@example.test" />);
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Half a thought' } });
    cancel();
    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBeInTheDocument();
  });

  it('closes an untouched compose at once', () => {
    render(<ComposeModal isOpen {...props} supportAlias="support@example.test" />);
    cancel();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(discardPrompt()).toBeNull();
  });

  it('closes at once when the configured alias arrived after the first render', () => {
    const { rerender } = render(<ComposeModal isOpen {...props} />);
    rerender(<ComposeModal isOpen {...props} supportAlias="help@example.test" />);
    cancel();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not count a sent message as unsaved when the compose is reopened', async () => {
    const { rerender } = render(<ComposeModal isOpen={false} {...props} />);
    rerender(<ComposeModal isOpen {...props} supportAlias="help@example.test" />);
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Sent text' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    rerender(<ComposeModal isOpen={false} {...props} supportAlias="help@example.test" />);
    rerender(<ComposeModal isOpen {...props} supportAlias="help@example.test" />);
    cancel();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('ComposeModal drafts and keys', () => {
  it('reopens addressed to support, not to the recipient of the cancelled draft', () => {
    const full = { ...props, canWrite: true, recentRecipients: [{ value: 'org-b', label: 'Beta' }] };
    const { rerender } = render(<ComposeModal isOpen {...full} supportAlias="help@example.test" />);
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect(screen.getByLabelText('Recipient organization')).toHaveValue('org-b');
    rerender(<ComposeModal isOpen={false} {...full} supportAlias="help@example.test" />);
    rerender(<ComposeModal isOpen {...full} supportAlias="help@example.test" />);
    expect(screen.getByLabelText('Recipient organization')).toHaveValue('help@example.test');
    // Untouched, so it closes without asking.
    cancel();
    expect(discardPrompt()).toBeNull();
  });

  it('does not send on the Enter that confirms an IME candidate', async () => {
    render(<ComposeModal isOpen {...props} supportAlias="support@example.test" />);
    const box = document.querySelector('textarea')!;
    fireEvent.change(box, { target: { value: 'こんに' } });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  });
});
