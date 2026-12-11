// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline editor's toolchain controls
 * (docs/organization-benefits.md, "Pipeline toolchain default"):
 *   - the "Toolchain" selector follows the org / platform default or pins an
 *     eligible release; yanked/deprecated are labelled and not newly
 *     selectable; an older pin says "behind default";
 *   - the form writes `props.toolchain.release` only when pinned, and reads it back;
 *   - a managed `cdk-synth` plugin reference has no version (or id) field.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { useState } from 'react';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import ToolchainReleaseSelector from '../src/components/pipeline/editors/ToolchainReleaseSelector';
import PluginOptionsEditor from '../src/components/pipeline/editors/PluginOptionsEditor';
import { propsToFormState } from '../src/types/props-parsing';
import { assembleBuilderProps } from '../src/types/props-assembly';
import { createEmptyPlugin, type FormPluginOptions } from '../src/types/form-types';
import type { ToolchainOrgDefaultView, ToolchainRelease } from '../src/types/toolchain';

const getToolchainOrgDefault = jest.fn<AnyFn>();
const getToolchainEligible = jest.fn<AnyFn>();
// Reassigned per case: the selector re-reads (and collapses) on an org switch, as the org card does.
let authUser = { organizationId: 'org-a' };
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: authUser })));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getToolchainOrgDefault: (...a: unknown[]) => getToolchainOrgDefault(...a),
    getToolchainEligible: (...a: unknown[]) => getToolchainEligible(...a),
  },
}));
// The plugin-name picker and its resolution warnings fetch the catalog; neither is under test here.
jest.mock('@/components/pipeline/editors/PluginNameCombobox', () => ({
  __esModule: true,
  default: ({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) => (
    <input aria-label={`${label} name`} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
jest.mock('@/components/pipeline/editors/PluginResolutionWarnings', () => ({ __esModule: true, PluginResolutionWarnings: () => null }));

const ok = (data: unknown) => Promise.resolve({ success: true, statusCode: 200, data });
const versions = { pipelineManager: '3.4.1', awsCdk: '2.200.0', cdkAssets: '3.1.0', node: '22.12.0' };
const release = (releaseVersion: string, over: Partial<ToolchainRelease> = {}): ToolchainRelease => ({
  releaseVersion, status: 'available', relation: 'older', toolchain: versions, releaseNotes: null,
  scan: { scannedAt: '2026-11-01T00:00:00Z', criticalFixable: 0, highFixable: 0, kev: 0 }, ...over,
});
const view = (over: Partial<ToolchainOrgDefaultView> = {}): ToolchainOrgDefaultView => ({
  effective: { releaseVersion: '1.4.2', resolvedVia: 'default' },
  orgDefault: null, inheritedFrom: null,
  canary: { member: false, releaseVersion: null, effective: false },
  platformDefault: '1.4.2',
  counts: { pipelines: 3, pinned: 0, behind: 0 },
  pinnedReleases: [],
  ...over,
});
const RELEASES = [
  release('1.5.0', { status: 'canary', relation: 'newer' }),
  release('1.4.2', { status: 'default', relation: 'current' }),
  release('1.4.1'),
  release('1.4.0', { status: 'deprecated' }),
  release('1.3.0', { status: 'yanked' }),
  release('1.2.0'),
];

beforeEach(() => {
  jest.clearAllMocks();
  authUser = { organizationId: 'org-a' };
  getToolchainOrgDefault.mockImplementation(() => ok(view()));
  getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', releases: RELEASES, retiredInUse: [] }));
});

function Harness({ initial = '', onValue, disabled }: { initial?: string; onValue?: (v: string) => void; disabled?: boolean }) {
  const [value, setValue] = useState(initial);
  return <ToolchainReleaseSelector value={value} disabled={disabled} onChange={(v) => { setValue(v); onValue?.(v); }} />;
}

const option = (name: RegExp) => screen.getByRole('option', { name });
const optionNames = () => within(screen.getByTestId('toolchain-selector')).getAllByRole('option').map((o) => o.textContent);
const showOlder = async (n: number) => fireEvent.click(await screen.findByRole('button', { name: `Show ${n} older release${n === 1 ? '' : 's'}` }));

describe('ToolchainReleaseSelector', () => {
  it('offers "Platform default (currently X)" when the org has no default, then the releases', async () => {
    render(<Harness />);
    expect(await screen.findByRole('option', { name: 'Platform default (currently 1.4.2)' })).toBeInTheDocument();
    await showOlder(2);
    expect(option(/^1\.5\.0 \(Canary, newer\)/)).toBeEnabled();
    expect(option(/^1\.4\.1 \(Available, older\)/)).toBeEnabled();
  });

  it('offers "Org default (currently X)" when the org set one', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.4.1', setBy: 'u', setAt: 'x', reason: null },
    })));
    render(<Harness />);
    expect(await screen.findByRole('option', { name: 'Org default (currently 1.4.1)' })).toBeInTheDocument();
  });

  it('yanked and deprecated releases nobody uses are not offered at all', async () => {
    render(<Harness />);
    await showOlder(2);
    expect(screen.queryByRole('option', { name: /^1\.3\.0/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /^1\.4\.0/ })).not.toBeInTheDocument();
  });

  it('a retired release another pipeline pins (retiredInUse) is listed, labelled, and not newly selectable', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({ pinnedReleases: [{ releaseVersion: '1.1.5', pipelines: 1 }] })));
    getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', releases: RELEASES, retiredInUse: [release('1.1.5', { status: 'yanked' })] }));
    render(<Harness />);
    expect(await screen.findByRole('option', { name: /^1\.1\.5 \(Yanked/ })).toBeDisabled();
  });

  it('this pipeline\'s pin on a deprecated release (retiredInUse) is labelled, not "no longer offered", and warned about', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({ pinnedReleases: [{ releaseVersion: '1.1.5', pipelines: 1 }] })));
    getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', releases: RELEASES, retiredInUse: [release('1.1.5', { status: 'deprecated' })] }));
    render(<Harness initial="1.1.5" />);
    expect(await screen.findByRole('option', { name: /^1\.1\.5 \(Deprecated/ })).toBeEnabled();
    expect(screen.queryByRole('option', { name: /no longer offered/ })).not.toBeInTheDocument();
    expect(screen.getByText(/1\.1\.5 is deprecated/i)).toBeInTheDocument();
  });

  describe('only the releases that matter, up front', () => {
    it('is collapsed by default: the default, then the platform default; the rest behind a closed toggle', async () => {
      render(<Harness />);
      await screen.findByRole('option', { name: /^1\.4\.2/ });
      expect(optionNames()).toEqual(['Platform default (currently 1.4.2)', '1.5.0 (Canary, newer)', '1.4.2 (Platform default)']);
      const toggle = screen.getByRole('button', { name: 'Show 2 older releases' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).toBeEnabled();
      expect(toggle.querySelector('svg')).toHaveAttribute('aria-hidden');
    });

    it('a disabled selector disables its toggle too', async () => {
      render(<Harness disabled />);
      expect(await screen.findByRole('button', { name: 'Show 2 older releases' })).toBeDisabled();
    });

    it('announces the options it adds and takes away (politely)', async () => {
      render(<Harness />);
      const status = await screen.findByRole('status');
      expect(status).toHaveAttribute('aria-live', 'polite');
      expect(status).toBeEmptyDOMElement();
      await showOlder(2);
      expect(status).toHaveTextContent('2 older releases added to the list');
      fireEvent.click(screen.getByRole('button', { name: /hide older releases/i }));
      expect(status).toHaveTextContent('Older releases removed from the list');
    });

    it('re-reads on an organization switch and starts collapsed again', async () => {
      const { rerender } = render(<Harness />);
      await showOlder(2);
      expect(getToolchainEligible).toHaveBeenCalledTimes(1);
      authUser = { organizationId: 'org-b' };
      rerender(<Harness />);
      await waitFor(() => expect(getToolchainEligible).toHaveBeenCalledTimes(2));
      expect(await screen.findByRole('button', { name: 'Show 2 older releases' })).toHaveAttribute('aria-expanded', 'false');
    });

    it('the toggle offers the older releases and takes them away again; it controls the select', async () => {
      render(<Harness />);
      await showOlder(2);
      const toggle = screen.getByRole('button', { name: /hide older releases/i });
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(toggle).toHaveAttribute('aria-controls', within(screen.getByTestId('toolchain-selector')).getByRole('combobox').id);
      expect(optionNames()).toEqual([
        'Platform default (currently 1.4.2)', '1.5.0 (Canary, newer)', '1.4.2 (Platform default)', '1.4.1 (Available, older)', '1.2.0 (Available, older)',
      ]);
      fireEvent.click(toggle);
      expect(optionNames()).toHaveLength(3);
    });

    it('shows the org default, the org\'s pins and this pipeline\'s pin up front, tagged', async () => {
      getToolchainOrgDefault.mockImplementation(() => ok(view({
        effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' },
        orgDefault: { releaseVersion: '1.4.1', setBy: 'u', setAt: 'x', reason: null },
        pinnedReleases: [{ releaseVersion: '1.5.0', pipelines: 2 }],
      })));
      getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', retiredInUse: [], releases: [...RELEASES, release('1.1.0')] }));
      render(<Harness initial="1.1.0" />);
      await screen.findByRole('option', { name: /^1\.1\.0 \(/ });
      expect(optionNames()).toEqual([
        'Org default (currently 1.4.1)', '1.5.0 (Canary, newer, pinned by 2)', '1.4.2 (Platform default)', '1.4.1 (Available, older, org default)', '1.1.0 (Available, older)',
      ]);
      expect(screen.getByRole('button', { name: 'Show 1 older release' })).toBeInTheDocument();
    });

    it('tags the default a team inherits', async () => {
      getToolchainOrgDefault.mockImplementation(() => ok(view({ effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' }, inheritedFrom: 'root-1' })));
      render(<Harness />);
      expect(await screen.findByRole('option', { name: '1.4.1 (Available, older, inherited default)' })).toBeInTheDocument();
    });
  });

  describe('the pinned release\'s scan', () => {
    const scan = (highFixable: number, criticalFixable = 0) => ({ scannedAt: '2026-11-01T00:00:00Z', criticalFixable, highFixable, kev: 0 });
    const withScans = (pinScan: ReturnType<typeof scan>) => getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', retiredInUse: [], releases: [
      release('1.4.2', { status: 'default', relation: 'current', scan: scan(54) }),
      release('1.4.1', { scan: pinScan }),
    ] }));

    it('is left out when it matches the platform default\'s', async () => {
      withScans(scan(54));
      render(<Harness initial="1.4.1" />);
      expect(await screen.findByTestId('toolchain-pin-details')).toHaveTextContent(/aws-cdk 2\.200\.0/);
      expect(screen.getByTestId('toolchain-pin-details')).not.toHaveTextContent(/scan:/i);
    });

    it('is shown when it differs, without a mark when it is better', async () => {
      withScans(scan(12));
      render(<Harness initial="1.4.1" />);
      expect(await screen.findByTestId('toolchain-pin-details')).toHaveTextContent('Scan: 12 fixable high');
      expect(screen.queryByText(/more vulnerabilities than the default/i)).not.toBeInTheDocument();
    });

    it('is marked when the pin has more vulnerabilities than the default', async () => {
      withScans(scan(54, 1));
      render(<Harness initial="1.4.1" />);
      expect(await screen.findByTestId('toolchain-pin-details')).toHaveTextContent('Scan: 1 fixable critical, 54 fixable high');
      expect(screen.getByTestId('toolchain-pin-worse')).toHaveTextContent('More vulnerabilities than the default');
    });
  });

  it('keeps an existing pin on a yanked release selectable (and warns)', async () => {
    render(<Harness initial="1.3.0" />);
    await screen.findByRole('option', { name: /^Platform default/ });
    expect(option(/^1\.3\.0 \(Yanked/)).toBeEnabled();
    expect(screen.getByText(/1\.3\.0 was yanked/i)).toBeInTheDocument();
  });

  it('a pin older than the default shows "behind default"; a current one does not', async () => {
    const { unmount } = render(<Harness initial="1.4.1" />);
    expect(await screen.findByTestId('toolchain-behind')).toHaveTextContent('Behind default: unpinned pipelines run 1.4.2.');
    unmount();
    render(<Harness initial="1.5.0" />);
    await screen.findByRole('option', { name: /^Platform default/ });
    expect(screen.queryByTestId('toolchain-behind')).not.toBeInTheDocument();
  });

  it('choosing a release reports it; choosing the default reports ""', async () => {
    const onValue = jest.fn<(v: string) => void>();
    render(<Harness onValue={onValue} />);
    const select = within(screen.getByTestId('toolchain-selector')).getByRole('combobox');
    await showOlder(2);
    fireEvent.change(select, { target: { value: '1.4.1' } });
    expect(onValue).toHaveBeenLastCalledWith('1.4.1');
    fireEvent.change(select, { target: { value: '' } });
    expect(onValue).toHaveBeenLastCalledWith('');
  });
});

describe('props.toolchain.release round-trip', () => {
  const base = {
    project: 'p', organization: 'o',
    synth: { source: { type: 'github', options: { repo: 'a/b', branch: 'main' } }, plugin: { name: 'cdk-synth' } },
  };

  it('reads a pin into the form and writes it back', () => {
    const state = propsToFormState({ ...base, toolchain: { release: '1.4.1' } });
    expect(state.toolchainRelease).toBe('1.4.1');
    const { props } = assembleBuilderProps(state, { skipValidation: true });
    expect(props?.toolchain).toEqual({ release: '1.4.1' });
  });

  it('OMITS toolchain when following the default', () => {
    const state = propsToFormState(base);
    expect(state.toolchainRelease).toBe('');
    const { props } = assembleBuilderProps(state, { skipValidation: true });
    expect(props).not.toHaveProperty('toolchain');
  });
});

describe('PluginOptionsEditor and the managed cdk-synth', () => {
  function Editor({ initial }: { initial: FormPluginOptions }) {
    const [value, setValue] = useState(initial);
    return <PluginOptionsEditor value={value} onChange={setValue} />;
  }

  it('a managed cdk-synth has no version or id field', () => {
    render(<Editor initial={{ ...createEmptyPlugin(), name: 'cdk-synth' }} />);
    expect(screen.queryByLabelText('Version')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Plugin ID')).not.toBeInTheDocument();
    expect(screen.getByTestId('managed-toolchain-note')).toHaveTextContent(/toolchain release/i);
  });

  it('a managed name given through filter.name is treated the same', () => {
    const p = createEmptyPlugin();
    render(<Editor initial={{ ...p, name: 'BuildSynth', filter: { ...p.filter, name: 'cdk-synth' } }} />);
    expect(screen.queryByLabelText('Version')).not.toBeInTheDocument();
  });

  it('any other plugin keeps its version field', () => {
    render(<Editor initial={{ ...createEmptyPlugin(), name: 'nodejs-build' }} />);
    expect(screen.getByLabelText('Version')).toBeInTheDocument();
    expect(screen.queryByTestId('managed-toolchain-note')).not.toBeInTheDocument();
  });
});
