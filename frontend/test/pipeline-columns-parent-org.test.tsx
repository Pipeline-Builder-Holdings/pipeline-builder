// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A team sees its parent org's `public` pipelines in its list. They are not
 * the team's to deploy or edit, so the row says where it came from ("Parent
 * org") beside the name, and the actions cell reads "Read-only". No other
 * org's pipeline reaches the list (system-org pipelines are no catalog).
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, renderHook, screen } from '@testing-library/react';
import { usePipelineColumns } from '../src/components/pipeline/usePipelineColumns';
import type { PipelineSummary } from '../src/lib/api/domains/pipelines';

const row = (orgId: string, name: string): PipelineSummary => ({
  id: `${name}-id`, orgId, project: name, organization: 'acme', pipelineName: name, keywords: [],
  visibility: 'public', isActive: true, isDefault: true, createdBy: 'u', createdAt: '', updatedBy: 'u', updatedAt: '',
});

function nameCell(p: PipelineSummary, parentOrgId?: string) {
  const { result } = renderHook(() => usePipelineColumns({
    selectable: false, selectedIds: new Set(), onToggleSelect: jest.fn(),
    canWriteRow: (r) => r.orgId === 'team-1', onEdit: jest.fn(), onDelete: jest.fn(), parentOrgId,
  }));
  const name = result.current.find((c) => c.id === 'name')!;
  const actions = result.current.find((c) => c.id === 'actions')!;
  render(<div>{name.render(p, 0)}{actions.render(p, 0)}</div>);
}

describe('pipeline list: parent-org rows', () => {
  it('badges a parent-org pipeline and leaves it read-only', () => {
    nameCell(row('parent-1', 'shared-web'), 'parent-1');
    expect(screen.getByText('Parent org')).toBeTruthy();
    expect(screen.getByText('Read-only')).toBeTruthy();
  });

  it('does not badge the team\'s own pipeline', () => {
    nameCell(row('team-1', 'own-web'), 'parent-1');
    expect(screen.queryByText('Parent org')).toBeNull();
    expect(screen.getByText('Edit')).toBeTruthy();
  });

  it('does not badge another org\'s row for a viewer with no parent (a superadmin\'s wide view)', () => {
    nameCell(row('other-org', 'their-web'));
    expect(screen.queryByText('Parent org')).toBeNull();
  });
});
