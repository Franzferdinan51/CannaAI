import axios, { AxiosResponse } from 'axios';
import {
  Settings,
  SettingsAPIResponse,
  TestConnectionResponse,
  GetModelsResponse,
  LMStudioResponse,
  LMStudioConfig,
  AIProviderType
} from './types';
import { API_ORIGIN } from '../../lib/api-origin';
import { getLogger } from '../../lib/logger-browser';

// API base URL - adjust as needed for your environment
const API_BASE_URL = API_ORIGIN;
const SETTINGS_INIT_TIMEOUT_MS = 15000;
// Local providers may need to wake a JIT model or initialize a large vision
// model before replying. A short browser timeout incorrectly reports that
// healthy provider as a network failure.
const LOCAL_PROVIDER_TIMEOUT_MS = 60000;

// Mirrors the backend mask (settings-security.ts): a masked placeholder
// seeded from a GET response must never be sent back as a real credential.
function isMaskedValue(value: string): boolean {
  return value === '********' || (value.length > 7 && value.includes('***'));
}

/**
 * Save responses carry `persistence: 'database' | 'memory'`. Memory-only
 * means the database write failed/timed out and the change is lost on
 * restart — surface that instead of letting the UI toast success.
 */
function assertPersisted(data: SettingsAPIResponse, label: string): void {
  if (data?.persistence && data.persistence !== 'database') {
    throw new Error(`${label} saved in memory only — database persistence failed, so it will be lost on restart.`);
  }
}

class SettingsAPIClient {
  private api = axios.create({
    baseURL: API_BASE_URL,
    // Settings initialization may wait on a cold local SQLite/agent stack;
    // avoid turning a slow but healthy local service into a network error.
    timeout: 60000,
    headers: {
      'Content-Type': 'application/json',
    },
  });

  constructor() {
    // Add request interceptor for error handling
    this.api.interceptors.response.use(
      (response) => response,
      (error) => {
        getLogger().error('settings_api_error', { error: error instanceof Error ? error.message : 'unknown' });
        throw this.handleError(error);
      }
    );
  }

  async providerAuth(provider: string, action: 'start' | 'status' | 'log' = 'start'): Promise<any> {
    const response = await this.api.post('/api/provider-auth', { provider, action });
    if (!response.data.success) throw new Error(response.data.error || 'OAuth operation failed');
    return response.data;
  }

  private handleError(error: any): Error {
    if (error.response) {
      // Server responded with error status
      const message = error.response.data?.error || error.response.data?.message || error.response.statusText || 'Server error';
      return new Error(`API Error (${error.response.status}): ${message}`);
    } else if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' || /timeout/i.test(error.message || '')) {
      return new Error('Request timed out. Confirm the local service is running and try again.');
    } else if (error.request) {
      // Request was made but no response received
      return new Error('Network error: Unable to reach the CannaAI server. Confirm it is running and try again.');
    } else {
      // Something else happened
      return new Error(`Request error: ${error.message}`);
    }
  }

  /**
   * Fetch all settings
   */
  async getSettings(): Promise<Settings> {
    try {
      const response: AxiosResponse<SettingsAPIResponse> = await this.api.get('/api/settings', {
        // Initial rendering should fail over to local defaults promptly when
        // the backend is down; mutation requests retain the client timeout.
        timeout: SETTINGS_INIT_TIMEOUT_MS,
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch settings');
      }

      return {
        ...response.data.settings!,
        effectiveVisionModel: response.data.effectiveVisionModel,
      };
    } catch (error) {
      getLogger().error('failed_to_fetch_settings', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching settings');
    }
  }

  /**
   * Switch AI provider
   */
  async switchProvider(provider: AIProviderType): Promise<void> {
    try {
      const response: AxiosResponse<SettingsAPIResponse> = await this.api.post('/api/settings', {
        action: 'switch_provider',
        provider,
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to switch provider');
      }
      assertPersisted(response.data, 'Provider switch');
    } catch (error) {
      getLogger().error('failed_to_switch_provider', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error switching provider');
    }
  }

  /**
   * Update provider configuration
   */
  async updateProviderConfig(provider: AIProviderType, config: any): Promise<void> {
    try {
      const response: AxiosResponse<SettingsAPIResponse> = await this.api.post('/api/settings', {
        action: 'update_provider',
        provider,
        config,
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to update provider config');
      }
      assertPersisted(response.data, 'Provider settings');
    } catch (error) {
      getLogger().error('failed_to_update_provider_config', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error updating provider config');
    }
  }

  /**
   * Test connection to AI provider
   */
  async testConnection(provider: AIProviderType, config?: any): Promise<TestConnectionResponse> {
    try {
      const response: AxiosResponse<TestConnectionResponse> = await this.api.post('/api/settings', {
        action: 'test_connection',
        provider,
        ...(config ? { config } : {}),
      }, { timeout: provider === 'lm-studio' ? LOCAL_PROVIDER_TIMEOUT_MS : 15000 });

      return response.data;
    } catch (error) {
      getLogger().error('failed_to_test_connection', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error testing connection');
    }
  }

  /**
   * Test every configured provider (server runs the probes sequentially
   * and persists the per-provider health readings).
   */
  async testAllProviders(): Promise<TestConnectionResponse> {
    try {
      const response: AxiosResponse<TestConnectionResponse> = await this.api.post('/api/settings', {
        action: 'test_all_providers',
      }, { timeout: LOCAL_PROVIDER_TIMEOUT_MS });

      return response.data;
    } catch (error) {
      getLogger().error('failed_to_test_all_providers', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error testing all providers');
    }
  }

  /**
   * Save per-job model picks (chat / vision / agents).
   */
  async updateJobModels(jobModels: { chatModel: string; visionModel: string; agentModel: string }): Promise<SettingsAPIResponse> {
    try {
      const response: AxiosResponse<SettingsAPIResponse> = await this.api.post('/api/settings', {
        action: 'update_job_models',
        config: jobModels,
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to update per-job model picks');
      }
      assertPersisted(response.data, 'Per-job model picks');
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_update_job_models', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error updating per-job model picks');
    }
  }

  /**
   * Get available models for a provider
   */
  async getProviderModels(provider: AIProviderType, config?: any): Promise<GetModelsResponse> {
    try {
      const response: AxiosResponse<GetModelsResponse> = await this.api.post('/api/settings', {
        action: 'get_models',
        provider,
        ...(config ? { config } : {}),
      }, { timeout: provider === 'lm-studio' ? LOCAL_PROVIDER_TIMEOUT_MS : 10000 });

      return response.data;
    } catch (error) {
      getLogger().error('failed_to_get_provider_models', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error getting provider models');
    }
  }

  /**
   * Update notification settings
   */
  async updateNotificationSettings(config: any): Promise<void> {
    try {
      const response: AxiosResponse<SettingsAPIResponse> = await this.api.post('/api/settings', {
        action: 'update_notifications',
        config,
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to update notification settings');
      }
      assertPersisted(response.data, 'Notification settings');
    } catch (error) {
      getLogger().error('failed_to_update_notification_settings', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error updating notification settings');
    }
  }

  /**
   * Update unit settings
   */
  async updateUnitSettings(config: any): Promise<void> {
    try {
      const response: AxiosResponse<SettingsAPIResponse> = await this.api.post('/api/settings', {
        action: 'update_units',
        config,
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to update unit settings');
      }
      assertPersisted(response.data, 'Unit settings');
    } catch (error) {
      getLogger().error('failed_to_update_unit_settings', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error updating unit settings');
    }
  }

  /**
   * Get LM Studio models
   */
  async getLMStudioModels(url?: string, apiKey?: string): Promise<LMStudioResponse> {
    try {
      const searchUrl = url ? `?url=${encodeURIComponent(url)}` : '';
      // Model discovery can wake a JIT-loaded local model. Match the server
      // probe budget so a healthy LM Studio instance is not reported as a
      // browser network error at exactly 20 seconds.
      const trimmedKey = apiKey?.trim();
      const response: AxiosResponse<LMStudioResponse> = await this.api.get(`/api/lmstudio/models${searchUrl}`, {
        timeout: LOCAL_PROVIDER_TIMEOUT_MS,
        ...(trimmedKey && !isMaskedValue(trimmedKey) ? { headers: { 'X-LM-Studio-API-Key': trimmedKey } } : {}),
      });

      return response.data;
    } catch (error) {
      getLogger().error('failed_to_get_lm_studio_models', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error getting LM Studio models');
    }
  }

  /**
   * Save LM Studio URL
   */
  async saveLMStudioUrl(config: LMStudioConfig): Promise<void> {
    try {
      await this.updateProviderConfig('lm-studio', config);
    } catch (error) {
      getLogger().error('failed_to_save_lm_studio_url', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error saving LM Studio URL');
    }
  }

  /**
   * Get AI providers status
   */
  async getAIProvidersStatus(baseUrl?: string): Promise<any> {
    try {
      const response: AxiosResponse<any> = await this.api.get('/api/ai/providers', {
        params: baseUrl?.trim() ? { baseUrl: baseUrl.trim() } : undefined,
      });
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_get_ai_providers_status', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error getting AI providers status');
    }
  }

  /**
   * Test AI provider with specific model
   */
  async testAIProvider(providerId: string, modelId: string): Promise<TestConnectionResponse> {
    try {
      // `/api/ai/providers` is a read-only registry endpoint. Use the
      // implemented settings contract for connection tests; keep modelId in
      // the request for forwards compatibility with provider-specific tests.
      const response: AxiosResponse<TestConnectionResponse> = await this.api.post('/api/settings', {
        action: 'test_connection',
        provider: providerId === 'lmstudio' ? 'lm-studio' : providerId,
        modelId,
      });

      return response.data;
    } catch (error) {
      getLogger().error('failed_to_test_ai_provider', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error testing AI provider');
    }
  }

  /**
   * Batch update settings
   */
  async batchUpdateSettings(updates: Partial<Settings>): Promise<void> {
    try {
      // Updates are sent sequentially: the settings are saved against one
      // mutable server-side object, so parallel POSTs can race and drop
      // sections. Thunks keep earlier sections from starting early.
      const tasks: Array<() => Promise<void>> = [];

      if (updates.notifications) {
        tasks.push(() => this.updateNotificationSettings(updates.notifications!));
      }

      if (updates.units) {
        tasks.push(() => this.updateUnitSettings(updates.units!));
      }

      for (const section of ['system', 'display', 'data', 'integrations'] as const) {
        if (updates[section]) {
          tasks.push(() => this.updateSettingsSection(section, updates[section]));
        }
      }

      // Handle provider updates
      if (updates.aiProvider) {
        tasks.push(() => this.switchProvider(updates.aiProvider!));
      }
      if (updates.lmStudio) {
        tasks.push(() => this.updateProviderConfig('lm-studio', updates.lmStudio!));
      }
      if (updates.openRouter) {
        tasks.push(() => this.updateProviderConfig('openrouter', updates.openRouter!));
      }
      if (updates.openai) {
        tasks.push(() => this.updateProviderConfig('openai', updates.openai!));
      }
      if (updates.gemini) {
        tasks.push(() => this.updateProviderConfig('gemini', updates.gemini!));
      }
      if (updates.groq) {
        tasks.push(() => this.updateProviderConfig('groq', updates.groq!));
      }
      if (updates.anthropic) {
        tasks.push(() => this.updateProviderConfig('anthropic', updates.anthropic!));
      }
      if (updates.grok) {
        tasks.push(() => this.updateProviderConfig('grok', updates.grok!));
      }
      if (updates.openclaw) {
        tasks.push(() => this.updateProviderConfig('openclaw', updates.openclaw!));
      }
      if (updates.hermes) {
        tasks.push(() => this.updateProviderConfig('hermes', updates.hermes!));
      }
      if (updates.custom) {
        tasks.push(() => this.updateProviderConfig('custom', updates.custom!));
      }
      if (updates.jobModels) {
        tasks.push(async () => { await this.updateJobModels(updates.jobModels!); });
      }

      for (const task of tasks) {
        await task();
      }
    } catch (error) {
      getLogger().error('failed_to_batch_update_settings', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error batch updating settings');
    }
  }

  private async updateSettingsSection(section: 'system' | 'display' | 'data' | 'integrations', config: any): Promise<void> {
    const response: AxiosResponse<SettingsAPIResponse> = await this.api.post('/api/settings', {
      action: 'update_section',
      config: { section, values: config },
    });
    if (!response.data.success) {
      throw new Error(response.data.error || `Failed to update ${section} settings`);
    }
    assertPersisted(response.data, `${section} settings`);
  }

  /**
   * Export settings
   */
  async exportSettings(format: 'json' | 'csv' = 'json'): Promise<Blob> {
    try {
      const settings = await this.getSettings();

      if (format === 'json') {
        return new Blob([JSON.stringify(settings, null, 2)], {
          type: 'application/json',
        });
      } else {
        // CSV export would need more complex logic
        // For now, convert to JSON and format as CSV
        const csv = this.convertSettingsToCSV(settings);
        return new Blob([csv], {
          type: 'text/csv',
        });
      }
    } catch (error) {
      getLogger().error('failed_to_export_settings', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error exporting settings');
    }
  }

  /**
   * Import settings
   */
  async importSettings(file: File): Promise<void> {
    try {
      const text = await file.text();
      const settings = JSON.parse(text);

      // Validate settings structure
      if (!this.validateSettings(settings)) {
        throw new Error('Invalid settings file format');
      }

      await this.batchUpdateSettings(settings);
    } catch (error) {
      getLogger().error('failed_to_import_settings', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error importing settings');
    }
  }

  private validateSettings(settings: any): boolean {
    // Basic validation - check for required top-level properties
    return (
      typeof settings === 'object' &&
      settings !== null &&
      typeof settings.aiProvider === 'string' &&
      typeof settings.lmStudio === 'object' &&
      typeof settings.openRouter === 'object'
    );
  }

  private convertSettingsToCSV(settings: Settings): string {
    // Simple CSV conversion - in a real implementation, you'd want more sophisticated handling
    const headers = ['Category', 'Setting', 'Value'];
    const rows: string[][] = [headers];

    // Add settings rows
    rows.push(['AI Provider', 'Default Provider', settings.aiProvider]);
    rows.push(['LM Studio', 'URL', settings.lmStudio.url]);
    rows.push(['LM Studio', 'Model', settings.lmStudio.model]);
    rows.push(['OpenRouter', 'Model', settings.openRouter.model]);
    rows.push(['Notifications', 'Enabled', settings.notifications.enabled.toString()]);
    rows.push(['Units', 'Temperature', settings.units.temperature]);
    rows.push(['Units', 'Weight', settings.units.weight]);

    return rows.map(row => row.join(',')).join('\n');
  }
}

// Create singleton instance
export const settingsAPI = new SettingsAPIClient();
export default settingsAPI;
