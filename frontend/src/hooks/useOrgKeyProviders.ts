// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AI_KEY_PROVIDER_IDS } from '@pipeline-builder/api-core/ai-catalog';
import { useFetch } from '@/hooks/useFetch';
import { AI_PROVIDER_NAMES, orgKeyLabel } from '@/lib/ai-constants';
import api from '@/lib/api';

/** One provider the organization saved a key for. */
interface OrgKeyProvider {
  id: string;
  name: string;
  /** The saved Amazon Bedrock key's region. */
  region?: string;
  /** "Anthropic — Org key", "Amazon Bedrock — Org key · us-east-1". */
  label: string;
}

/** The organization's AI switch and its saved-key providers, as one read. */
interface OrgKeyProviders {
  /** False only when the config says AI is switched off. */
  enabled: boolean;
  /** False when the config could not be read (then `providers` is empty). */
  loaded: boolean;
  /** The saved-key providers, in catalog order. */
  providers: OrgKeyProvider[];
}

/** The display label of an org-key provider (matches the AI picker's). */
function orgKeyProviderLabel(id: string, region?: string): string {
  return `${AI_PROVIDER_NAMES[id] ?? id} — ${orgKeyLabel(region)}`;
}

/**
 * The providers the organization saved a key for (`GET /organization/ai-config`),
 * for features that run ONLY on an org key — report drafts. `data` is undefined
 * while loading.
 */
export function useOrgKeyProviders() {
  return useFetch<OrgKeyProviders>(async (signal) => {
    try {
      const cfg = (await api.getOrgAIConfig({ signal })).data;
      const statuses = cfg?.providers ?? {};
      // A team also runs on the keys it inherits from its parent organization.
      const inherited = cfg?.inherited?.providers ?? {};
      // The BYOK ids only: the Platform model is never an org key.
      const providers = AI_KEY_PROVIDER_IDS
        .filter((id) => statuses[id]?.configured || inherited[id])
        .map((id) => {
          const region = statuses[id]?.configured ? statuses[id]?.region : inherited[id]?.region;
          return { id, name: AI_PROVIDER_NAMES[id] ?? id, ...(region ? { region } : {}), label: orgKeyProviderLabel(id, region) };
        });
      return { enabled: cfg?.aiEnabled !== false, loaded: true, providers };
    } catch {
      return { enabled: true, loaded: false, providers: [] };
    }
  }, []);
}
