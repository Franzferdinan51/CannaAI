import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import * as Select from '@radix-ui/react-select';
import {
  Bot,
  Cloud,
  Monitor,
  CheckCircle,
  AlertCircle,
  Wifi,
  WifiOff,
  Loader2,
  RefreshCw,
  TestTube,
  Key,
  Eye,
  EyeOff,
  Save,
  Settings as SettingsIcon,
  ExternalLink,
  Info,
  Zap,
  Brain,
  Sprout,
  HardDrive,
  Plug,
} from 'lucide-react';

import { useSettingsStore } from '../store';
import { AIProviderType, AIModel, ModelCapability } from '../types';

const AIProviderCard: React.FC = () => {
  const {
    settings,
    isLoading,
    isSaving,
    isTesting,
    selectedProvider,
    testResult,
    availableModels,
    switchProvider,
    setSelectedProvider,
    updateProviderConfig,
    testProviderConnection,
    testAllProviders,
    updateJobModels,
    loadProviderModels,
    validateProviderConfig,
    setActiveTab,
  } = useSettingsStore();

  const [showApiKey, setShowApiKey] = useState<Record<string, boolean>>({});
  const [localConfigs, setLocalConfigs] = useState<Record<string, any>>({});
  const [authState, setAuthState] = useState<Record<string, { running?: boolean; authenticated?: boolean; message?: string }>>({});
  const [configError, setConfigError] = useState('');
  const [jobModelDraft, setJobModelDraft] = useState({ chatModel: '', visionModel: '', agentModel: '' });

  // Seed the per-job picks from saved settings whenever they change.
  const savedJobModels = settings?.jobModels;
  useEffect(() => {
    if (savedJobModels) {
      setJobModelDraft({
        chatModel: savedJobModels.chatModel || '',
        visionModel: savedJobModels.visionModel || '',
        agentModel: savedJobModels.agentModel || '',
      });
    }
  }, [savedJobModels?.chatModel, savedJobModels?.visionModel, savedJobModels?.agentModel]);

  const providers: Array<{
    id: AIProviderType;
    name: string;
    description: string;
    type: 'local' | 'cloud';
    icon: React.ReactNode;
    color: string;
    configPath: string;
    needsApiKey: boolean;
    baseUrl?: string;
    docsUrl?: string;
  }> = [
    {
      id: 'lm-studio',
      name: 'LM Studio',
      description: 'Local models through LM Studio',
      type: 'local',
      icon: <Monitor className="w-5 h-5" />,
      color: 'blue',
      configPath: 'lmStudio',
      // Newer LM Studio servers can require Bearer authentication while
      // older local servers remain unauthenticated.
      needsApiKey: true,
      baseUrl: 'http://localhost:1234',
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      description: 'Access to various AI models',
      type: 'cloud',
      icon: <Cloud className="w-5 h-5" />,
      color: 'purple',
      configPath: 'openRouter',
      needsApiKey: true,
      baseUrl: 'https://openrouter.ai/api/v1',
      docsUrl: 'https://openrouter.ai/docs',
    },
    {
      id: 'openai',
      name: 'OpenAI',
      description: 'GPT models and OpenAI API',
      type: 'cloud',
      icon: <Bot className="w-5 h-5" />,
      color: 'green',
      configPath: 'openai',
      needsApiKey: true,
      baseUrl: 'https://api.openai.com/v1',
      docsUrl: 'https://platform.openai.com/docs',
    },
    {
      id: 'gemini',
      name: 'Google Gemini',
      description: 'Google\'s Gemini AI models',
      type: 'cloud',
      icon: <Brain className="w-5 h-5" />,
      color: 'blue',
      configPath: 'gemini',
      needsApiKey: true,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      docsUrl: 'https://ai.google.dev/docs',
    },
    {
      id: 'groq',
      name: 'Groq',
      description: 'Fast inference with Groq',
      type: 'cloud',
      icon: <Zap className="w-5 h-5" />,
      color: 'orange',
      configPath: 'groq',
      needsApiKey: true,
      baseUrl: 'https://api.groq.com/openai/v1',
      docsUrl: 'https://console.groq.com/docs',
    },
    {
      id: 'grok',
      name: 'Grok (xAI OAuth)',
      description: 'Grok through your connected OpenClaw OAuth session',
      type: 'local',
      icon: <Brain className="w-5 h-5" />,
      color: 'purple',
      configPath: 'grok',
      needsApiKey: false,
      baseUrl: 'openclaw://xai',
      docsUrl: 'https://docs.x.ai',
    },
    {
      id: 'openclaw',
      name: 'OpenClaw Agent',
      description: 'Use OpenClaw’s connected models, OAuth, and routing',
      type: 'local',
      icon: <Bot className="w-5 h-5" />,
      color: 'emerald',
      configPath: 'openclaw',
      needsApiKey: false,
      baseUrl: 'openclaw://gateway/acp',
    },
    {
      id: 'hermes',
      name: 'Hermes Agent',
      description: 'Use Hermes’ connected provider and model routing',
      type: 'local',
      icon: <Brain className="w-5 h-5" />,
      color: 'orange',
      configPath: 'hermes',
      needsApiKey: false,
      baseUrl: 'http://127.0.0.1:8642/v1',
    },
    {
      id: 'anthropic',
      name: 'Anthropic Claude',
      description: 'Claude AI models',
      type: 'cloud',
      icon: <Sprout className="w-5 h-5" />,
      color: 'emerald',
      configPath: 'anthropic',
      needsApiKey: true,
      baseUrl: 'https://ai.gigamind.dev/claude-code',
      docsUrl: 'https://docs.anthropic.com/claude/docs',
    },
    {
      id: 'custom',
      name: 'Custom endpoint',
      description: 'Any OpenAI-compatible endpoint',
      type: 'cloud',
      icon: <Plug className="w-5 h-5" />,
      color: 'blue',
      configPath: 'custom',
      needsApiKey: true,
      baseUrl: 'https://example.com/v1',
    },
  ];

  // Re-seed local card configs only on first mount or when that provider's
  // saved config actually changed, so unsaved typing in other cards
  // survives an unrelated settings update.
  const seededConfigsRef = useRef<Record<string, string> | null>(null);
  useEffect(() => {
    if (settings) {
      const configs: Record<string, any> = {};
      const seeded = seededConfigsRef.current || {};
      providers.forEach(provider => {
        const saved = (settings as any)[provider.configPath];
        const fingerprint = JSON.stringify(saved ?? null);
        if (seeded[provider.id] !== fingerprint) {
          configs[provider.id] = saved;
        }
        seeded[provider.id] = fingerprint;
      });
      seededConfigsRef.current = seeded;
      if (Object.keys(configs).length > 0) {
        setLocalConfigs(prev => ({ ...prev, ...configs }));
      }
    }
    // providers is a static list recreated per render; settings is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  // Card click only selects/expands a provider for editing. Switching the
  // active provider is the explicit "Set as active" control below.
  const handleProviderSelect = (providerId: AIProviderType) => {
    setSelectedProvider(providerId);
  };

  const handleSetActive = async (providerId: AIProviderType) => {
    await switchProvider(providerId);
  };

  const handleConfigChange = (providerId: string, field: string, value: any) => {
    setConfigError('');
    setLocalConfigs(prev => ({
      ...prev,
      [providerId]: {
        ...prev[providerId],
        [field]: value,
      },
    }));
  };

  const handleSaveConfig = async (providerId: string, config: any) => {
    const provider = providers.find(p => p.id === providerId);
    if (!provider) return;

    if (!validateProviderConfig(provider.id, config)) {
      setConfigError(`Complete the required ${provider.name} settings before saving.`);
      return;
    }

    setConfigError('');
    await updateProviderConfig(provider.id, config);
  };

  const handleTestConnection = async (providerId: AIProviderType) => {
    await testProviderConnection(providerId, localConfigs[providerId]);
  };

  const isOAuthProvider = (providerId: string) => ['openai', 'grok'].includes(providerId);
  const isAgentConnection = (providerId: string) => ['openclaw', 'hermes'].includes(providerId);
  const handleOAuth = async (providerId: string, action: 'start' | 'status') => {
    try {
      const result = await (await import('../api-client')).settingsAPI.providerAuth(providerId, action);
      setAuthState((previous) => ({ ...previous, [providerId]: { ...result, message: result.instruction || result.summary } }));
      if (action === 'status' && result.authenticated) {
        setLocalConfigs((previous) => ({ ...previous, [providerId]: { ...previous[providerId], connected: true } }));
      }
    } catch (error) {
      setAuthState((previous) => ({ ...previous, [providerId]: { message: error instanceof Error ? error.message : 'OAuth failed' } }));
    }
  };

  const handleLoadModels = async (providerId: AIProviderType) => {
    await loadProviderModels(providerId, localConfigs[providerId]);
  };

  const getCapabilityIcon = (capability: ModelCapability) => {
    switch (capability) {
      case 'vision':
      case 'image-analysis':
        return <Eye className="w-3 h-3" />;
      case 'plant-analysis':
      case 'classification':
        return <Sprout className="w-3 h-3" />;
      case 'text-generation':
        return <Brain className="w-3 h-3" />;
      case 'code-generation':
        return <Zap className="w-3 h-3" />;
      default:
        return <Bot className="w-3 h-3" />;
    }
  };

  const getCapabilityColor = (capability: ModelCapability) => {
    switch (capability) {
      case 'vision':
      case 'image-analysis':
        return 'bg-purple-500/20 text-purple-400 border-purple-500/30';
      case 'plant-analysis':
      case 'classification':
        return 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30';
      case 'text-generation':
        return 'bg-blue-500/20 text-blue-400 border-blue-500/30';
      case 'code-generation':
        return 'bg-orange-500/20 text-orange-400 border-orange-500/30';
      default:
        return 'bg-white/[0.06] text-white/50 border-white/15';
    }
  };

  const getStatusIcon = (providerId: AIProviderType) => {
    const config = localConfigs[providerId];
    const isConnected = config?.connected || false;

    if (isTesting && selectedProvider === providerId) {
      return <Loader2 className="w-4 h-4 animate-spin text-yellow-400" />;
    }

    if (testResult && selectedProvider === providerId) {
      return testResult.success ? (
        <CheckCircle className="w-4 h-4 text-green-400" />
      ) : (
        <AlertCircle className="w-4 h-4 text-red-400" />
      );
    }

    return isConnected ? (
      <Wifi className="w-4 h-4 text-green-400" />
    ) : (
      <WifiOff className="w-4 h-4 text-white/30" />
    );
  };

  const getColorClasses = (color: string) => {
    const colorMap: Record<string, { bg: string; border: string; text: string; hover: string }> = {
      blue: {
        bg: 'bg-blue-500/10',
        border: 'border-blue-500/30',
        text: 'text-blue-400',
        hover: 'hover:bg-blue-500/20',
      },
      purple: {
        bg: 'bg-purple-500/10',
        border: 'border-purple-500/30',
        text: 'text-purple-400',
        hover: 'hover:bg-purple-500/20',
      },
      green: {
        bg: 'bg-green-500/10',
        border: 'border-green-500/30',
        text: 'text-green-400',
        hover: 'hover:bg-green-500/20',
      },
      orange: {
        bg: 'bg-orange-500/10',
        border: 'border-orange-500/30',
        text: 'text-orange-400',
        hover: 'hover:bg-orange-500/20',
      },
      emerald: {
        bg: 'bg-emerald-500/10',
        border: 'border-emerald-500/30',
        text: 'text-emerald-400',
        hover: 'hover:bg-emerald-500/20',
      },
    };

    return colorMap[color] || colorMap.blue;
  };

  return (
    <div className="space-y-6">
      {/* Provider Selection */}
      <div className="glass rounded-3xl p-5 sm:p-6">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2.5 tracking-tight">
              <Bot className="w-5 h-5 text-emerald-400" />
              AI Provider Selection
            </h2>
            <p className="text-white/40 text-sm mt-1.5">
              Choose and configure your preferred AI provider for plant analysis
            </p>
          </div>

          <Select.Root value={selectedProvider || ''} onValueChange={handleProviderSelect}>
            <Select.Trigger className="input-glow flex items-center gap-2 px-4 py-2.5 bg-white/[0.04] border border-white/10 rounded-2xl text-white text-sm hover:border-emerald-300/30 transition-colors">
              <Select.Value placeholder="Select provider" />
              <Select.Icon />
            </Select.Trigger>
            <Select.Portal>
              <Select.Content className="glass-deep rounded-2xl p-1.5 z-50">
                {providers.map((provider) => {
                  const colors = getColorClasses(provider.color);
                  return (
                    <Select.Item
                      key={provider.id}
                      value={provider.id}
                      className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-white hover:bg-white/[0.06] cursor-pointer transition-colors ${selectedProvider === provider.id ? 'bg-emerald-400/10 border border-emerald-300/30' : 'border border-transparent'} `}
                    >
                      <div className={`p-1 rounded ${colors.bg} ${colors.border}`}>
                        {provider.icon}
                      </div>
                      <Select.ItemText asChild>
                      <div className="flex-1">
                        <div className="font-medium">{provider.name}</div>
                        <div className="text-[11px] text-white/40">{provider.description}</div>
                      </div>
                      </Select.ItemText>
                      {getStatusIcon(provider.id)}
                    </Select.Item>
                  );
                })}
              </Select.Content>
            </Select.Portal>
          </Select.Root>
        </div>

        {/* Test every configured provider, one at a time (saved configs) */}
        <div className="flex items-center gap-3 mb-6">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); void testAllProviders(); }}
            disabled={isTesting}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-sm font-semibold text-white bg-gradient-to-br from-sky-500 to-blue-600 shadow-[0_10px_30px_-10px_rgba(56,189,248,0.7)] hover:brightness-110 disabled:opacity-50 transition-all"
          >
            {isTesting ? <Loader2 className="w-4 h-4 animate-spin" /> : <TestTube className="w-4 h-4" />}
            Test all providers
          </button>
          <p className="text-[11px] text-white/35">
            Runs each saved provider connection test in turn; results persist on each card.
          </p>
        </div>

        {/* Provider Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {providers.map((provider) => {
            const config = localConfigs[provider.id] || {};
            const colors = getColorClasses(provider.color);
            const isSelected = selectedProvider === provider.id;
            const isActive = settings?.aiProvider === provider.id;

            return (
              <motion.div
                key={provider.id}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                whileHover={{ y: -2 }}
                className={`relative glass rounded-3xl p-4 sm:p-5 transition-all cursor-pointer ${
                  isSelected
                    ? '!border-emerald-300/40 glow-leaf'
                    : 'hover:!border-white/20'
                }`}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                onClick={(event) => {
                  // Card click only expands this card for editing; it never
                  // switches the active provider. Nested form controls own
                  // their clicks.
                  const target = event.target as HTMLElement;
                  if (target.closest('button, input, textarea, select, [role="combobox"], a')) return;
                  handleProviderSelect(provider.id);
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    handleProviderSelect(provider.id);
                  }
                }}
              >
                {/* Header */}
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className={`p-2 rounded-lg ${colors.bg} ${colors.border}`}>
                      {provider.icon}
                    </div>
                    <div>
                      <h3 className="font-semibold text-white text-[15px]">{provider.id === 'custom' ? (config.displayName?.trim() || 'Custom endpoint') : provider.name}</h3>
                      <p className="text-[11px] text-white/40">{provider.type}</p>
                    </div>
                  </div>
                  {getStatusIcon(provider.id)}
                </div>

                {/* Description */}
                <p className="text-sm text-white/45 mb-4 leading-relaxed">{provider.description}</p>

                {/* Active-provider state: badge when active, explicit switch otherwise */}
                <div className="mb-4">
                  {isActive ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/40 bg-emerald-400/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                      <CheckCircle className="w-3 h-3" />
                      Active provider
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleSetActive(provider.id);
                      }}
                      disabled={isSaving}
                      className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] px-2.5 py-1 text-[11px] font-semibold text-white/70 hover:border-emerald-300/40 hover:text-emerald-300 transition-colors disabled:opacity-50"
                    >
                      Set as active
                    </button>
                  )}
                </div>

                {/* Last connection-test reading (persisted server-side) */}
                {settings?.providerHealth?.[provider.id] && (
                  <p className={`mb-4 text-[11px] ${settings.providerHealth[provider.id].status === 'connected' ? 'text-emerald-300/80' : 'text-red-300/80'}`}>
                    {settings.providerHealth[provider.id].status === 'connected' ? 'Connected' : 'Failed'}
                    {' · '}{settings.providerHealth[provider.id].latencyMs} ms
                    {settings.providerHealth[provider.id].modelCount !== undefined ? ` · ${settings.providerHealth[provider.id].modelCount} models` : ''}
                    {' · tested '}{new Date(settings.providerHealth[provider.id].testedAt).toLocaleString()}
                    {settings.providerHealth[provider.id].error ? ` · ${settings.providerHealth[provider.id].error}` : ''}
                  </p>
                )}

                {/* Configuration Form */}
                {isSelected && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    className="space-y-4 pt-4 border-t border-white/10"
                  >
                    {/* API Key for cloud providers */}
                    {provider.needsApiKey && (
                      <div>
                        <label className="block text-[13px] font-semibold text-white/60 mb-2">
                          API Key
                        </label>
                        <div className="relative">
                          <input
                            type={showApiKey[provider.id] ? 'text' : 'password'}
                            value={config.apiKey || ''}
                            onChange={(e) => handleConfigChange(provider.id, 'apiKey', e.target.value)}
                            placeholder={`Enter your ${provider.name} API key`}
                            className="input-glow w-full px-4 py-3 bg-white/[0.04] border border-white/10 rounded-2xl text-white text-sm pr-11 placeholder:text-white/30 focus:outline-none focus:border-emerald-300/50 transition-colors"
                          />
                          <button
                            type="button"
                            aria-label={`${showApiKey[provider.id] ? 'Hide' : 'Show'} ${provider.name} API key`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setShowApiKey(prev => ({
                                ...prev,
                                [provider.id]: !prev[provider.id],
                              }));
                            }}
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-white/40 hover:text-white hover:bg-white/[0.08] transition-colors"
                          >
                            {showApiKey[provider.id] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>
                    )}

                    {(isOAuthProvider(provider.id) || isAgentConnection(provider.id)) && (
                      <div className="rounded-2xl border border-purple-400/25 bg-purple-400/[0.07] p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium text-white">{isOAuthProvider(provider.id) ? 'Native OAuth connection' : 'Native agent connection'}</p>
                            <p className="text-[11px] text-white/40">{provider.id === 'grok' ? 'Uses xAI/Grok OAuth through OpenClaw.' : provider.id === 'openai' ? 'Uses OpenAI OAuth through the current OpenClaw provider.' : provider.id === 'openclaw' ? 'Uses the local OpenClaw Gateway and its configured model/auth profiles.' : 'Uses Hermes’ authenticated API server for tools, sessions, model routing, and native vision.'}</p>
                          </div>
                          <Key className="w-4 h-4 text-purple-300" />
                        </div>
                        <div className="flex gap-2">
                          <button type="button" onClick={(e) => { e.stopPropagation(); handleOAuth(provider.id, 'start'); }} className="flex-1 px-3 py-2.5 rounded-xl bg-gradient-to-br from-violet-500 to-purple-600 text-white text-sm font-semibold shadow-[0_10px_30px_-10px_rgba(168,85,247,0.7)] hover:brightness-110 transition-all">{isOAuthProvider(provider.id) ? 'Connect OAuth' : 'Connect / Check'}</button>
                          <button type="button" onClick={(e) => { e.stopPropagation(); handleOAuth(provider.id, 'status'); }} className="px-4 py-2.5 rounded-xl border border-white/10 bg-white/[0.05] hover:bg-white/[0.09] text-white/80 text-sm font-semibold transition-all">Check</button>
                        </div>
                        {authState[provider.id]?.message && <p className="text-[11px] text-white/50">{authState[provider.id].message}</p>}
                      </div>
                    )}

                    {/* Display name (custom endpoint only) */}
                    {provider.id === 'custom' && (
                      <div>
                        <label className="block text-[13px] font-semibold text-white/60 mb-2">
                          Display name
                        </label>
                        <input
                          type="text"
                          value={config.displayName || ''}
                          onChange={(e) => handleConfigChange(provider.id, 'displayName', e.target.value)}
                          placeholder="Custom endpoint"
                          className="input-glow w-full px-4 py-3 bg-white/[0.04] border border-white/10 rounded-2xl text-white text-sm placeholder:text-white/30 focus:outline-none focus:border-emerald-300/50 transition-colors"
                        />
                      </div>
                    )}

                    {/* Base URL */}
                    <div>
                      <label className="block text-[13px] font-semibold text-white/60 mb-2">
                        Base URL
                      </label>
                      <input
                        type="url"
                        value={provider.id === 'lm-studio' ? (config.url || provider.baseUrl || '') : (config.baseUrl || provider.baseUrl || '')}
                        onChange={(e) => handleConfigChange(provider.id, provider.id === 'lm-studio' ? 'url' : 'baseUrl', e.target.value)}
                        placeholder="API base URL"
                        className="input-glow w-full px-4 py-3 bg-white/[0.04] border border-white/10 rounded-2xl text-white text-sm placeholder:text-white/30 focus:outline-none focus:border-emerald-300/50 transition-colors"
                      />
                    </div>

                    {/* Model Selection */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <label className="block text-[13px] font-semibold text-white/60">
                          Model
                        </label>
                        <button
                          type="button"
                          aria-label={`Refresh ${provider.name} models`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleLoadModels(provider.id);
                          }}
                          className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1"
                        >
                          <RefreshCw className="w-3 h-3" />
                          Refresh
                        </button>
                      </div>
                      {(provider.id === 'lm-studio' || provider.id === 'custom') && (
                        <>
                          <input
                            type="text"
                            value={config.model || ''}
                            onChange={(e) => handleConfigChange(provider.id, 'model', e.target.value)}
                            placeholder={provider.id === 'custom' ? 'Any model ID served by this endpoint' : 'Any LM Studio model ID (blank = auto-discover)'}
                            aria-label={provider.id === 'custom' ? 'Custom endpoint model ID' : 'LM Studio model ID'}
                            list={`model-options-${provider.id}`}
                            className="input-glow w-full px-4 py-3 mb-2 bg-white/[0.04] border border-white/10 rounded-2xl text-white text-sm placeholder:text-white/30 focus:outline-none focus:border-emerald-300/50 transition-colors"
                          />
                          <datalist id={`model-options-${provider.id}`}>
                            {(availableModels[provider.id] || []).map((model) => (
                              <option key={model.id} value={model.id} />
                            ))}
                          </datalist>
                          <p className="mb-2 text-[11px] text-white/40">
                            {provider.id === 'custom'
                              ? 'Enter the exact model ID served by this endpoint, or pick one fetched with Refresh below.'
                              : 'Enter the exact model ID from LM Studio, or leave blank to use the first available chat model.'}
                          </p>
                        </>
                      )}
                      <Select.Root
                        value={config.model || ''}
                        onValueChange={(value) => handleConfigChange(provider.id, 'model', value)}
                      >
                        <Select.Trigger className="input-glow w-full px-4 py-3 bg-white/[0.04] border border-white/10 rounded-2xl text-white text-sm placeholder:text-white/30 focus:outline-none focus:border-emerald-300/50 transition-colors">
                          <Select.Value placeholder="Select model" />
                          <Select.Icon />
                        </Select.Trigger>
                        <Select.Portal>
                          <Select.Content className="glass-deep rounded-2xl p-1.5 z-50 max-h-60 overflow-y-auto">
                            {availableModels[provider.id]?.map((model) => (
                              <Select.Item
                                key={model.id}
                                value={model.id}
                                className="flex items-center gap-2 px-3 py-2 rounded-xl text-white hover:bg-white/[0.06] cursor-pointer transition-colors"
                              >
                                <Select.ItemText asChild>
                                <div className="flex-1">
                                  <div className="font-medium">{model.name}</div>
                                  <div className="flex items-center gap-1 mt-1">
                                    {model.capabilities.slice(0, 2).map((capability) => (
                                      <span
                                        key={capability}
                                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-xs rounded border ${getCapabilityColor(capability)}`}
                                      >
                                        {getCapabilityIcon(capability)}
                                        {capability.replace('-', ' ')}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                                </Select.ItemText>
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </Select.Portal>
                      </Select.Root>
                    </div>

                    {/* Action Buttons */}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSaveConfig(provider.id, config);
                        }}
                        disabled={isSaving}
                        className="btn-primary-glow flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-sm disabled:opacity-50"
                      >
                        {isSaving ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Save className="w-4 h-4" />
                        )}
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleTestConnection(provider.id);
                        }}
                        disabled={isTesting}
                        className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-sm font-semibold text-white bg-gradient-to-br from-sky-500 to-blue-600 shadow-[0_10px_30px_-10px_rgba(56,189,248,0.7)] hover:brightness-110 disabled:opacity-50 transition-all"
                      >
                        {isTesting ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <TestTube className="w-4 h-4" />
                        )}
                        Test
                      </button>
                    </div>
                    {configError && isSelected && (
                      <p role="alert" className="text-xs text-red-400">{configError}</p>
                    )}

                    {/* Documentation Link */}
                    {provider.docsUrl && (
                      <a
                        href={provider.docsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="flex items-center justify-center gap-1.5 px-3 py-2 text-sm text-white/40 hover:text-emerald-300 transition-colors"
                      >
                        <Info className="w-4 h-4" />
                        Documentation
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </motion.div>
                )}
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Per-job model picks (wave 59) */}
      <div className="glass rounded-3xl p-5 sm:p-6">
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-display text-lg font-bold text-white flex items-center gap-2.5 tracking-tight">
            <Brain className="w-5 h-5 text-emerald-400" />
            Per-job models
          </h2>
          {settings?.aiProvider && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); handleLoadModels(settings.aiProvider); }}
              className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" />
              Refresh {settings.aiProvider} models for suggestions
            </button>
          )}
        </div>
        <p className="text-white/40 text-sm mb-5">
          Optional model per job. Leave blank to use the active provider's own model setting.
          Suggestions come from the active provider ({settings?.aiProvider || 'none selected'}); free text always works.
        </p>
        <datalist id="job-model-options">
          {((settings?.aiProvider && availableModels[settings.aiProvider]) || []).map((model) => (
            <option key={model.id} value={model.id} />
          ))}
        </datalist>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {([
            ['chatModel', 'Chat model', 'Text chat and chat-style calls'],
            ['visionModel', 'Vision model', 'Plant photo analysis (LM Studio pin)'],
            ['agentModel', 'Agent model', 'OpenClaw and Hermes agent calls'],
          ] as const).map(([field, label, hint]) => (
            <div key={field}>
              <label className="block text-[13px] font-semibold text-white/60 mb-2">{label}</label>
              <input
                type="text"
                value={jobModelDraft[field]}
                onChange={(e) => setJobModelDraft(prev => ({ ...prev, [field]: e.target.value }))}
                placeholder="Provider default"
                aria-label={label}
                list="job-model-options"
                className="input-glow w-full px-4 py-3 bg-white/[0.04] border border-white/10 rounded-2xl text-white text-sm placeholder:text-white/30 focus:outline-none focus:border-emerald-300/50 transition-colors"
              />
              <p className="mt-1.5 text-[11px] text-white/35">{hint}</p>
            </div>
          ))}
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); void updateJobModels(jobModelDraft); }}
            disabled={isSaving}
            className="btn-primary-glow inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm disabled:opacity-50"
          >
            {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Save per-job models
          </button>
          <p className="text-[12px] text-white/45">
            Effective vision model:{' '}
            <span className="font-mono text-white/75">{settings?.effectiveVisionModel?.model || 'none configured'}</span>
            {' '}(
            {settings?.effectiveVisionModel?.source === 'settings'
              ? 'from settings'
              : settings?.effectiveVisionModel?.source === 'env'
                ? 'from server env'
                : 'no pin — LM Studio auto-discovery'})
          </p>
        </div>
      </div>

      {/* Test Result */}
      <AnimatePresence>
        {testResult && selectedProvider && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className={`p-4 rounded-xl border ${
              testResult.success
                ? 'bg-green-500/10 border-green-500/30'
                : 'bg-red-500/10 border-red-500/30'
            }`}
          >
            <div className="flex items-start gap-3">
              {testResult.success ? (
                <CheckCircle className="w-5 h-5 text-green-400 mt-0.5" />
              ) : (
                <AlertCircle className="w-5 h-5 text-red-400 mt-0.5" />
              )}
              <div className="flex-1">
                <h4 className="font-medium text-white mb-1">
                  {testResult.success ? 'Connection Successful' : 'Connection Failed'}
                </h4>
                <p className="text-sm text-white/45">{testResult.message}</p>
                {testResult.details && Object.keys(testResult.details).length > 0 && (
                  <div className="mt-2 p-3 bg-black/30 rounded-xl border border-white/[0.07]">
                    <pre className="text-[11px] text-white/50">
                      {JSON.stringify(testResult.details, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* LM Studio Quick Access */}
      <div className="glass rounded-3xl p-5 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-display text-base font-bold text-white flex items-center gap-2 tracking-tight">
            <Monitor className="w-5 h-5 text-blue-400" />
            LM Studio Setup
          </h3>
          <button
            type="button"
            onClick={() => setActiveTab('lm-studio')}
            className="text-sm text-emerald-300 hover:text-emerald-200 font-semibold flex items-center gap-1.5 transition-colors"
          >
            Configure LM Studio
            <SettingsIcon className="w-4 h-4" />
          </button>
        </div>
        <p className="text-white/45 text-sm leading-relaxed">
          Configure local AI models through LM Studio. Download models in LM Studio and configure the connection here.
        </p>
      </div>
    </div>
  );
};

export default AIProviderCard;
