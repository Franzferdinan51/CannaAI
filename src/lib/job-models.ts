import { prisma } from '@/lib/prisma';

/**
 * Per-job model picks (wave 59): the owner can pin separate model ids for
 * chat, vision, and agent calls in Settings instead of relying on each
 * provider's single `model` field. Empty string means "no pick" and every
 * resolver below falls back exactly as it did before this section existed.
 */
export interface JobModels {
  chatModel: string;
  visionModel: string;
  agentModel: string;
}

export const EMPTY_JOB_MODELS: JobModels = { chatModel: '', visionModel: '', agentModel: '' };

function cleanModelId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Normalize an unknown stored/request value into the three job model ids. */
export function normalizeJobModels(input: unknown): JobModels {
  const source = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
  return {
    chatModel: cleanModelId(source.chatModel).slice(0, 200),
    visionModel: cleanModelId(source.visionModel).slice(0, 200),
    agentModel: cleanModelId(source.agentModel).slice(0, 200),
  };
}

/**
 * Accept either the jobModels section itself or a full settings object
 * carrying it, so callers holding either shape resolve identically.
 */
function jobModelsFrom(input: unknown): JobModels {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ...EMPTY_JOB_MODELS };
  const record = input as Record<string, unknown>;
  if (record.jobModels && typeof record.jobModels === 'object') {
    return normalizeJobModels(record.jobModels);
  }
  return normalizeJobModels(record);
}

export type VisionModelSource = 'settings' | 'env' | 'none';

/**
 * Effective vision model resolution (safety-critical, wave 59):
 *   1. settings jobModels.visionModel when non-empty ("from settings")
 *   2. env LM_STUDIO_VISION_MODEL
 *   3. env LM_STUDIO_MODEL
 * When settings has no visionModel the result is exactly the old env pin.
 */
export function resolveVisionModel(
  input?: unknown,
  env: NodeJS.ProcessEnv = process.env,
): { model: string; source: VisionModelSource } {
  const fromSettings = jobModelsFrom(input).visionModel;
  if (fromSettings) return { model: fromSettings, source: 'settings' };
  const fromEnv = cleanModelId(env.LM_STUDIO_VISION_MODEL) || cleanModelId(env.LM_STUDIO_MODEL);
  if (fromEnv) return { model: fromEnv, source: 'env' };
  return { model: '', source: 'none' };
}

/** Chat job model when picked, otherwise the caller's provider default. */
export function resolveChatModel(input: unknown, fallback?: string): string {
  return jobModelsFrom(input).chatModel || cleanModelId(fallback);
}

/** Agent job model when picked, otherwise the caller's provider default. */
export function resolveAgentModel(input: unknown, fallback?: string): string {
  return jobModelsFrom(input).agentModel || cleanModelId(fallback);
}

let cache: JobModels & { expiresAt: number } = { ...EMPTY_JOB_MODELS, expiresAt: 0 };
const CACHE_TTL_MS = 30000;
const LOOKUP_TIMEOUT_MS = 750;

/**
 * Bounded persisted jobModels read (same pattern as lmstudio-settings):
 * a slow or missing database must never block or break a chat/vision call.
 * Negative results are cached too, so a database-less install does not pay
 * the lookup timeout on every call.
 */
export async function getPersistedJobModels(): Promise<JobModels> {
  if (cache.expiresAt > Date.now()) {
    return { chatModel: cache.chatModel, visionModel: cache.visionModel, agentModel: cache.agentModel };
  }
  let resolved: JobModels = { ...EMPTY_JOB_MODELS };
  try {
    const lookup = prisma.automationSetting.findFirst({ orderBy: { updatedAt: 'desc' } });
    const timeout = new Promise<null>((resolve) => {
      const timer = setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS);
      timer.unref?.();
    });
    const stored = await Promise.race([lookup, timeout]);
    if (stored && typeof stored.config === 'object' && !Array.isArray(stored.config)) {
      resolved = normalizeJobModels((stored.config as { jobModels?: unknown }).jobModels);
    }
  } catch {
    resolved = { ...EMPTY_JOB_MODELS };
  }
  cache = { ...resolved, expiresAt: Date.now() + CACHE_TTL_MS };
  return resolved;
}

/** Test hook: drop the persisted-read cache so a new test sees fresh mocks. */
export function resetPersistedJobModelsCache(): void {
  cache = { ...EMPTY_JOB_MODELS, expiresAt: 0 };
}
