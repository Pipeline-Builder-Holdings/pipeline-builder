// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Dark mode toggle hook with localStorage persistence.
 * On mount, reads the stored theme choice from localStorage, falling back to
 * the OS-level `prefers-color-scheme` media query when none is stored.
 */
import { useState, useEffect } from 'react';
import { THEME_STORAGE_KEY } from '@/lib/constants';

/** Read initial dark mode preference synchronously to prevent flash of wrong theme. */
export function getInitialDark(): boolean {
  if (typeof window === 'undefined') return false;
  let stored: string | null = null;
  // Blocked site data makes the accessor itself throw; that must not take the
  // first render down with it.
  try { stored = localStorage.getItem(THEME_STORAGE_KEY); } catch { /* storage unavailable */ }
  if (stored === 'dark') return true;
  if (stored === 'light') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/**
 * Manages dark mode state and toggles the `dark` class on `<html>`.
 * Persists the user's CHOICE to localStorage under the "theme" key — only when
 * they toggle. A viewer who never chose keeps following the OS: writing the
 * resolved value on mount pinned whatever the OS said on the first visit.
 *
 * @returns Current dark mode state and a toggle callback
 */
export function useDarkMode() {
  const [isDark, setIsDark] = useState(getInitialDark);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  const toggle = () => {
    const next = !isDark;
    try { localStorage.setItem(THEME_STORAGE_KEY, next ? 'dark' : 'light'); } catch { /* localStorage may be unavailable */ }
    setIsDark(next);
  };

  return { isDark, toggle };
}
