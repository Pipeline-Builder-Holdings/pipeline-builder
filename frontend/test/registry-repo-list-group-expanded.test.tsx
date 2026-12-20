// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A namespace header in the registry's repository list collapses and expands
 * its repos — a screen reader must hear which state it is in.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen } from '@testing-library/react';
import { RepositoryList } from '../src/components/registry/RepositoryList';
import type { RegistryRepoGroup } from '@/types';

const groups = [{ namespace: 'system', repos: [{ name: 'system/app' }] }] as unknown as RegistryRepoGroup[];

describe('RepositoryList namespace header', () => {
  it('reports its expanded state and flips it on toggle', () => {
    render(
      <RepositoryList
        groups={groups} selectedRepo={null} loading={false} error={null} hasMore={false}
        filter="" onFilterChange={jest.fn<AnyFn>()} onSelect={jest.fn<AnyFn>()} onLoadMore={jest.fn<AnyFn>()}
        onRefresh={jest.fn<AnyFn>()} onDelete={jest.fn<AnyFn>()} canPurge={false}
      />,
    );
    const header = screen.getByRole('button', { name: /system \(1\)/ });
    expect(header).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'system/app' })).not.toBeInTheDocument();
  });
});

describe('RepositoryList delete', () => {
  it('is offered on an org repository, never on an append-only public/ one', () => {
    const mixed = [
      { namespace: 'org-a', repos: [{ name: 'org-a/app' }] },
      { namespace: 'public', repos: [{ name: 'public/acme/lint' }] },
    ] as unknown as RegistryRepoGroup[];
    render(
      <RepositoryList
        groups={mixed} selectedRepo={null} loading={false} error={null} hasMore={false}
        filter="" onFilterChange={jest.fn<AnyFn>()} onSelect={jest.fn<AnyFn>()} onLoadMore={jest.fn<AnyFn>()}
        onRefresh={jest.fn<AnyFn>()} onDelete={jest.fn<AnyFn>()} canPurge
      />,
    );
    expect(screen.getByRole('button', { name: 'Delete repository org-a/app' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete repository public/acme/lint' })).toBeNull();
  });
});
