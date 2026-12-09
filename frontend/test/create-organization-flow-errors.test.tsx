// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The sysadmin create-organization modal:
 *   - a refused create is ANNOUNCED (role="alert"), not a silent red paragraph
 *     a screen-reader user never hears about;
 *   - while the create is in flight the dialog cannot be dismissed (X /
 *     Escape), so the result is not lost from under it.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent } from '@testing-library/react';
import { CreateOrganizationFlow } from '../src/components/organizations/CreateOrganizationFlow';

const createOrganization = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listOrganizations: () => Promise.resolve({ success: true, data: { organizations: [] } }),
    createOrganization: (...a: unknown[]) => createOrganization(...a),
  },
}));
jest.mock('@/lib/api-cache', () => ({ __esModule: true, invalidate: { organizations: () => undefined } }));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/onboarding/OrgSetupStep', () => ({ __esModule: true, OrgSetupStep: () => null }));

beforeEach(() => { jest.clearAllMocks(); });

function typeName(value: string) {
  fireEvent.change(screen.getByPlaceholderText('e.g. acme-platform'), { target: { value } });
}

describe('CreateOrganizationFlow errors and busy state', () => {
  it('announces a refused create', async () => {
    createOrganization.mockRejectedValue(new Error('An organization with that name already exists'));
    render(<CreateOrganizationFlow open onClose={jest.fn<AnyFn>()} onCreated={jest.fn<AnyFn>()} />);
    typeName('acme');
    fireEvent.click(screen.getByRole('button', { name: 'Create Organization' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('An organization with that name already exists');
  });

  it('cannot be dismissed while the create is in flight', async () => {
    createOrganization.mockImplementation(() => new Promise(() => undefined));
    const onClose = jest.fn<AnyFn>();
    render(<CreateOrganizationFlow open onClose={onClose} onCreated={jest.fn<AnyFn>()} />);
    typeName('acme');
    fireEvent.click(screen.getByRole('button', { name: 'Create Organization' }));
    await screen.findByRole('button', { name: /close dialog/i });

    expect(screen.getByRole('button', { name: /close dialog/i })).toBeDisabled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
