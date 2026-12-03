import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AgentProviderDefinition } from "@openkals/protocol/provider-manifest";
import type {
  AgentMode,
  AgentModelDefinition,
  AgentProvider,
  ProviderSnapshotEntry,
} from "@openkals/protocol/agent-types";
import { useNewChatModelDefault } from "@/create-agent-preferences/new-chat-model";
import {
  isNewChatCatalogLoading,
  resolveExplicitNewChatModel,
  resolveNewChatModel,
  type NewChatModelChoice,
} from "@/provider-selection/new-chat-model";
import { useHosts } from "@/runtime/host-runtime";
import { buildProviderDefinitions } from "@/utils/provider-definitions";
import {
  buildSelectableProviderSelectorProviders,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import { filterSelectableModels } from "@/provider-selection/model-catalog";
import { resolveLaunchProvider } from "@/provider-selection/host-provider-preference";
import { loadHostProviderPreferences } from "@/provider-selection/host-provider-preference-storage";
import { OptimisticFormPreferences } from "@/create-agent-preferences/optimistic-preferences";
import { applyAgentProfilePreferences } from "@/create-agent-preferences/preferences";
import { useProvidersSnapshot } from "./use-providers-snapshot";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import {
  useFormPreferences,
  mergeProviderPreferences,
  type FormPreferences,
} from "./use-form-preferences";
import {
  resolveAgentForm,
  resolveEffectiveModel,
  normalizeSelectedModelId,
  resolveDefaultModelId,
  mergeSelectedComposerPreferences,
  combineInitialValues,
  createInitialAgentFormReducerState,
  buildProviderDefinitionMap,
  buildProviderDefinitionMapForStatuses,
  RESOLVABLE_PROVIDER_STATUSES,
  SELECTABLE_PROVIDER_STATUSES,
  type FormInitialValues,
  type FormState,
  type ProviderModelsByProvider,
} from "@/provider-selection/resolve-agent-form";
import type { MaterializedAgentProfile } from "@/agent-profiles";

export type { FormInitialValues } from "@/provider-selection/resolve-agent-form";

const NEW_CHAT_AUTH_MAX_AGE_MS = 60_000;
const NEW_CHAT_AUTH_REFRESH_TIMEOUT_MS = 10_000;

function isStaleTypedNewChatAuth(entry: ProviderSnapshotEntry, now: number): boolean {
  if (
    !entry.enabled ||
    entry.status !== "ready" ||
    (entry.provider !== "claude" && entry.provider !== "codex") ||
    entry.authStatus === undefined
  )
    return false;
  const fetchedAt = entry.fetchedAt ? Date.parse(entry.fetchedAt) : Number.NaN;
  return (
    !Number.isFinite(fetchedAt) ||
    fetchedAt > now + NEW_CHAT_AUTH_MAX_AGE_MS ||
    now - fetchedAt > NEW_CHAT_AUTH_MAX_AGE_MS
  );
}

function isRecognizedNewChatAuthError(entry: ProviderSnapshotEntry): boolean {
  if (!entry.enabled || entry.status !== "error") return false;
  if (entry.authStatus === "unauthenticated") return true;
  const error = entry.error ?? "";
  return (
    /\b(?:not authenticated|not logged in|please (?:sign|log) in|(?:sign[ -]?in|login|authentication) (?:is )?required|unauthenticated)\b/i.test(
      error,
    ) ||
    (entry.provider === "opencode" && /\bOpenCode has no connected providers\b/i.test(error))
  );
}

/** Older hosts without typed auth only trigger a refresh for explicit sign-in errors. */
export function staleNewChatAuthProviders(
  entries: readonly ProviderSnapshotEntry[],
  now = Date.now(),
): AgentProvider[] {
  return [
    ...new Set(
      entries
        .filter(
          (entry) => isStaleTypedNewChatAuth(entry, now) || isRecognizedNewChatAuthError(entry),
        )
        .map((entry) => entry.provider),
    ),
  ];
}

function downgradeStaleAuth(entries: readonly ProviderSnapshotEntry[]): ProviderSnapshotEntry[] {
  const now = Date.now();
  return entries.map((entry) =>
    isStaleTypedNewChatAuth(entry, now) ? { ...entry, authStatus: "unknown" } : entry,
  );
}

async function refreshNewChatAuth(input: {
  entries: readonly ProviderSnapshotEntry[];
  providers: AgentProvider[];
  refresh: (providers?: AgentProvider[]) => Promise<void>;
  readCurrent: () => ProviderSnapshotEntry[] | undefined;
}): Promise<ProviderSnapshotEntry[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), NEW_CHAT_AUTH_REFRESH_TIMEOUT_MS);
  });
  try {
    const refreshed = await Promise.race([
      Promise.resolve()
        .then(() => input.refresh(input.providers))
        .then(
          () => true,
          () => false,
        ),
      timeout,
    ]);
    const entries = refreshed ? (input.readCurrent() ?? input.entries) : input.entries;
    // Never keep claiming a stale auth state if refresh failed, timed out, or
    // completed without a fresh per-provider catalog.
    return downgradeStaleAuth(entries);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface AuthRefreshAttempt {
  providers: AgentProvider[];
  promise: Promise<ProviderSnapshotEntry[]>;
}

/**
 * How long a new chat waits for every provider's catalog before it picks from the ready ones.
 * A provider that never finishes (signed out, broken CLI, a catalog that hangs) must not leave
 * the composer on "Loading…": past this, the ready providers decide, and with none ready the
 * chip says "Select model" and the picker shows each provider's state.
 */
export const NEW_CHAT_CATALOG_WAIT_MS = 4_000;

async function resolveFreshNewChatEntries(input: {
  entries: ProviderSnapshotEntry[];
  explicitDefault: NewChatModelChoice | null;
  scopeKey: string;
  attempts: Map<string, AuthRefreshAttempt>;
  refresh: (providers?: AgentProvider[]) => Promise<void>;
  readCurrent: () => ProviderSnapshotEntry[] | undefined;
}): Promise<ProviderSnapshotEntry[]> {
  const explicit = resolveExplicitNewChatModel(input.entries, input.explicitDefault);
  const staleProviders = staleNewChatAuthProviders(input.entries);
  const needsRefresh =
    staleProviders.length > 0 && (!explicit || staleProviders.includes(explicit.providerId));
  let attempt = input.attempts.get(input.scopeKey);
  if (!attempt && needsRefresh) {
    attempt = {
      providers: staleProviders,
      promise: refreshNewChatAuth({
        entries: input.entries,
        providers: staleProviders,
        refresh: input.refresh,
        readCurrent: input.readCurrent,
      }),
    };
    input.attempts.set(input.scopeKey, attempt);
  }
  if (!attempt) return input.entries;

  const refreshedEntries = await attempt.promise;
  const previousByProvider = new Map(refreshedEntries.map((entry) => [entry.provider, entry]));
  // A timed-out refresh may still publish a loading entry. Keep its last known
  // catalog with unknown auth, while accepting unrelated providers that finish.
  const entries = (input.readCurrent() ?? refreshedEntries).map((entry) =>
    entry.status === "loading" && attempt.providers.includes(entry.provider)
      ? (previousByProvider.get(entry.provider) ?? entry)
      : entry,
  );
  // A provider can finish loading with stale auth after the one refresh starts.
  // Treat that newly observed stale state as unknown without another probe.
  return downgradeStaleAuth(entries);
}

export interface UseAgentFormStateOptions {
  initialServerId?: string | null;
  initialValues?: FormInitialValues;
  isVisible?: boolean;
  isCreateFlow?: boolean;
  isTargetDaemonReady?: boolean;
  onlineServerIds?: string[];
}

export interface UseAgentFormStateResult {
  selectedServerId: string | null;
  setSelectedServerId: (value: string | null) => void;
  setSelectedServerIdFromUser: (value: string | null) => void;
  selectedProvider: AgentProvider | null;
  selectedMode: string;
  setModeFromUser: (modeId: string) => void;
  selectedModel: string;
  setModelFromUser: (modelId: string) => void;
  selectedThinkingOptionId: string;
  setThinkingOptionFromUser: (thinkingOptionId: string) => void;
  workingDir: string;
  setWorkingDir: (value: string) => void;
  setWorkingDirFromUser: (value: string) => void;
  providerDefinitions: AgentProviderDefinition[];
  providerDefinitionMap: Map<AgentProvider, AgentProviderDefinition>;
  agentDefinition?: AgentProviderDefinition;
  allProviderEntries?: ProviderSnapshotEntry[];
  modeOptions: AgentMode[];
  availableModels: AgentModelDefinition[];
  allProviderModels: Map<string, AgentModelDefinition[]>;
  modelSelectorProviders: ProviderSelectorProvider[];
  isAllModelsLoading: boolean;
  isProviderModelsRefreshing: boolean;
  availableThinkingOptions: NonNullable<AgentModelDefinition["thinkingOptions"]>;
  isModelLoading: boolean;
  modelError: string | null;
  refreshProviderModels: (provider?: AgentProvider) => void;
  refetchProviderModelsIfStale: () => void;
  setProviderAndModelFromUser: (provider: AgentProvider, modelId: string) => void;
  applyProfileFromUser: (profile: MaterializedAgentProfile) => void;
  clearProviderSelectionFromUser: () => void;
  workingDirIsEmpty: boolean;
  persistFormPreferences: () => Promise<void>;
}

function shouldAutoSelectServerId(input: {
  isVisible: boolean;
  isCreateFlow: boolean;
  isPreferencesLoading: boolean;
  userModifiedServerId: boolean;
  initialServerId: string | null | undefined;
  currentServerId: string | null;
}): boolean {
  const {
    isVisible,
    isCreateFlow,
    isPreferencesLoading,
    userModifiedServerId,
    initialServerId,
    currentServerId,
  } = input;
  if (!isVisible || !isCreateFlow) return false;
  if (isPreferencesLoading) return false;
  if (userModifiedServerId) return false;
  if (initialServerId !== undefined) return false;
  if (currentServerId) return false;
  return true;
}

function resolutionIntentKeyPart(value: string | null | undefined): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  return value;
}

function buildResolutionIntentKey(initialValues: FormInitialValues | undefined): string {
  if (!initialValues) return "none";
  // workingDir seeds the open request, but locked cwd updates must not re-run
  // provider/model/mode resolution after the form has settled.
  return [
    resolutionIntentKeyPart(initialValues.serverId),
    resolutionIntentKeyPart(initialValues.provider),
    resolutionIntentKeyPart(initialValues.modeId),
    resolutionIntentKeyPart(initialValues.model),
    resolutionIntentKeyPart(initialValues.thinkingOptionId),
  ].join("\n");
}

function hasSnapshotDataForResolution(input: {
  serverId: string | null;
  snapshotEntries: ProviderSnapshotEntry[] | undefined;
}): boolean {
  if (!input.serverId) {
    return false;
  }
  return input.snapshotEntries !== undefined;
}

function resolveSelectedProviderModes(input: {
  selectedEntry: ProviderSnapshotEntry | null;
  provider: AgentProvider | null;
  providerDefinitionMap: Map<AgentProvider, AgentProviderDefinition>;
}): AgentMode[] {
  const { selectedEntry, provider, providerDefinitionMap } = input;
  if (selectedEntry?.modes) {
    return selectedEntry.modes;
  }
  if (provider) {
    return providerDefinitionMap.get(provider)?.modes ?? [];
  }
  return [];
}

function buildAllProviderModels(
  snapshotEntries: ProviderSnapshotEntry[] | undefined,
): Map<string, AgentModelDefinition[]> {
  const map = new Map<string, AgentModelDefinition[]>();
  for (const entry of snapshotEntries ?? []) {
    map.set(entry.provider, filterSelectableModels(entry.models ?? []) ?? []);
  }
  return map;
}

function buildProviderModelsByProvider(
  snapshotEntries: ProviderSnapshotEntry[] | undefined,
): ProviderModelsByProvider {
  const map: ProviderModelsByProvider = new Map();
  for (const entry of snapshotEntries ?? []) {
    map.set(entry.provider, filterSelectableModels(entry.models ?? null));
  }
  return map;
}

async function persistProviderPreferences(input: {
  provider: AgentProvider;
  formState: FormState;
  availableModels: AgentModelDefinition[] | null;
  updatePreferences: (
    updates: Partial<FormPreferences> | ((current: FormPreferences) => FormPreferences),
  ) => Promise<FormPreferences>;
}): Promise<void> {
  const { provider, formState, availableModels, updatePreferences } = input;
  const resolvedModel = resolveEffectiveModel(availableModels, formState.model);
  const modelId = resolvedModel?.id ?? formState.model;
  await updatePreferences((current) =>
    mergeProviderPreferences({
      preferences: current,
      provider,
      updates: {
        model: modelId || undefined,
        mode: formState.modeId || undefined,
        ...(modelId && formState.thinkingOptionId
          ? { thinkingByModel: { [modelId]: formState.thinkingOptionId } }
          : {}),
      },
    }),
  );
}

export function useAgentFormState(options: UseAgentFormStateOptions = {}): UseAgentFormStateResult {
  const {
    initialServerId = null,
    initialValues,
    isVisible = true,
    isCreateFlow = true,
    isTargetDaemonReady: _isTargetDaemonReady = true,
    onlineServerIds = [],
  } = options;

  const queryClient = useQueryClient();
  const authRefreshAttempts = useRef(new Map<string, AuthRefreshAttempt>());
  const { preferences, isLoading: isPreferencesLoading, updatePreferences } = useFormPreferences();
  const { choice: newChatDefault, isLoading: isNewChatDefaultLoading } = useNewChatModelDefault();
  const preferenceOverlayRef = useRef(new OptimisticFormPreferences(preferences));

  useEffect(() => {
    preferenceOverlayRef.current.reconcile(preferences);
  }, [preferences]);

  const updateCurrentPreferences = useCallback(
    async (
      updates: Partial<FormPreferences> | ((current: FormPreferences) => FormPreferences),
    ): Promise<FormPreferences> => {
      const pendingId = preferenceOverlayRef.current.begin(updates);
      try {
        const persisted = await updatePreferences(updates);
        preferenceOverlayRef.current.commit(pendingId, persisted);
        return persisted;
      } catch (error) {
        preferenceOverlayRef.current.reject(pendingId);
        throw error;
      }
    },
    [updatePreferences],
  );

  const daemons = useHosts();

  const validServerIds = useMemo(() => new Set(daemons.map((d) => d.serverId)), [daemons]);

  const [{ form: formState, userModified, resolution }, dispatch] = useReducer(
    resolveAgentForm,
    {
      serverId: initialServerId,
      workingDir: initialValues?.workingDir ?? "",
    },
    createInitialAgentFormReducerState,
  );

  useEffect(() => {
    if (!isVisible) {
      dispatch({ type: "RESET" });
    }
  }, [isVisible]);

  const {
    entries: snapshotEntries,
    isLoading: snapshotIsLoading,
    isRefreshing: snapshotIsRefreshing,
    error: snapshotError,
    refresh: refreshSnapshot,
    refetchIfStale: refetchSnapshotIfStale,
  } = useProvidersSnapshot(formState.serverId, { cwd: formState.workingDir });

  const allProviderEntries = useMemo(() => snapshotEntries ?? [], [snapshotEntries]);
  const snapshotProviderDefinitions = useMemo(
    () => buildProviderDefinitions(snapshotEntries),
    [snapshotEntries],
  );
  const snapshotProviderDefinitionMap = useMemo(
    () => buildProviderDefinitionMap(snapshotProviderDefinitions),
    [snapshotProviderDefinitions],
  );
  const snapshotSelectableProviderDefinitionMap = useMemo(() => {
    return buildProviderDefinitionMapForStatuses({
      snapshotEntries,
      providerDefinitions: snapshotProviderDefinitions,
      statuses: SELECTABLE_PROVIDER_STATUSES,
    });
  }, [snapshotEntries, snapshotProviderDefinitions]);
  const snapshotAllProviderModels = useMemo(
    () => buildAllProviderModels(snapshotEntries),
    [snapshotEntries],
  );
  const snapshotModelSelectorProviders = useMemo(
    () => buildSelectableProviderSelectorProviders(snapshotEntries),
    [snapshotEntries],
  );
  const snapshotSelectedEntry = useMemo(
    () =>
      formState.provider
        ? ((snapshotEntries ?? []).find((entry) => entry.provider === formState.provider) ?? null)
        : null,
    [formState.provider, snapshotEntries],
  );
  const snapshotSelectedProviderModels = filterSelectableModels(
    snapshotSelectedEntry?.models ?? null,
  );
  const selectedProviderIsLoading = snapshotSelectedEntry?.status === "loading";
  const snapshotSelectedProviderModes = resolveSelectedProviderModes({
    selectedEntry: snapshotSelectedEntry,
    provider: formState.provider,
    providerDefinitionMap: snapshotProviderDefinitionMap,
  });
  const providerDefinitions = snapshotProviderDefinitions;
  const providerDefinitionMap = snapshotProviderDefinitionMap;
  const selectableProviderDefinitionMap = snapshotSelectableProviderDefinitionMap;
  const allProviderModels = snapshotAllProviderModels;
  const modelSelectorProviders = snapshotModelSelectorProviders;
  const availableModels = snapshotSelectedProviderModels;
  const modeOptions = snapshotSelectedProviderModes;
  const [catalogWaitExpired, setCatalogWaitExpired] = useState(false);
  // Past the catalog wait the chip stops saying Loading: it says Select model, and the picker
  // shows each provider's state, while resolution keeps watching for a ready provider.
  const isModelSelectionLoading =
    (resolution.status === "pending" && !catalogWaitExpired) ||
    snapshotIsLoading ||
    selectedProviderIsLoading;
  const isAllModelsLoading = isModelSelectionLoading;

  const combinedInitialValues = useMemo(
    () => combineInitialValues(initialValues, initialServerId),
    [initialValues, initialServerId],
  );
  const resolutionIntentKey = useMemo(
    () => buildResolutionIntentKey(combinedInitialValues),
    [combinedInitialValues],
  );
  const snapshotQueryKey = useMemo(
    () => providersSnapshotQueryKey(formState.serverId, formState.workingDir),
    [formState.serverId, formState.workingDir],
  );
  const snapshotScopeKey = JSON.stringify(snapshotQueryKey);

  useEffect(() => {
    if (!isVisible || !isCreateFlow) {
      return;
    }

    authRefreshAttempts.current.clear();
    dispatch({ type: "REQUEST_RESOLUTION" });
  }, [isVisible, isCreateFlow, resolutionIntentKey]);

  useEffect(() => {
    setCatalogWaitExpired(false);
    if (resolution.status !== "pending") return;
    const timer = setTimeout(() => setCatalogWaitExpired(true), NEW_CHAT_CATALOG_WAIT_MS);
    return () => clearTimeout(timer);
  }, [resolution.status, snapshotScopeKey]);

  useEffect(() => {
    if (!isVisible || !isCreateFlow || resolution.status !== "pending") {
      return;
    }
    if (isPreferencesLoading || isNewChatDefaultLoading) {
      return;
    }
    const needsNewChatChoice =
      !combinedInitialValues?.provider &&
      !combinedInitialValues?.model &&
      !userModified.provider &&
      !userModified.model;
    // `useProvidersSnapshot` retains previous data while changing scope. Read
    // the exact key so a previous host or folder cannot determine this default.
    const scopeEntries = queryClient.getQueryData<{ entries?: ProviderSnapshotEntry[] }>(
      snapshotQueryKey,
    )?.entries;
    if (
      !hasSnapshotDataForResolution({
        serverId: formState.serverId,
        snapshotEntries: scopeEntries,
      })
    ) {
      return;
    }

    let cancelled = false;
    void (async () => {
      let entries = scopeEntries ?? [];
      if (needsNewChatChoice) {
        entries = await resolveFreshNewChatEntries({
          entries,
          explicitDefault: newChatDefault,
          scopeKey: snapshotScopeKey,
          attempts: authRefreshAttempts.current,
          refresh: refreshSnapshot,
          readCurrent: () =>
            queryClient.getQueryData<{ entries?: ProviderSnapshotEntry[] }>(snapshotQueryKey)
              ?.entries,
        });
        if (cancelled) return;
        if (
          isNewChatCatalogLoading(entries) &&
          !resolveExplicitNewChatModel(entries, newChatDefault) &&
          // Past the wait, choose as soon as one provider is ready; until then keep watching,
          // so a provider that finishes later is still picked.
          (!catalogWaitExpired ||
            !resolveNewChatModel({ entries, explicitDefault: newChatDefault }))
        )
          return;
      }
      const store = await loadHostProviderPreferences();
      if (cancelled) return;
      const definitions = buildProviderDefinitions(entries);
      const allowedProviderMap = buildProviderDefinitionMapForStatuses({
        snapshotEntries: entries,
        providerDefinitions: definitions,
        statuses: RESOLVABLE_PROVIDER_STATUSES,
      });
      const providerModelsByProvider = buildProviderModelsByProvider(entries);
      const catalog = entries.map((entry) => entry.provider);
      const ready = [...allowedProviderMap.keys()];
      const choice = formState.serverId
        ? resolveLaunchProvider({
            hostId: formState.serverId,
            context: "agent",
            store,
            readyProviderIds: ready,
            catalogProviderIds: catalog,
          })
        : null;
      let hostDefaultProvider: AgentProvider | null | undefined;
      if (choice?.reason === "default" && choice.selectedProviderId) {
        hostDefaultProvider = allowedProviderMap.has(choice.selectedProviderId as AgentProvider)
          ? (choice.selectedProviderId as AgentProvider)
          : null;
      } else if (choice?.visibleProviderId) {
        hostDefaultProvider = null;
      }
      dispatch({
        type: "COMPLETE_RESOLUTION",
        initialValues: combinedInitialValues,
        preferences,
        providerModelsByProvider,
        allowedProviderMap,
        hostDefaultProvider,
        newChatChoice: resolveNewChatModel({
          entries,
          explicitDefault: newChatDefault,
        }),
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [
    catalogWaitExpired,
    combinedInitialValues,
    formState.serverId,
    isCreateFlow,
    isPreferencesLoading,
    isNewChatDefaultLoading,
    isVisible,
    newChatDefault,
    preferences,
    queryClient,
    refreshSnapshot,
    snapshotQueryKey,
    snapshotScopeKey,
    userModified.provider,
    userModified.model,
    resolution.status,
    snapshotEntries,
  ]);

  const onlineServerIdsKey = onlineServerIds.join("|");
  useEffect(() => {
    const canAutoSelectServerId = shouldAutoSelectServerId({
      isVisible,
      isCreateFlow,
      isPreferencesLoading,
      userModifiedServerId: userModified.serverId,
      initialServerId: combinedInitialValues?.serverId,
      currentServerId: formState.serverId,
    });
    if (!canAutoSelectServerId) return;

    const candidate = onlineServerIds.find((id) => validServerIds.has(id)) ?? null;
    if (!candidate) return;

    dispatch({ type: "AUTO_SELECT_SERVER", candidateServerId: candidate });
  }, [
    combinedInitialValues?.serverId,
    isCreateFlow,
    isPreferencesLoading,
    isVisible,
    onlineServerIds,
    onlineServerIdsKey,
    formState.serverId,
    userModified.serverId,
    validServerIds,
  ]);

  const setSelectedServerIdFromUser = useCallback((value: string | null) => {
    dispatch({ type: "SET_SERVER_ID_FROM_USER", value });
  }, []);

  const setProviderAndModelFromUser = useCallback(
    (provider: AgentProvider, modelId: string) => {
      if (!selectableProviderDefinitionMap.has(provider)) {
        return;
      }
      const providerDef = selectableProviderDefinitionMap.get(provider);
      const providerModels = allProviderModels.get(provider) ?? null;
      const providerPrefs = preferenceOverlayRef.current.current().providerPreferences?.[provider];
      const normalizedModelId = normalizeSelectedModelId(modelId);
      const nextModelId = normalizedModelId || resolveDefaultModelId(providerModels);

      dispatch({
        type: "SET_PROVIDER_AND_MODEL_FROM_USER",
        provider,
        modelId,
        providerDef,
        providerModels,
        providerPrefs,
      });
      void updateCurrentPreferences((current) =>
        mergeSelectedComposerPreferences({
          preferences: current,
          provider,
          updates: {
            model: nextModelId || undefined,
          },
        }),
      );
    },
    [allProviderModels, selectableProviderDefinitionMap, updateCurrentPreferences],
  );

  const clearProviderSelectionFromUser = useCallback(() => {
    dispatch({ type: "CLEAR_PROVIDER_SELECTION_FROM_USER" });
  }, []);

  const applyProfileFromUser = useCallback(
    (profile: MaterializedAgentProfile) => {
      const provider = profile.provider as AgentProvider;
      if (!selectableProviderDefinitionMap.has(provider)) {
        return;
      }

      const previousProvider = formState.provider;
      const providerDef = selectableProviderDefinitionMap.get(provider);
      const providerModels = allProviderModels.get(provider) ?? null;
      const providerPrefs = preferenceOverlayRef.current.current().providerPreferences?.[provider];
      const action = {
        type: "APPLY_PROFILE_FROM_USER" as const,
        provider,
        modelId: profile.modelId,
        modeId: profile.modeId,
        thinkingOptionId: profile.thinkingOptionId,
        providerDef,
        providerModels,
        providerPrefs,
      };
      const nextState = resolveAgentForm({ form: formState, userModified, resolution }, action);
      const previousProviderModeIds = previousProvider
        ? (providerDefinitionMap.get(previousProvider)?.modes.map((mode) => mode.id) ?? [])
        : [];

      dispatch(action);
      void updateCurrentPreferences((current) => {
        const { model, modeId, thinkingOptionId } = nextState.form;
        return applyAgentProfilePreferences({
          preferences: current,
          previousProvider,
          previousProviderModeIds,
          provider,
          modelId: model,
          modeId,
          thinkingOptionId,
          featureValues: profile.featureValues,
        });
      }).catch((error) => {
        console.warn("[useAgentFormState] persist profile preference failed", error);
      });
    },
    [
      allProviderModels,
      formState,
      providerDefinitionMap,
      resolution,
      selectableProviderDefinitionMap,
      updateCurrentPreferences,
      userModified,
    ],
  );

  const setModeFromUser = useCallback(
    (modeId: string) => {
      dispatch({ type: "SET_MODE_FROM_USER", modeId });
      const provider = formState.provider;
      if (provider) {
        void updateCurrentPreferences((current) =>
          mergeSelectedComposerPreferences({
            preferences: current,
            provider,
            updates: {
              mode: modeId || undefined,
            },
          }),
        );
      }
    },
    [formState.provider, updateCurrentPreferences],
  );

  const setModelFromUser = useCallback(
    (modelId: string) => {
      const provider = formState.provider;
      const providerPrefs = provider
        ? preferenceOverlayRef.current.current().providerPreferences?.[provider]
        : undefined;
      dispatch({
        type: "SET_MODEL_FROM_USER",
        modelId,
        availableModels,
        providerPrefs,
      });
      if (provider) {
        const normalizedModelId = normalizeSelectedModelId(modelId);
        const nextModelId = normalizedModelId || resolveDefaultModelId(availableModels);
        void updateCurrentPreferences((current) =>
          mergeSelectedComposerPreferences({
            preferences: current,
            provider,
            updates: {
              model: nextModelId || undefined,
            },
          }),
        );
      }
    },
    [availableModels, formState.provider, updateCurrentPreferences],
  );

  const setThinkingOptionFromUser = useCallback(
    (thinkingOptionId: string) => {
      dispatch({ type: "SET_THINKING_OPTION_FROM_USER", thinkingOptionId });
      const { provider, model: modelId } = formState;
      if (provider && modelId) {
        void updateCurrentPreferences((current) =>
          mergeSelectedComposerPreferences({
            preferences: current,
            provider,
            updates: {
              thinkingByModel: {
                [modelId]: thinkingOptionId,
              },
            },
          }),
        );
      }
    },
    [formState, updateCurrentPreferences],
  );

  const setWorkingDir = useCallback((value: string) => {
    dispatch({ type: "SET_WORKING_DIR", value });
  }, []);

  const setWorkingDirFromUser = useCallback((value: string) => {
    dispatch({ type: "SET_WORKING_DIR_FROM_USER", value });
  }, []);

  const setSelectedServerId = useCallback((value: string | null) => {
    dispatch({ type: "SET_SERVER_ID", value });
  }, []);

  const refreshProviderModels = useCallback(
    (provider?: AgentProvider) => {
      void refreshSnapshot(provider ? [provider] : undefined);
    },
    [refreshSnapshot],
  );

  const refetchProviderModelsIfStale = useCallback(() => {
    refetchSnapshotIfStale(formState.provider);
  }, [formState.provider, refetchSnapshotIfStale]);

  const persistFormPreferences = useCallback(async () => {
    if (!formState.provider) {
      return;
    }
    await persistProviderPreferences({
      provider: formState.provider,
      formState,
      availableModels,
      updatePreferences: updateCurrentPreferences,
    });
  }, [availableModels, formState, updateCurrentPreferences]);

  const agentDefinition = formState.provider
    ? providerDefinitionMap.get(formState.provider)
    : undefined;
  const effectiveModel = resolveEffectiveModel(availableModels, formState.model);
  const availableThinkingOptionsRaw = effectiveModel?.thinkingOptions;
  const availableThinkingOptions = useMemo(
    () => availableThinkingOptionsRaw ?? [],
    [availableThinkingOptionsRaw],
  );
  const isModelLoading = isModelSelectionLoading;
  const modelError = snapshotError;

  const workingDirIsEmpty = !formState.workingDir.trim();
  // A mode remembered from another provider (Claude's "auto" on Pi) is not sent: once the
  // selected provider's modes are known, a mode it does not offer means its default.
  const selectedMode = modeForSelectedProvider({
    modeId: formState.modeId,
    modesKnown: Boolean(snapshotSelectedEntry) && !selectedProviderIsLoading,
    modeOptions,
  });

  return useMemo(
    () => ({
      selectedServerId: formState.serverId,
      setSelectedServerId,
      setSelectedServerIdFromUser,
      selectedProvider: formState.provider,
      selectedMode,
      setModeFromUser,
      selectedModel: formState.model,
      setModelFromUser,
      selectedThinkingOptionId: formState.thinkingOptionId,
      setThinkingOptionFromUser,
      workingDir: formState.workingDir,
      setWorkingDir,
      setWorkingDirFromUser,
      providerDefinitions,
      providerDefinitionMap,
      agentDefinition,
      allProviderEntries,
      modeOptions,
      availableModels: availableModels ?? [],
      allProviderModels,
      modelSelectorProviders,
      isAllModelsLoading,
      isProviderModelsRefreshing: snapshotIsRefreshing,
      availableThinkingOptions,
      isModelLoading,
      modelError,
      refreshProviderModels,
      refetchProviderModelsIfStale,
      setProviderAndModelFromUser,
      applyProfileFromUser,
      clearProviderSelectionFromUser,
      workingDirIsEmpty,
      persistFormPreferences,
    }),
    [
      formState.serverId,
      formState.provider,
      selectedMode,
      formState.model,
      formState.thinkingOptionId,
      formState.workingDir,
      setSelectedServerId,
      setSelectedServerIdFromUser,
      setModeFromUser,
      setModelFromUser,
      setThinkingOptionFromUser,
      setWorkingDir,
      setWorkingDirFromUser,
      providerDefinitions,
      providerDefinitionMap,
      agentDefinition,
      allProviderEntries,
      modeOptions,
      availableModels,
      allProviderModels,
      modelSelectorProviders,
      isAllModelsLoading,
      snapshotIsRefreshing,
      availableThinkingOptions,
      isModelLoading,
      modelError,
      refreshProviderModels,
      refetchProviderModelsIfStale,
      setProviderAndModelFromUser,
      applyProfileFromUser,
      clearProviderSelectionFromUser,
      workingDirIsEmpty,
      persistFormPreferences,
    ],
  );
}

export type CreateAgentInitialValues = FormInitialValues;

/** The mode to send: the remembered one only while the selected provider offers it. */
export function modeForSelectedProvider(input: {
  modeId: string;
  modesKnown: boolean;
  modeOptions: readonly AgentMode[];
}): string {
  if (!input.modeId || !input.modesKnown) return input.modeId;
  return input.modeOptions.some((mode) => mode.id === input.modeId) ? input.modeId : "";
}
