// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A build queued from the Wizard (or AI) tab streams its progress through an SSE
 * subscription owned by that tab. Switching tabs or cancelling the modal while it
 * builds unmounts the tab, so the build's completion is never seen and the plugin
 * list is never refreshed — the modal locks both while ANY tab builds, not only
 * the Upload tab. A failed wizard build offers a way back to the form.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CreatePluginModal from '../src/components/plugin/CreatePluginModal';
import WizardPluginTab from '../src/components/plugin/WizardPluginTab';

const deployGeneratedPlugin = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    deployGeneratedPlugin: (...a: unknown[]) => deployGeneratedPlugin(...a),
    // The Catalog details step inspects a picked archive.
    inspectPlugin: () => Promise.resolve({ plugin: { name: 'my-plugin', version: '1.0.0' }, fields: [] }),
  },
}));

let buildStatus: 'idle' | 'building' | 'completed' | 'failed' = 'building';
// The wizard's edit picker reads the viewer to offer only editable versions.
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { id: 'u1', isSuperAdmin: false } })));
jest.mock('@/hooks/useBuildStatus', () => ({
  useBuildStatus: (requestId: string | null) => (requestId
    ? { status: buildStatus, events: [{ type: buildStatus === 'failed' ? 'ERROR' : 'INFO', message: 'step 1' }], lastEvent: { type: 'ERROR', message: 'docker build failed' } }
    : { status: 'idle', events: [], lastEvent: null }),
}));
jest.mock('../src/components/plugin/AIPluginBuilderTab', () => ({ __esModule: true, default: () => null }));

async function queueWizardBuild() {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'my-lint' } });
  fireEvent.change(screen.getByLabelText('Run commands'), { target: { value: 'npm run lint' } });
  fireEvent.click(screen.getByRole('button', { name: /Create plugin/ }));
  await waitFor(() => expect(deployGeneratedPlugin).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  jest.clearAllMocks();
  buildStatus = 'building';
  deployGeneratedPlugin.mockResolvedValue({ success: true, statusCode: 202, data: { requestId: 'req-1' } });
});

describe('CreatePluginModal — a build from the Wizard tab', () => {
  it('locks the tabs and Cancel while the wizard build runs', async () => {
    const onClose = jest.fn<AnyFn>();
    render(<CreatePluginModal canPublish={false} initialTab="wizard" onClose={onClose} onCreated={jest.fn<AnyFn>()} />);
    await queueWizardBuild();
    await screen.findByText('step 1');

    for (const name of ['AI Builder', 'Upload']) {
      fireEvent.click(screen.getByRole('tab', { name }));
    }
    // Still on the wizard's build log: the switch was refused.
    expect(screen.getByText('step 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('ignores Escape and the X while the wizard build runs (closing would drop the build)', async () => {
    const onClose = jest.fn<AnyFn>();
    render(<CreatePluginModal canPublish={false} initialTab="wizard" onClose={onClose} onCreated={jest.fn<AnyFn>()} />);
    await queueWizardBuild();
    await screen.findByText('step 1');

    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeDisabled();
  });
});

describe('WizardPluginTab — a failed build', () => {
  it('offers a way back to the form, keeping what was entered', async () => {
    buildStatus = 'failed';
    render(<WizardPluginTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    await queueWizardBuild();
    await screen.findByText('step 1');

    fireEvent.click(screen.getByRole('button', { name: /Back to the form/ }));
    expect(screen.getByLabelText('Name')).toHaveValue('my-lint');
    expect(screen.getByRole('button', { name: /Create plugin/ })).not.toBeDisabled();
  });

  it('marks the active mode on the mode toggle', () => {
    render(<WizardPluginTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    expect(screen.getByRole('button', { name: 'Create new' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Edit existing' })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('CreatePluginModal — upload drop zone', () => {
  it('takes a dropped archive like a picked one (the zone says "or drag and drop")', async () => {
    render(<CreatePluginModal canPublish={false} initialTab="upload" onClose={jest.fn<AnyFn>()} onCreated={jest.fn<AnyFn>()} />);
    const zone = screen.getByRole('group', { name: /Plugin file/ });
    const file = new File(['x'], 'my-plugin.zip', { type: 'application/zip' });
    fireEvent.drop(zone, { dataTransfer: { files: [file] } });
    expect(screen.getByText('my-plugin.zip')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/Reading package/)).not.toBeInTheDocument());
  });

  it('refuses a dropped file that is not an archive', () => {
    render(<CreatePluginModal canPublish={false} initialTab="upload" onClose={jest.fn<AnyFn>()} onCreated={jest.fn<AnyFn>()} />);
    const zone = screen.getByRole('group', { name: /Plugin file/ });
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] } });
    expect(screen.getByText('Please select a .zip or .tar.gz file')).toBeInTheDocument();
  });
});

// POST /plugins/deploy-generated refuses more than PLUGIN_KEYWORDS_MAX keywords
// (or one over PLUGIN_KEYWORD_MAX_LENGTH) and a description over
// PLUGIN_DESCRIPTION_MAX: the wizard says so instead of sending them.
describe('WizardPluginTab — catalog bounds', () => {
  it('refuses over-cap keywords before deploying, and caps the description field', async () => {
    render(<WizardPluginTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    expect(screen.getByLabelText('Description')).toHaveAttribute('maxLength', '2000');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'my-lint' } });
    fireEvent.change(screen.getByLabelText('Run commands'), { target: { value: 'npm run lint' } });
    fireEvent.change(screen.getByLabelText('Keywords'), { target: { value: Array.from({ length: 11 }, (_, i) => `k${i}`).join(', ') } });
    fireEvent.click(screen.getByRole('button', { name: /Create plugin/ }));
    expect(await screen.findByText(/at most 10 keywords/i)).toBeInTheDocument();
    expect(deployGeneratedPlugin).not.toHaveBeenCalled();
  });
});
