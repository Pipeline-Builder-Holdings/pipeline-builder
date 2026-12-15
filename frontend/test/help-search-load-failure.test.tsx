// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * When the help corpus fails to load, both help surfaces must say so and offer
 * a Retry — never sit on skeletons forever. The Ask drawer's topics view is the
 * last help surface when the assistant is off, so it matters most there.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { BookOpen } from 'lucide-react';

const loadHelpGroups = jest.fn<AnyFn>();
jest.mock('@/lib/help', () => ({
  __esModule: true,
  loadHelpGroups: (...a: unknown[]) => loadHelpGroups(...a),
}));
jest.mock('@/lib/api', () => ({ __esModule: true, default: { sendAskFeedback: jest.fn() } }));
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
const mockRouter = { isReady: true, pathname: '/dashboard/help', asPath: '/dashboard/help', query: {} as Record<string, string>, push: jest.fn<AnyFn>(), replace: jest.fn<AnyFn>(), events: { on: jest.fn<AnyFn>(), off: jest.fn<AnyFn>() } };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());

import { useHelpSearch } from '../src/lib/help/use-help-search';
import { AskHelpTopics } from '../src/components/ask/AskHelpTopics';
import HelpPage from '../pages/dashboard/help';

const GROUPS = [{
  category: 'Getting started',
  topics: [{ id: 'first-pipeline', title: 'Create your first pipeline', description: 'x', icon: BookOpen, sections: [] }],
}];

beforeEach(() => {
  loadHelpGroups.mockReset();
  loadHelpGroups.mockRejectedValueOnce(new Error('Loading chunk 42 failed.')).mockResolvedValue(GROUPS);
});

describe('useHelpSearch — corpus load failure', () => {
  it('exposes the error, and retry() loads again', async () => {
    const { result } = renderHook(() => useHelpSearch(''));
    await waitFor(() => expect(result.current.error?.message).toBe('Loading chunk 42 failed.'));
    expect(result.current.groups).toBeNull();

    act(() => result.current.retry());
    await waitFor(() => expect(result.current.groups).toEqual(GROUPS));
    expect(result.current.error).toBeNull();
    expect(loadHelpGroups).toHaveBeenCalledTimes(2);
  });
});

describe('AskHelpTopics — corpus load failure', () => {
  it('shows a Retry instead of skeletons, and the retry renders the topics', async () => {
    render(<AskHelpTopics onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByText("Couldn't load help topics")).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Create your first pipeline')).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load help topics")).not.toBeInTheDocument();
  });
});

describe('Help page — corpus load failure', () => {
  it('shows a Retry instead of skeletons, and the retry renders the categories', async () => {
    render(<HelpPage />);
    expect(await screen.findByText("Couldn't load help topics")).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Create your first pipeline')).toBeInTheDocument();
  });
});
