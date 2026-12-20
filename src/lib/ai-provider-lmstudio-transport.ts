/**
 * LM Studio transport helpers — base-URL/endpoint resolution, API-key
 * lookup, request headers/timeouts and the model-catalog fetch.
 * Split out of ai-provider-lmstudio.ts (wave 66); the provider module
 * re-exports the public helpers so existing imports are unchanged.
 */

import fs from 'node:fs';
import path from 'node:path';

export function isServerlessEnv(): boolean {
  return Boolean(process.env.NETLIFY || process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

export function normalizeBaseUrl(value?: string): string {
  return (value || 'http://localhost:1234')
    .trim()
    .replace(/\/(?:api\/)?v1\/?$/i, '')
    .replace(/\/api\/?$/i, '')
    .replace(/\/$/, '');
}

export function getLMStudioBaseUrl(value?: string): string {
  return normalizeBaseUrl(value || process.env.LM_STUDIO_BASE_URL || process.env.LM_STUDIO_URL);
}

export function getLMStudioEndpointCandidates(configuredBaseUrl?: string): string[] {
  if (configuredBaseUrl?.trim()) return [getLMStudioBaseUrl(configuredBaseUrl)];
  return Array.from(new Set([
    getLMStudioBaseUrl(),
    'http://127.0.0.1:1234',
    'http://localhost:1234',
  ].map(normalizeBaseUrl)));
}

export function createTimeoutSignal(timeoutMs: number): AbortSignal {
  const timeout = (AbortSignal as typeof AbortSignal & {
    timeout?: (milliseconds: number) => AbortSignal;
  }).timeout;
  if (typeof timeout === 'function') return timeout(timeoutMs);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  return controller.signal;
}

export async function fetchWithTimeout(input: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<Response>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`LM Studio request timed out after ${timeoutMs}ms`)), timeoutMs);
      timer.unref?.();
    });
    return await Promise.race([fetch(input, init), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function getLMStudioApiKey(): string {
  if (process.env.LM_STUDIO_API_KEY) return process.env.LM_STUDIO_API_KEY;
  if (process.env.LM_API_TOKEN) return process.env.LM_API_TOKEN;

  try {
    const tokenPath = path.join(process.env.HOME || '', '.lmstudio', 'secrets', 'lm_api_token');
    const token = fs.readFileSync(tokenPath, 'utf8').trim();
    if (token) return token;
  } catch {
    // LM Studio authentication is optional on older/local server versions.
  }

  try {
    const configPath = path.join(process.env.HOME || '', '.lmstudio', 'mcp.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const findToken = (value: unknown): string | undefined => {
      if (!value || typeof value !== 'object') return undefined;
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = findToken(item);
          if (found) return found;
        }
        return undefined;
      }

      const record = value as Record<string, unknown>;
      if (typeof record.LM_API_TOKEN === 'string' && record.LM_API_TOKEN.trim()) {
        return record.LM_API_TOKEN.trim();
      }
      for (const child of Object.values(record)) {
        const found = findToken(child);
        if (found) return found;
      }
      return undefined;
    };

    return findToken(config) || '';
  } catch {
    return '';
  }
}

export function getHeaders(includeJson = false, apiKeyOverride?: string): Record<string, string> {
  const apiKey = apiKeyOverride?.trim() || getLMStudioApiKey();
  return {
    ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
}

export function normalizeImageUrl(image?: string): string | undefined {
  if (!image) return undefined;
  const value = String(image).trim();
  if (!value) return undefined;
  if (value.startsWith('data:')) return value;
  if (value.startsWith('http://') || value.startsWith('https://')) return value;
  return `data:image/png;base64,${value}`;
}

export function isEmbeddingModel(id: string): boolean {
  const value = id.toLowerCase();
  return value.includes('embedding') || value.includes('embed-') || value.endsWith('-embed') || value.includes('reranker');
}

export function isNonChatModel(model: any): boolean {
  const type = typeof model?.type === 'string' ? model.type.toLowerCase() : '';
  if (type === 'embedding' || type === 'reranker' || type === 'image-embedding') return true;
  const id = String(model?.id || model?.key || '').trim();
  return id ? isEmbeddingModel(id) : false;
}

export function modelIdsFromCatalog(data: any, nativeCatalog: boolean): string[] {
  const entries = nativeCatalog
    ? (Array.isArray(data?.models) ? data.models : [])
    : (Array.isArray(data?.data) ? data.data : []);
  const ids = new Set<string>();
  for (const model of entries) {
    if (isNonChatModel(model)) continue;
    const id = typeof model === 'string' ? model : model?.id || model?.key;
    if (typeof id === 'string' && id.trim()) ids.add(id.trim());
    for (const instance of Array.isArray(model?.loaded_instances) ? model.loaded_instances : []) {
      const instanceId = instance?.id;
      if (typeof instanceId === 'string' && instanceId.trim()) ids.add(instanceId.trim());
    }
  }
  return Array.from(ids);
}

export async function fetchModelCatalog(endpoint: string, timeoutMs: number, apiKeyOverride?: string): Promise<{ models: string[]; responseEndpoint: string } | null> {
  let successfulEmptyEndpoint: string | undefined;
  // Keep the OpenAI-compatible route first for older LM Studio versions and
  // existing deployments; fall back to the native catalog when that route is
  // unavailable or returns no usable models.
  for (const path of ['/v1/models', '/api/v1/models']) {
    try {
      const response = await fetchWithTimeout(`${endpoint}${path}`, {
        method: 'GET',
        headers: getHeaders(false, apiKeyOverride),
      }, timeoutMs);
      if (!response.ok) continue;
      const models = modelIdsFromCatalog(
        await response.json().catch(() => ({})),
        path === '/api/v1/models',
      );
      if (models.length > 0) return { models, responseEndpoint: `${endpoint}${path}` };
      successfulEmptyEndpoint ||= `${endpoint}${path}`;
    } catch {
      if (path === '/v1/models') return null;
      // A network failure means this loopback candidate is unavailable; move
      // on so localhost and 127.0.0.1 can be tried independently.
    }
  }
  return successfulEmptyEndpoint ? { models: [], responseEndpoint: successfulEmptyEndpoint } : null;
}
