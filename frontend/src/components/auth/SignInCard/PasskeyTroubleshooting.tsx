// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useId, useState } from 'react';
import { HelpSectionCard } from '@/components/help/HelpSection';
import type { HelpSection } from '@/lib/help/types';

/** The generated help section (docs/authentication.md `## Passkey sign-in troubleshooting`). */
const SECTION_ID = 'passkey-sign-in-troubleshooting';

/**
 * "Passkey troubleshooting", offered next to a passkey sign-in error.
 *
 * The in-app help centre needs a session, and the person reading this has none,
 * so the section is shown in place: a disclosure button that loads the
 * generated help topic on first open and renders its troubleshooting section.
 */
export function PasskeyTroubleshooting() {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<HelpSection | null>(null);

  useEffect(() => {
    if (!open || section) return;
    let current = true;
    void import('@/lib/help/generated/authentication').then(({ authenticationTopic }) => {
      const found = authenticationTopic.sections.find((s) => s.id === SECTION_ID);
      if (current && found) setSection(found);
    });
    return () => { current = false; };
  }, [open, section]);

  return (
    <div className="mb-3 -mt-1">
      <button
        type="button"
        className="text-link text-xs"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        Passkey troubleshooting
      </button>
      <div id={panelId} hidden={!open} className="mt-2 rounded-md border border-[var(--pb-border)] p-3">
        {open && (section ? <HelpSectionCard title={section.title} blocks={section.blocks} /> : <p className="text-xs text-fg-muted">Loading…</p>)}
      </div>
    </div>
  );
}
