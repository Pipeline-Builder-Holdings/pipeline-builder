// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, jest } from '@jest/globals';

import { SamlMetadataImport } from '@/components/sso/SamlMetadataImport';

jest.mock('@/lib/api', () => ({ __esModule: true, default: { importIdpMetadata: jest.fn() } }));

/** A chosen file, reduced to the one method the form reads it with. */
const fileReading = (text: () => Promise<string>) => Object.assign(new File([], 'metadata.xml'), { text });

function choose(file: File): HTMLInputElement {
  const input = screen.getByLabelText<HTMLInputElement>('Upload metadata file');
  // jsdom computes `value` from its own file list; stand in for the browser's fake path.
  Object.defineProperty(input, 'value', { value: 'C:\\fakepath\\metadata.xml', writable: true, configurable: true });
  fireEvent.change(input, { target: { files: [file] } });
  return input;
}

describe('SamlMetadataImport file upload', () => {
  it('says so when the chosen file cannot be read', async () => {
    render(<SamlMetadataImport orgId="org-1" onImported={() => undefined} />);
    fireEvent.click(screen.getByText('Paste / upload'));
    choose(fileReading(() => Promise.reject(new Error('gone'))));
    expect(await screen.findByText(/could not be read/i)).toBeTruthy();
  });

  it('lets the same file be chosen again after it was corrected', async () => {
    render(<SamlMetadataImport orgId="org-1" onImported={() => undefined} />);
    fireEvent.click(screen.getByText('Paste / upload'));
    const input = choose(fileReading(() => Promise.resolve('<a/>')));
    await waitFor(() => expect(screen.getByLabelText<HTMLTextAreaElement>('Metadata XML').value).toBe('<a/>'));
    // A browser fires no change event for a file that is still selected.
    expect(input.value).toBe('');
  });
});
