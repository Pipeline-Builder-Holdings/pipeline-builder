// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * UploadConfigTab's file picker accepts `.json` whatever its case: the picker's
 * `accept=".json"` already lets "PIPELINE.JSON" be chosen, and refusing it
 * afterwards as "not a JSON file" contradicted the picker.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen, fireEvent } from '@testing-library/react';

jest.mock('@/hooks/usePipelineIdentity', () => ({
  __esModule: true,
  usePipelineIdentity: () => ({ organization: 'acme', loading: false, error: null }),
}));

import UploadConfigTab from '@/components/pipeline/UploadConfigTab';

const SYNTH = { source: { type: 'github', options: { repo: 'acme/web' } }, plugin: { name: 'cdk-synth' } };

describe('UploadConfigTab — file extension', () => {
  it('takes an upper-case .JSON file', () => {
    render(<UploadConfigTab />);
    const file = new File([JSON.stringify({ project: 'web', synth: SYNTH })], 'PIPELINE.JSON', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText(/Click to upload props\.json/), { target: { files: [file] } });
    expect(screen.queryByText('Please upload a JSON file')).not.toBeInTheDocument();
    expect(screen.getByText('PIPELINE.JSON')).toBeInTheDocument();
  });

  it('still refuses a file that is not .json', () => {
    render(<UploadConfigTab />);
    const file = new File(['x'], 'pipeline.yaml', { type: 'text/yaml' });
    fireEvent.change(screen.getByLabelText(/Click to upload props\.json/), { target: { files: [file] } });
    expect(screen.getByText('Please upload a JSON file')).toBeInTheDocument();
  });
});
