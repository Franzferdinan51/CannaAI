import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import { settingsAPI } from './api-client';
import {
  Settings,
  AIProviderType,
  AIModel,
  TestConnectionResponse,
  SettingsTab,
  SettingsUIState,
  LMStudioResponse
} from './types';

interface SettingsStore extends SettingsUIState {
  // Data state
  settings: Settings | null;
  defaultSettings: Settings | null;
  availableModels: Record<AIProviderType, AIModel[]>;
  lmStudioData: LMStudioResponse | null;

  // Actions
  loadSettings: () => Promise<void>;
  saveSettings: () => Promise<void>;
  resetSettings: () => Promise<void>;
  updateSettings: (updates: Partial<Settings>) => void;
  setActiveTab: (tab: SettingsTab) => void;
  setSelectedProvider: (provider: AIProviderType | null) => void;

  // AI Provider actions
  switchProvider: (provider: AIProviderType) => Promise<void>;
  updateProviderConfig: (provider: AIProviderType, config: any) => Promise<void>;
  testProviderConnection: (provider: AIProviderType, config?: any) => Promise<void>;
  testAllProviders: () => Promise<void>;
  updateJobModels: (jobModels: { chatModel: string; visionModel: string; agentModel: string }) => Promise<void>;
  loadProviderModels: (provider: AIProviderType, config?: any) => Promise<void>;

  // LM Studio actions
  loadLMStudioModels: (url?: string, apiKey?: string) => Promise<boolean>;
  saveLMStudioUrl: (url: string, options?: { suppressError?: boolean; apiKey?: string }) => Promise<boolean>;

  // Utility actions
  exportSettings: (format: 'json' | 'csv') => Promise<void>;
  importSettings: (file: File) => Promise<void>;
  clearError: () => void;
  clearSuccess: () => void;

  // Validation
  validateProviderConfig: (provider: AIProviderType, config: any) => boolean;
  hasUnsavedChanges: () => boolean;
}

const createDefaultSettings = (): Settings => ({
  aiProvider: 'lm-studio',
  lmStudio: {
    url: 'http://localhost:1234',
    apiKey: '',
    // Blank means discover the currently available LM Studio chat model.
    // A configured value is treated as an explicit model override.
    model: '',
    connected: false,
  },
  openRouter: {
    apiKey: '',
    model: 'meta-llama/llama-3.1-8b-instruct:free',
    baseUrl: 'https://openrouter.ai/api/v1',
    connected: false,
  },
  openai: {
    apiKey: '',
    model: '',
    baseUrl: 'https://api.openai.com/v1',
    connected: false,
  },
  gemini: {
    apiKey: '',
    model: 'gemini-2.0-flash-exp',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    connected: false,
  },
  groq: {
    apiKey: '',
    model: 'llama-3.3-70b-versatile',
    baseUrl: 'https://api.groq.com/openai/v1',
    connected: false,
  },
  grok: {
    model: 'grok-4.20-0309-reasoning',
    baseUrl: 'openclaw://xai',
    connected: false,
    managedAuth: true,
    description: 'Grok through your OpenClaw-managed xAI OAuth session',
  },
  openclaw: {
    model: '',
    baseUrl: 'openclaw://gateway/acp',
    transport: 'acp',
    connected: false,
    managedAuth: true,
    description: 'Uses the connected OpenClaw agent and its active provider',
  },
  hermes: {
    model: '',
    baseUrl: 'http://127.0.0.1:8642/v1',
    transport: 'hermes-api-server',
    connected: false,
    managedAuth: true,
    description: 'Uses the connected Hermes Agent and its active provider',
  },
  anthropic: {
    apiKey: '',
    model: 'claude-3-5-sonnet-20241022',
    baseUrl: 'https://ai.gigamind.dev/claude-code',
    connected: false,
  },
  custom: {
    displayName: 'Custom endpoint',
    baseUrl: '',
    apiKey: '',
    model: '',
    connected: false,
  },
  jobModels: {
    chatModel: '',
    visionModel: '',
    agentModel: '',
  },
  providerHealth: {},
  notifications: {
    enabled: true,
    sound: false,
    desktop: true,
    email: false,
    notificationTypes: [
      {
        id: 'system_alerts',
        name: 'System Alerts',
        category: 'system',
        enabled: true,
        level: 'warning',
      },
      {
        id: 'analysis_complete',
        name: 'Analysis Complete',
        category: 'analysis',
        enabled: true,
        level: 'success',
      },
      {
        id: 'automation_triggered',
        name: 'Automation Triggered',
        category: 'automation',
        enabled: true,
        level: 'info',
      },
    ],
  },
  units: {
    temperature: 'fahrenheit',
    weight: 'grams',
    distance: 'centimeters',
    pressure: 'psi',
    light: 'lux',
  },
  system: {
    darkMode: true,
    autoSave: true,
    autoSaveInterval: 5,
    dataRetention: 30,
    debugMode: false,
    betaFeatures: false,
    language: 'en',
    timezone: 'UTC',
  },
  display: {
    compactMode: false,
    showNotifications: true,
    showStatusBar: true,
    animationsEnabled: true,
    chartRefreshRate: 30,
    itemsPerPage: 10,
    dateFormat: 'YYYY-MM-DD',
    timeFormat: '24h',
  },
  data: {
    exportFormat: 'json',
    backupEnabled: true,
    backupInterval: 24,
    cloudSync: false,
    compressionEnabled: true,
    dataValidation: true,
    cachingEnabled: true,
    cacheSize: 100,
  },
  integrations: {
    apiEndpoints: [],
    webhooks: [],
    thirdPartyServices: [],
    securitySettings: {
      apiRateLimit: 100,
      enableCORS: true,
      allowedOrigins: ['http://localhost:3000'],
      requireAuthentication: false,
      sessionTimeout: 60,
      encryptionEnabled: true,
      auditLogging: false,
    },
  },
});

// A background discovery request may still be waiting on a local service when
// the user starts a newer manual probe. Only the newest request may update the
// connection state, so a slow response cannot overwrite the user's result.
let lmStudioRequestSequence = 0;

// The server intentionally returns only the settings it has stored. Older
// installs therefore do not contain newer UI sections (or notificationTypes).
// Normalize at the boundary so every settings panel can safely render and the
// UI remains forward-compatible with existing databases.
const normalizeSettings = (value: Partial<Settings>): Settings => {
  const defaults = createDefaultSettings();
  const source = value as any;
  return {
    ...defaults,
    ...source,
    lmStudio: { ...defaults.lmStudio, ...source.lmStudio },
    openRouter: { ...defaults.openRouter, ...source.openRouter },
    openai: { ...defaults.openai, ...source.openai },
    gemini: { ...defaults.gemini, ...source.gemini },
    groq: { ...defaults.groq, ...source.groq },
    grok: { ...defaults.grok, ...source.grok },
    openclaw: { ...defaults.openclaw, ...source.openclaw },
    hermes: { ...defaults.hermes, ...source.hermes },
    anthropic: { ...defaults.anthropic, ...source.anthropic },
    custom: { ...defaults.custom, ...source.custom },
    jobModels: { ...defaults.jobModels, ...source.jobModels },
    providerHealth: source.providerHealth && typeof source.providerHealth === 'object' ? source.providerHealth : defaults.providerHealth,
    effectiveVisionModel: source.effectiveVisionModel,
    notifications: {
      ...defaults.notifications,
      ...source.notifications,
      notificationTypes: source.notifications?.notificationTypes || defaults.notifications.notificationTypes,
    },
    units: { ...defaults.units, ...source.units },
    system: { ...defaults.system, ...source.system },
    display: { ...defaults.display, ...source.display },
    data: { ...defaults.data, ...source.data },
    integrations: { ...defaults.integrations, ...source.integrations },
  };
};

export const useSettingsStore = create<SettingsStore>()(
  devtools(
    persist(
      (set, get) => ({
        // Initial state
        settings: null,
        defaultSettings: createDefaultSettings(),
        availableModels: {} as Record<AIProviderType, AIModel[]>,
        lmStudioData: null,
        isLoading: false,
        isLoadingProviderModels: false,
        isLoadingLMStudio: false,
        isSaving: false,
        isTesting: false,
        hasChanges: false,
        error: '',
        success: '',
        activeTab: 'ai-providers',
        selectedProvider: null,
        testResult: null,

        // Core actions
        loadSettings: async () => {
          set({ isLoading: true, error: '' });
          try {
            const settings = normalizeSettings(await settingsAPI.getSettings());
            set({
              settings,
              defaultSettings: settings,
              hasChanges: false,
              selectedProvider: settings.aiProvider,
              isLoading: false
            });
          } catch (error) {
            const cachedSettings = get().settings;
            const fallbackSettings = cachedSettings || createDefaultSettings();
            set({
              // Keep Settings usable when the backend is unavailable on a
              // fresh install. Never replace an existing cached snapshot.
              settings: fallbackSettings,
              defaultSettings: cachedSettings ? get().defaultSettings : fallbackSettings,
              selectedProvider: fallbackSettings.aiProvider,
              hasChanges: false,
              error: error instanceof Error ? error.message : 'Failed to load settings',
              isLoading: false
            });
          }
        },

        saveSettings: async () => {
          const { settings } = get();
          if (!settings) return;

          set({ isSaving: true, error: '' });
          try {
            await settingsAPI.batchUpdateSettings(settings);
            set({
              defaultSettings: { ...settings },
              hasChanges: false,
              isSaving: false,
              success: 'Settings saved successfully'
            });
          } catch (error) {
            set({
              error: error instanceof Error ? error.message : 'Failed to save settings',
              isSaving: false
            });
          }
        },

        resetSettings: async () => {
          const defaultSettings = createDefaultSettings();
          set({ isSaving: true, error: '', success: '' });
          try {
            await settingsAPI.batchUpdateSettings(defaultSettings);
            set({ settings: defaultSettings, defaultSettings: { ...defaultSettings }, hasChanges: false, isSaving: false, success: 'Settings reset to defaults' });
          } catch (error) {
            set({ isSaving: false, error: error instanceof Error ? error.message : 'Failed to reset settings' });
            throw error;
          }
        },

        updateSettings: (updates) => {
          const { settings } = get();
          if (settings) {
            set({
              settings: { ...settings, ...updates },
              hasChanges: true
            });
          }
        },

        setActiveTab: (tab) => set({ activeTab: tab }),
        setSelectedProvider: (provider) => set({ selectedProvider: provider }),

        // AI Provider actions
        switchProvider: async (provider) => {
          set({ isSaving: true, error: '' });
          try {
            await settingsAPI.switchProvider(provider);
            const { settings } = get();
            if (settings) {
              const nextSettings = { ...settings, aiProvider: provider };
              const { defaultSettings } = get();
              set({
                settings: nextSettings,
                defaultSettings: defaultSettings ? { ...defaultSettings, aiProvider: provider } : nextSettings,
                selectedProvider: provider,
                hasChanges: Boolean(defaultSettings && JSON.stringify(nextSettings) !== JSON.stringify({ ...defaultSettings, aiProvider: provider })),
                isSaving: false,
                success: `Switched to ${provider}`
              });
            }
          } catch (error) {
            set({
              error: error instanceof Error ? error.message : 'Failed to switch provider',
              isSaving: false
            });
          }
        },

        updateProviderConfig: async (provider, config) => {
          set({ isSaving: true, error: '' });
          try {
            await settingsAPI.updateProviderConfig(provider, config);
            const { settings } = get();
            if (settings) {
              const providerKey = provider === 'lm-studio' ? 'lmStudio' :
                               provider === 'openrouter' ? 'openRouter' :
                               provider;
              const nextSettings = {
                ...settings,
                [providerKey]: {
                  ...(settings as any)[providerKey] || {},
                  ...config,
                }
              } as Settings;
              const { defaultSettings } = get();
              set({
                settings: nextSettings,
                defaultSettings: defaultSettings ? { ...defaultSettings, [providerKey]: (nextSettings as any)[providerKey] } : nextSettings,
                hasChanges: Boolean(defaultSettings && JSON.stringify(nextSettings) !== JSON.stringify({ ...defaultSettings, [providerKey]: nextSettings[providerKey] })),
                isSaving: false,
                success: `${provider} configuration updated`
              });
            }
          } catch (error) {
            set({
              error: error instanceof Error ? error.message : 'Failed to update provider config',
              isSaving: false
            });
          }
        },

        testProviderConnection: async (provider, config) => {
          set({ isTesting: true, error: '', testResult: null });
          try {
            const result = await settingsAPI.testConnection(provider, config);
            const current = get().settings;
            const providerHealth = result.providerHealth
              || (result.health && current ? { ...current.providerHealth, [provider]: result.health } : current?.providerHealth);
            set({
              testResult: result,
              isTesting: false,
              ...(current && providerHealth
                ? { settings: { ...current, providerHealth }, defaultSettings: get().defaultSettings ? { ...get().defaultSettings!, providerHealth } : current }
                : {}),
            });
          } catch (error) {
            set({
              error: error instanceof Error ? error.message : 'Failed to test connection',
              isTesting: false,
              testResult: {
                success: false,
                message: 'Connection test failed',
                details: { error: error instanceof Error ? error.message : 'Unknown error' },
              }
            });
          }
        },

        testAllProviders: async () => {
          set({ isTesting: true, error: '' });
          try {
            const result = await settingsAPI.testAllProviders();
            const current = get().settings;
            set({
              isTesting: false,
              ...(current && result.providerHealth
                ? {
                    settings: { ...current, providerHealth: result.providerHealth },
                    defaultSettings: get().defaultSettings ? { ...get().defaultSettings!, providerHealth: result.providerHealth } : current,
                  }
                : {}),
              success: 'Tested all configured providers',
            });
          } catch (error) {
            set({
              error: error instanceof Error ? error.message : 'Failed to test all providers',
              isTesting: false,
            });
          }
        },

        updateJobModels: async (jobModels) => {
          set({ isSaving: true, error: '' });
          try {
            const result = await settingsAPI.updateJobModels(jobModels);
            const current = get().settings;
            if (current) {
              const nextSettings = {
                ...current,
                jobModels: result.jobModels || jobModels,
                effectiveVisionModel: result.effectiveVisionModel || current.effectiveVisionModel,
              };
              const defaults = get().defaultSettings;
              set({
                settings: nextSettings,
                defaultSettings: defaults ? { ...defaults, jobModels: nextSettings.jobModels, effectiveVisionModel: nextSettings.effectiveVisionModel } : nextSettings,
                hasChanges: false,
                isSaving: false,
                success: 'Per-job model picks saved',
              });
            } else {
              set({ isSaving: false });
            }
          } catch (error) {
            set({
              error: error instanceof Error ? error.message : 'Failed to update per-job model picks',
              isSaving: false,
            });
          }
        },

        loadProviderModels: async (provider, config) => {
          set({ isLoadingProviderModels: true, error: '' });
          try {
            const response = await settingsAPI.getProviderModels(provider, config);
            const { availableModels } = get();
            set({
              availableModels: { ...availableModels, [provider]: response.models },
              isLoadingProviderModels: false
            });
          } catch (error) {
            set({
              error: error instanceof Error ? error.message : 'Failed to load models',
              isLoadingProviderModels: false
            });
          }
        },

        // LM Studio actions
        loadLMStudioModels: async (url, apiKey) => {
          const requestSequence = ++lmStudioRequestSequence;
          set({ isLoadingLMStudio: true, error: '' });
          try {
            const response = await settingsAPI.getLMStudioModels(url, apiKey);
            if (requestSequence !== lmStudioRequestSequence) return false;
            set({ lmStudioData: response, isLoadingLMStudio: false });
            return true;
          } catch (error) {
            if (requestSequence !== lmStudioRequestSequence) return false;
            set({
              // Do not leave a previous successful response marked as
              // connected after a failed refresh or URL probe.
              lmStudioData: null,
              error: error instanceof Error ? error.message : 'Failed to load LM Studio models',
              isLoadingLMStudio: false
            });
            return false;
          }
        },

        saveLMStudioUrl: async (url, options) => {
          const { settings } = get();
          if (!settings) return false;

          set({ isSaving: true, error: '' });
          try {
            const apiKey = options?.apiKey ?? settings.lmStudio.apiKey;
            await settingsAPI.saveLMStudioUrl({ ...settings.lmStudio, url, apiKey });
            const nextSettings = {
              ...settings,
              lmStudio: { ...settings.lmStudio, url, apiKey }
            };
            const { defaultSettings } = get();
            const nextDefaults = defaultSettings
              ? { ...defaultSettings, lmStudio: { ...defaultSettings.lmStudio, url } }
              : nextSettings;
            set({
              settings: nextSettings,
              defaultSettings: nextDefaults,
              // The URL was persisted by this action. Preserve the dirty
              // state only for unrelated edits made in the same session.
              hasChanges: JSON.stringify(nextSettings) !== JSON.stringify(nextDefaults),
              isSaving: false,
              success: 'LM Studio URL saved'
            });
            return true;
          } catch (error) {
            set({
              error: options?.suppressError ? '' : (error instanceof Error ? error.message : 'Failed to save LM Studio URL'),
              isSaving: false
            });
            return false;
          }
        },

        exportSettings: async (format) => {
          try {
            const blob = await settingsAPI.exportSettings(format);
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `cannai-settings.${format}`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            // Let the browser start the download before releasing the blob.
            window.setTimeout(() => URL.revokeObjectURL(url), 0);

            set({ success: `Settings exported as ${format.toUpperCase()}` });
          } catch (error) {
            set({ error: error instanceof Error ? error.message : 'Failed to export settings' });
          }
        },

        importSettings: async (file) => {
          try {
            await settingsAPI.importSettings(file);
            await get().loadSettings();
            set({ success: 'Settings imported successfully' });
          } catch (error) {
            set({ error: error instanceof Error ? error.message : 'Failed to import settings' });
          }
        },

        clearError: () => set({ error: '' }),
        clearSuccess: () => set({ success: '' }),

        validateProviderConfig: (provider, config) => {
          switch (provider) {
            case 'lm-studio':
              // An empty model means automatic discovery: LM Studio may have
              // any loaded chat/vision model, so selecting one is optional.
              return !!config.url;
            case 'openrouter':
            case 'openai':
            case 'gemini':
            case 'groq':
            case 'anthropic':
              return !!config.apiKey && !!config.model;
            case 'grok':
            case 'openclaw':
            case 'hermes':
              return !!config.baseUrl;
            case 'custom':
              // Base URL is the one required field: local OpenAI-compatible
              // endpoints often need no key, and the model can be picked
              // from the fetched catalog.
              return !!config.baseUrl;
            default:
              return false;
          }
        },

        hasUnsavedChanges: () => {
          const { settings, defaultSettings } = get();
          return !!(settings && defaultSettings && JSON.stringify(settings) !== JSON.stringify(defaultSettings));
        },
      }),
      {
        // Schema changed as provider integrations were added. Use a new
        // storage key so older persisted settings cannot hydrate incompatible
        // component state and crash the Settings route (React #130).
        name: 'cannai-settings-store-v2',
        version: 1,
        migrate: (persistedState: any, version) => {
          if (version === 0 && persistedState?.settings?.lmStudio?.model === 'llama-3-8b-instruct') {
            return {
              ...persistedState,
              settings: {
                ...persistedState.settings,
                lmStudio: { ...persistedState.settings.lmStudio, model: '' },
              },
            };
          }
          return persistedState;
        },
        partialize: (state) => ({
          settings: state.settings,
          defaultSettings: state.defaultSettings,
          activeTab: state.activeTab,
        }),
      }
    ),
    {
      name: 'cannai-settings-store',
    }
  )
);
