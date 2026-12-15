// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_PROVIDER_CATALOG, BEDROCK_BYOK_REGIONS, bedrockKeyProblem, bedrockModelRegions, isPlatformProviderId,
} from '@pipeline-builder/api-core/ai-catalog';
import {
  type AIProviderInfo,
  type AIProvidersResponseData,
  type PlatformDefault,
  type PlatformModelBackend,
  type PlatformModelWindow,
  ASK_AGENT_PROVIDER_ID,
  PLATFORM_MODEL_NAME,
  ORG_PROVIDER_MODELS,
  AI_PROVIDER_NAMES,
  acceptsApiKey,
  askAgentModelId,
  isBedrockByok,
} from '@/lib/ai-constants';
import api from '@/lib/api';
import { useFetch } from '@/hooks/useFetch';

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
}

/** Options for {@link useAIProviders}. */
export interface UseAIProvidersOptions {
  /**
   * Route the Platform model through the Ask agent when it can (the create
   * dialogs): when the ask-agent service serves the same Platform model and its
   * availability check passes (`GET /ask-agent/availability?probe=true`), the
   * entry drafts through the agent (`streamAgentDraft`, doc-grounded); otherwise
   * straight to this service's Platform model.
   */
  askAgent?: boolean;
}

type ProvidersResponse = { data?: Partial<AIProvidersResponseData> | null };

/** What {@link mergeAIProviders} needs to route the Platform model via the Ask agent. */
export interface PlatformAgentRoute {
  /** The ask-agent service's providers, or null when not offered / unreachable. */
  agent: ProvidersResponse | null;
  /** Whether the Ask agent passed its availability check for its Platform model. */
  agentAnswering: boolean;
}

/** The Platform model a providers response lists (only the chosen backend is registered), if any. */
function platformProviderOf(res: ProvidersResponse | null): AIProvidersResponseData['providers'][number] | undefined {
  return (res?.data?.providers ?? []).find((p) => isPlatformProviderId(p.id));
}

function backendOf(providerId: string): PlatformModelBackend {
  return providerId === 'platform-bedrock' ? 'bedrock' : 'self-hosted';
}

/**
 * The single "Platform model" entry, or null when this service lists none or the
 * Platform model is disabled. Outside its window it is listed but unavailable,
 * with the window's message. Routed via the Ask agent (composite `provider|model`
 * ids) when the agent serves the same Platform model and is answering.
 */
function platformEntry(server: ProvidersResponse | null, route: PlatformAgentRoute | undefined): AIProviderInfo | null {
  const window = server?.data?.window;
  const listed = platformProviderOf(server);
  if (!listed || window?.state === 'disabled') return null;
  const base = { name: PLATFORM_MODEL_NAME, source: 'platform' as const, backend: backendOf(listed.id) };
  if (window?.state === 'closed') {
    return { ...base, id: listed.id, models: listed.models, unavailable: window.message || 'The platform model is off right now.' };
  }
  const viaAgent = route?.agentAnswering ? platformProviderOf(route.agent) : undefined;
  if (viaAgent && viaAgent.id === listed.id && viaAgent.models.length > 0) {
    return { ...base, id: ASK_AGENT_PROVIDER_ID, models: viaAgent.models.map((m) => ({ id: askAgentModelId(viaAgent.id, m.id), name: m.name })) };
  }
  return { ...base, id: listed.id, models: listed.models };
}

type OrgAIConfigResponse = Awaited<ReturnType<typeof api.getOrgAIConfig>>;

/**
 * The picker's entries (plan v4 §5): the single "Platform model" entry first
 * while it can serve (see {@link platformEntry}), then the BYOK providers the
 * organization saved a key for (`org`, with the saved Bedrock region), then the
 * other BYOK providers (`none`: the user's own key) — each group in CATALOG
 * order (Anthropic, OpenAI, Google, xAI, Amazon Bedrock). An unavailable
 * Platform model is listed after the org-key providers. Each source is `null` when it wasn't asked for or its
 * request failed. The Platform model and BYOK Amazon Bedrock are different
 * providers and are never merged.
 */
export function mergeAIProviders(
  server: ProvidersResponse | null,
  org: OrgAIConfigResponse | null,
  route?: PlatformAgentRoute,
): AIProviderInfo[] {
  const statuses = org?.data?.providers ?? {};
  const byok: AIProviderInfo[] = Object.keys(AI_PROVIDER_CATALOG).map((id) => {
    const status = statuses[id];
    const name = AI_PROVIDER_NAMES[id] ?? id;
    const models = ORG_PROVIDER_MODELS[id] ?? [];
    if (!status?.configured) return { id, name, source: 'none' as const, models };
    return { id, name, source: 'org' as const, models, ...(status.region ? { orgRegion: status.region } : {}) };
  });
  // The Platform model first while it can serve; then the providers the org saved
  // a key for; then the rest (an unavailable Platform model sits between them).
  const saved = byok.filter((p) => p.source === 'org');
  const rest = byok.filter((p) => p.source !== 'org');
  const entry = platformEntry(server, route);
  if (!entry) return [...saved, ...rest];
  return entry.unavailable ? [...saved, entry, ...rest] : [entry, ...saved, ...rest];
}

/**
 * The provider to preselect (plan v4 §4b): the Platform model while it is THE
 * default — `default` on `GET …/providers` is non-null and its entry can serve —
 * else NOTHING. The organization's saved keys are never picked implicitly: with
 * no Platform model the user chooses a provider, and its org key (when saved) is
 * used once they do.
 */
export function pickDefaultProvider(merged: AIProviderInfo[], serverDefault: PlatformDefault | null | undefined): AIProviderInfo | undefined {
  if (!serverDefault) return undefined;
  const entry = merged.find((p) => p.source === 'platform');
  return entry && !entry.unavailable && entry.models.length > 0 ? entry : undefined;
}

/**
 * The model to select in `entry`: the Platform default's model when `entry` is the
 * Platform model (matching the Ask agent's composite `provider|model` ids too),
 * else the entry's first model.
 */
export function pickDefaultModel(entry: AIProviderInfo, serverDefault: PlatformDefault | null | undefined): string | undefined {
  const wanted = serverDefault?.model;
  if (wanted && entry.source === 'platform') {
    const hit = entry.models.find((m) => m.id === wanted || m.id === askAgentModelId(serverDefault.provider, wanted));
    if (hit) return hit.id;
  }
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
 * closes (open) or reopens (closed). Never a past instant twice in a row — a
 * client clock ahead of the server's would otherwise spin.
 */
function nextWindowEdgeMs(window: PlatformModelWindow | undefined, now: number): number | null {
  const at = window?.state === 'open' ? window.closesAt : window?.state === 'closed' ? window.resumesAt : null;
  const target = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(target)) return null;
  const delay = target - now + 250;
  // setTimeout overflows past 2^31-1 ms; a far edge is re-scheduled on the way.
  return Math.min(delay > 0 ? delay : 5_000, 24 * 60 * 60 * 1000);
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
 * and manage the picker's selection (plan v4 §4b):
 *
 *  - Platform model available: it is preselected.
 *  - Otherwise nothing is preselected; the user picks a provider, and its org
 *    key (when saved) or a key they type (plus a region for Amazon Bedrock) is
 *    required before {@link UseAIProvidersResult.ready}.
 *  - The window CLOSING clears a Platform selection; OPENING fills the picker
 *    only when the user never picked. A timer at the window's next edge and a
 *    re-read on window focus drive both.
 *
 * @param fetchServerProviders - The service's `GET …/providers` (pipeline, plugin or ask-agent)
 * @param options - See {@link UseAIProvidersOptions}
 */
export function useAIProviders(
  fetchServerProviders: () => Promise<ProvidersResponse>,
  options: UseAIProvidersOptions = {},
): UseAIProvidersResult {
  const [selectedProvider, setSelectedProviderState] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [showKeyOverride, setShowKeyOverride] = useState(false);
  const [providerRegion, setProviderRegion] = useState('');
  // The user picked a provider themselves: the window opening never overrides it.
  const touchedRef = useRef(false);
  // The current selection is the Platform model (whatever its route id is).
  const platformSelectedRef = useRef(false);

  // A failed source is NOT fatal: the catalog still lists every BYOK provider,
  // so a user with their own key can proceed — the error only stops an outage
  // from masquerading as "no providers configured".
  const { data, loading, error: loadError, refetch } = useFetch(async () => {
    const askProviders = options.askAgent ? api.getAskProviders() : Promise.resolve(null);
    // The availability check is of the agent's PLATFORM model — the only one the
    // entry may route to — so it chains on the agent's provider list.
    const askCheck = askProviders.then((res) => {
      const agentPlatform = platformProviderOf(res as ProvidersResponse | null);
      return agentPlatform ? api.getAskAvailability({ probe: true, provider: agentPlatform.id }) : null;
    });
    const [server, org, ask, check] = await Promise.allSettled([
      fetchServerProviders(),
      api.getOrgAIConfig(),
      askProviders,
      askCheck,
    ]);
    const value = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === 'fulfilled' ? r.value : null);
    const serverRes = value(server);
    // A check that could not complete counts as "not answering": the point is
    // not to route through an agent that may only fail.
    const providers = mergeAIProviders(serverRes, value(org), options.askAgent
      ? { agent: value(ask) as ProvidersResponse | null, agentAnswering: value(check)?.data?.available === true }
      : undefined);
    const serverDefault = serverRes?.data?.default ?? null;
    const picked = pickDefaultProvider(providers, serverDefault);
    return {
      providers,
      picked,
      pickedModel: picked ? pickDefaultModel(picked, serverDefault) : undefined,
      window: serverRes?.data?.window,
      platformNotice: platformNoticeOf(picked ? serverDefault : null, serverRes?.data?.window),
      degraded: [server, org, ask].some((r) => r.status === 'rejected'),
      // Explicitly `false` only: an unreadable org config must not lock the UI —
      // the server still refuses a disabled org, and says why.
      aiDisabled: value(org)?.data?.aiEnabled === false,
    };
  }, [], {
    onSuccess: ({ picked, pickedModel }) => {
      if (picked) {
        // Opening (or first load): fill an untouched picker; a Platform selection
        // follows the entry when its route changed. A user's own pick stays.
        if (!touchedRef.current || platformSelectedRef.current) {
          setSelectedProviderState(picked.id);
          setSelectedModel(pickedModel ?? '');
          platformSelectedRef.current = true;
        }
      } else if (platformSelectedRef.current) {
        // Closing: the Platform model cannot serve — clear it, and require a pick.
        setSelectedProviderState('');
        setSelectedModel('');
        platformSelectedRef.current = false;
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
    setSelectedProviderState(providerId);
    setSelectedModel(provider?.models[0]?.id ?? '');
    setProviderRegion('');
    // A provider that takes no per-request key (the Platform model): drop one
    // typed for another provider, so it is never forwarded to a route it was not
    // typed for. A key typed for one vendor is never sent to another either.
    setCustomApiKey('');
    if (!provider || !acceptsApiKey(providerId)) setShowKeyOverride(false);
    // No org key: the user's own key is the only way, so open its field.
    else if (provider.source === 'none') setShowKeyOverride(true);
  };

  const current = providers.find((p) => p.id === selectedProvider);
  const currentModels = current?.models ?? [];
  const regionOptions = current && isBedrockByok(current.id)
    ? (selectedModel ? bedrockModelRegions(selectedModel) : [...BEDROCK_BYOK_REGIONS])
    : NO_REGIONS;
  const key = acceptsApiKey(selectedProvider) ? customApiKey.trim() : '';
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
  };
}
