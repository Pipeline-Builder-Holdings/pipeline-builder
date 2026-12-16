// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_PROVIDER_CATALOG, BEDROCK_BYOK_REGIONS, bedrockKeyProblem, bedrockModelRegions, isPlatformProviderId,
} from '@pipeline-builder/api-core/ai-catalog';
import {
  type AIProviderInfo,
  type AIProvidersResponseData,
  type PlatformDefault,
  type PlatformModelWindow,
  PLATFORM_MODEL_NAME,
  acceptsApiKey,
  isBedrockByok,
} from '@/lib/ai-constants';
import api from '@/lib/api';
import { useFetch } from '@/hooks/useFetch';
import { DAY_MS } from '@/lib/relative-time';

const NO_PROVIDERS: AIProviderInfo[] = [];
const NO_REGIONS: readonly string[] = [];

/** What a request sends besides provider and model: the user's own key, and its Bedrock region. */
export interface AIRequestCredentials {
  apiKey?: string;
  /** The AWS region of a BYOK Amazon Bedrock key (the body field `providerRegion`). */
  providerRegion?: string;
}

/** Return type of the {@link useAIProviders} hook. */
export interface UseAIProvidersResult {
  /** The picker's entries: the available Platform model, then the org-key providers, then the rest. */
  providers: AIProviderInfo[];
  /** Whether the FIRST provider read is still in flight (a refresh keeps the picker on screen). */
  loading: boolean;
  /** Error message if provider fetch failed, or null. */
  error: string | null;
  /** Currently selected provider ID; '' while nothing is chosen. */
  selectedProvider: string;
  /** Currently selected model ID. */
  selectedModel: string;
  /** The user picks a provider (also resets the model to its first). */
  setSelectedProvider: (id: string) => void;
  /** Update the selected model. */
  setSelectedModel: (id: string) => void;
  /** Models available for the currently selected provider. */
  currentModels: AIProviderInfo['models'];
  /** Source of the currently selected provider (`platform`, `org` or `none`). */
  currentSource: AIProviderInfo['source'] | undefined;
  /** The user's own API key for the selected provider. */
  customApiKey: string;
  /** Update the custom API key. */
  setCustomApiKey: (key: string) => void;
  /** Whether the API key field is expanded. */
  showKeyOverride: boolean;
  /** Toggle the API key field. */
  setShowKeyOverride: (show: boolean) => void;
  /** The AWS region of a typed Amazon Bedrock key. */
  providerRegion: string;
  setProviderRegion: (region: string) => void;
  /** The regions the selected Amazon Bedrock model is offered in (empty for any other provider). */
  regionOptions: readonly string[];
  /**
   * Why there is no Platform model default right now — the window's message
   * outside it, or that the platform has no model of its own — or null while
   * the Platform model is the default.
   */
  platformNotice: string | null;
  /** What is still missing before a request can be sent, as a sentence; null when {@link ready}. */
  missing: string | null;
  /** Provider, model and key (plus a region for Amazon Bedrock) are complete. */
  ready: boolean;
  /** The key (and Bedrock region) a request forwards; empty for the Platform model or an org-saved key. */
  credentials: AIRequestCredentials;
  /**
   * True when the organization's administrators switched AI features off
   * (`aiEnabled: false` on the org AI config). Every AI entry point then refuses
   * with `AI_DISABLED`, so callers show a locked state instead of a picker and
   * a button that can only fail.
   */
  aiDisabled: boolean;
  /** Re-read the providers (the picker's Retry after a failed or partial read). */
  refetch: () => void;
}

type ProvidersResponse = { data?: Partial<AIProvidersResponseData> | null };

/** How a picker chooses its default. */
export interface AIProviderPickerOptions {
  /**
   * Prefer the organization's saved key over the Platform model: the create
   * pickers (From prompt, Git URL, the plugin AI Builder) preselect the first
   * provider, in catalog order, the organization (or its parent) saved a key
   * for, and list the saved keys first. Without a saved key the Platform model
   * stays the default. Ask leaves this off.
   */
  preferOrgKey?: boolean;
}

/** The Platform model a providers response lists (only the chosen backend is registered), if any. */
function platformProviderOf(res: ProvidersResponse | null): AIProvidersResponseData['providers'][number] | undefined {
  return (res?.data?.providers ?? []).find((p) => isPlatformProviderId(p.id));
}

/**
 * The single "Platform model" entry, or null when this service lists none or the
 * Platform model is disabled. Outside its window it is listed but unavailable,
 * with the window's message.
 */
function platformEntry(server: ProvidersResponse | null): AIProviderInfo | null {
  const window = server?.data?.window;
  const listed = platformProviderOf(server);
  if (!listed || window?.state === 'disabled') return null;
  const base = { name: PLATFORM_MODEL_NAME, source: 'platform' as const };
  if (window?.state === 'closed') {
    return { ...base, id: listed.id, models: listed.models, unavailable: window.message || 'The platform model is off right now.' };
  }
  return { ...base, id: listed.id, models: listed.models };
}

type OrgAIConfigResponse = Awaited<ReturnType<typeof api.getOrgAIConfig>>;

/**
 * The picker's entries: the single "Platform model" entry first
 * while it can serve (see {@link platformEntry}), then the BYOK providers the
 * organization saved a key for (`org`, with the saved Bedrock region), then the
 * other BYOK providers (`none`: the user's own key) — each group in CATALOG
 * order (Anthropic, OpenAI, Google, xAI, Amazon Bedrock). An unavailable
 * Platform model is listed after the org-key providers. Each source is `null`
 * when its request failed. The Platform model and BYOK Amazon Bedrock are
 * different providers and are never merged.
 */
export function mergeAIProviders(
  server: ProvidersResponse | null,
  org: OrgAIConfigResponse | null,
  options: AIProviderPickerOptions = {},
): AIProviderInfo[] {
  const statuses = org?.data?.providers ?? {};
  // A team also calls on the keys it inherits from its parent organization.
  const inherited = org?.data?.inherited?.providers ?? {};
  const byok: AIProviderInfo[] = Object.values(AI_PROVIDER_CATALOG).map(({ id, name, models }) => {
    const status = statuses[id]?.configured ? statuses[id] : inherited[id] ? { configured: true, region: inherited[id].region } : undefined;
    if (!status?.configured) return { id, name, source: 'none' as const, models };
    return { id, name, source: 'org' as const, models, ...(status.region ? { orgRegion: status.region } : {}) };
  });
  // The Platform model first while it can serve; then the providers the org saved
  // a key for; then the rest (an unavailable Platform model sits between them).
  const saved = byok.filter((p) => p.source === 'org');
  const rest = byok.filter((p) => p.source !== 'org');
  const entry = platformEntry(server);
  if (!entry) return [...saved, ...rest];
  return entry.unavailable || (options.preferOrgKey && saved.length > 0)
    ? [...saved, entry, ...rest]
    : [entry, ...saved, ...rest];
}

/**
 * The provider to preselect. With `preferOrgKey`, the first provider the
 * organization saved a key for (catalog order) that has a model it can use.
 * Otherwise, or with no saved key: the Platform model while it is THE default
 * (`default` on `GET …/providers` is non-null and its entry can serve), else
 * NOTHING, and the user chooses a provider; its org key (when saved) is used
 * once they do.
 */
export function pickDefaultProvider(
  merged: AIProviderInfo[],
  serverDefault: PlatformDefault | null | undefined,
  options: AIProviderPickerOptions = {},
): AIProviderInfo | undefined {
  if (options.preferOrgKey) {
    const saved = merged.find((p) => p.source === 'org' && pickDefaultModel(p, serverDefault) !== undefined);
    if (saved) return saved;
  }
  if (!serverDefault) return undefined;
  const entry = merged.find((p) => p.source === 'platform');
  return entry && !entry.unavailable && entry.models.length > 0 ? entry : undefined;
}

/**
 * The model to select in `entry`: the Platform default's model when `entry` is the
 * Platform model; for an org-saved Amazon Bedrock key, the first model offered in
 * its saved region; else the entry's first model.
 */
export function pickDefaultModel(entry: AIProviderInfo, serverDefault: PlatformDefault | null | undefined): string | undefined {
  const wanted = serverDefault?.model;
  if (wanted && entry.source === 'platform') {
    const hit = entry.models.find((m) => m.id === wanted);
    if (hit) return hit.id;
  }
  const region = entry.source === 'org' && isBedrockByok(entry.id) ? entry.orgRegion : undefined;
  if (region) return entry.models.find((m) => bedrockModelRegions(m.id).includes(region))?.id;
  return entry.models[0]?.id;
}

/** Why there is no Platform model default, from the window (null while there is one). */
function platformNoticeOf(serverDefault: PlatformDefault | null, window: PlatformModelWindow | undefined): string | null {
  if (serverDefault) return null;
  if (window?.message) return window.message;
  return window?.state === 'closed'
    ? 'The platform model is off right now — choose an AI provider and key.'
    : 'This platform has no model of its own — choose an AI provider and key.';
}

/**
 * When to re-read the providers so the picker follows the window: just after it
 * closes (open) or reopens (closed). An edge already past on this clock (one
 * ahead of the server's) re-reads every 5 s until the server's window moves,
 * never in a tight loop.
 */
function nextWindowEdgeMs(window: PlatformModelWindow | undefined, now: number): number | null {
  const at = window?.state === 'open' ? window.closesAt : window?.state === 'closed' ? window.resumesAt : null;
  const target = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(target)) return null;
  const delay = target - now + 250;
  // setTimeout overflows past 2^31-1 ms; a far edge is re-scheduled on the way.
  return Math.min(delay > 0 ? delay : 5_000, DAY_MS);
}

/** What is missing before a request can be sent, or null when complete. */
function missingOf(provider: AIProviderInfo | undefined, model: string, key: string, region: string, regions: readonly string[]): string | null {
  if (!provider) return 'Choose an AI provider.';
  if (provider.unavailable) return provider.unavailable;
  if (!model) return 'Choose a model.';
  if (provider.source === 'platform') return null;
  const bedrock = isBedrockByok(provider.id);
  if (key) {
    if (!bedrock) return null;
    const keyProblem = bedrockKeyProblem(key);
    if (keyProblem) return keyProblem;
    if (!region) return 'Choose the AWS region of your Amazon Bedrock key.';
    return regions.includes(region) ? null : `This model is not offered in ${region}; choose another region or model.`;
  }
  if (provider.source === 'org') {
    if (bedrock && provider.orgRegion && !bedrockModelRegions(model).includes(provider.orgRegion)) {
      return `This model is not offered in ${provider.orgRegion}, your organization's Amazon Bedrock region; choose another model.`;
    }
    return null;
  }
  return bedrock ? 'Enter your Amazon Bedrock API key and choose its region.' : `Enter an API key for ${provider.name}.`;
}

/**
 * Fetch and merge the Platform model, the org's saved keys and the BYOK catalog,
 * and manage the picker's selection:
 *
 *  - With `preferOrgKey` and a key the organization saved: that provider is
 *    preselected (see {@link pickDefaultProvider}), and the window's edges
 *    never change it.
 *  - Otherwise, Platform model available: it is preselected.
 *  - Otherwise nothing is preselected; the user picks a provider, and its org
 *    key (when saved) or a key they type (plus a region for Amazon Bedrock) is
 *    required before {@link UseAIProvidersResult.ready}.
 *  - The window CLOSING clears a Platform selection; OPENING fills the picker
 *    only when the user never picked. A timer at the window's next edge and a
 *    re-read on window focus drive both.
 *
 * @param fetchServerProviders - The service's `GET …/providers` (pipeline, plugin or ask-agent)
 * @param options - How the default is chosen ({@link AIProviderPickerOptions})
 */
export function useAIProviders(
  fetchServerProviders: () => Promise<ProvidersResponse>,
  options: AIProviderPickerOptions = {},
): UseAIProvidersResult {
  const preferOrgKey = options.preferOrgKey ?? false;
  const [selectedProvider, setSelectedProviderState] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [showKeyOverride, setShowKeyOverride] = useState(false);
  const [providerRegion, setProviderRegion] = useState('');
  // The user picked a provider themselves: the window opening never overrides it.
  const touchedRef = useRef(false);
  // The current selection is the Platform model.
  const platformSelectedRef = useRef(false);
  // The provider currently selected, for a re-read to keep the chosen model.
  const selectedRef = useRef('');

  // A failed source is NOT fatal: the catalog still lists every BYOK provider,
  // so a user with their own key can proceed — the error only stops an outage
  // from masquerading as "no providers configured".
  const { data, loading, error: loadError, refetch } = useFetch(async () => {
    const [server, org] = await Promise.allSettled([
      fetchServerProviders(),
      api.getOrgAIConfig(),
    ]);
    const value = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === 'fulfilled' ? r.value : null);
    const serverRes = value(server);
    const providers = mergeAIProviders(serverRes, value(org), { preferOrgKey });
    const serverDefault = serverRes?.data?.default ?? null;
    const picked = pickDefaultProvider(providers, serverDefault, { preferOrgKey });
    return {
      providers,
      picked,
      pickedModel: picked ? pickDefaultModel(picked, serverDefault) : undefined,
      window: serverRes?.data?.window,
      // A saved key in use needs no "choose a provider" notice.
      platformNotice: picked?.source === 'org' ? null : platformNoticeOf(picked ? serverDefault : null, serverRes?.data?.window),
      degraded: [server, org].some((r) => r.status === 'rejected'),
      // Explicitly `false` only: an unreadable org config must not lock the UI —
      // the server still refuses a disabled org, and says why.
      aiDisabled: value(org)?.data?.aiEnabled === false,
    };
  }, [preferOrgKey], {
    onSuccess: ({ picked, pickedModel }) => {
      if (picked) {
        // Opening (or first load): fill an untouched picker. A Platform selection
        // keeps the model the user chose while it is still offered; a user's own
        // pick of another provider stays.
        if (!touchedRef.current || platformSelectedRef.current) {
          const keep = selectedRef.current === picked.id;
          selectedRef.current = picked.id;
          setSelectedProviderState(picked.id);
          setSelectedModel((m) => (keep && picked.models.some((x) => x.id === m) ? m : pickedModel ?? ''));
          platformSelectedRef.current = picked.source === 'platform';
        }
      } else if (platformSelectedRef.current) {
        // Closing: the Platform model cannot serve — clear it, and require a pick.
        setSelectedProviderState('');
        setSelectedModel('');
        platformSelectedRef.current = false;
        selectedRef.current = '';
      }
    },
  });

  // Follow the window: re-read just after its next edge.
  const platformWindow = data?.window;
  useEffect(() => {
    const delay = nextWindowEdgeMs(platformWindow, Date.now());
    if (delay === null) return undefined;
    const timer = setTimeout(() => { void refetch(); }, delay);
    return () => clearTimeout(timer);
  }, [platformWindow, refetch]);

  // A tab left in the background can sleep through its timer: re-read on focus
  // while a schedule governs the Platform model (at most once a minute).
  const scheduled = platformWindow?.state === 'open' || platformWindow?.state === 'closed';
  const lastFocusReadRef = useRef(0);
  useEffect(() => {
    if (!scheduled || typeof globalThis.addEventListener !== 'function') return undefined;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusReadRef.current < 60_000) return;
      lastFocusReadRef.current = now;
      void refetch();
    };
    globalThis.addEventListener('focus', onFocus);
    return () => globalThis.removeEventListener('focus', onFocus);
  }, [scheduled, refetch]);

  // Stable, and never returns the read's promise to an onClick.
  const retry = useCallback(() => { void refetch(); }, [refetch]);

  const providers = data?.providers ?? NO_PROVIDERS;
  const error = loadError
    ? 'Failed to load AI providers'
    : data?.degraded
      ? 'Could not load the platform model or your organization\'s saved keys — showing the full catalog. Your saved keys may be unavailable.'
      : null;

  /** The user picks a provider: reset the model to its first, and the key/region typed for another. */
  const setSelectedProvider = (providerId: string) => {
    touchedRef.current = true;
    const provider = providers.find((p) => p.id === providerId);
    platformSelectedRef.current = provider?.source === 'platform';
    selectedRef.current = providerId;
    setSelectedProviderState(providerId);
    setSelectedModel(provider?.models[0]?.id ?? '');
    setProviderRegion('');
    // A provider that takes no per-request key (the Platform model): drop one
    // typed for another provider, so it is never forwarded to a route it was not
    // typed for. A key typed for one vendor is never sent to another either.
    setCustomApiKey('');
    // No org key: the user's own key is the only way, so open its field. An org
    // key starts collapsed ("Uses your organization's saved key").
    setShowKeyOverride(!!provider && acceptsApiKey(providerId) && provider.source === 'none');
  };

  const current = providers.find((p) => p.id === selectedProvider);
  const currentModels = current?.models ?? [];
  const regionOptions = current && isBedrockByok(current.id)
    ? (selectedModel ? bedrockModelRegions(selectedModel) : [...BEDROCK_BYOK_REGIONS])
    : NO_REGIONS;
  // A key counts only while its field is shown: an org-key provider with the
  // field collapsed reads "Uses your organization's saved key", so it must.
  const keyShown = current?.source === 'none' || showKeyOverride;
  const key = acceptsApiKey(selectedProvider) && keyShown ? customApiKey.trim() : '';
  const missing = loading && !data ? 'Loading AI providers…' : missingOf(current, selectedModel, key, providerRegion, regionOptions);
  // Stable between renders, so callbacks that list it do not churn.
  const credentials = useMemo<AIRequestCredentials>(() => (key
    ? { apiKey: key, ...(isBedrockByok(selectedProvider) && providerRegion ? { providerRegion } : {}) }
    : {}), [key, selectedProvider, providerRegion]);

  return {
    providers,
    loading: loading && !data,
    error,
    aiDisabled: data?.aiDisabled ?? false,
    platformNotice: data?.platformNotice ?? null,
    selectedProvider,
    selectedModel,
    setSelectedProvider,
    setSelectedModel,
    currentModels,
    currentSource: current?.source,
    customApiKey,
    setCustomApiKey,
    showKeyOverride,
    setShowKeyOverride,
    providerRegion,
    setProviderRegion,
    regionOptions,
    missing,
    ready: missing === null,
    credentials,
    refetch: retry,
  };
}
