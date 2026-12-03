import { parseAnalysisPayload } from './analysis-json-extraction';

// JSON-only retry for plant analysis (wave 32).
//
// Incident 2026-12-02: the vision model replied with planning prose
// ("The user wants me to output a single JSON object as the entire
// response. I need to: 1. Start with {...") instead of the JSON object
// the prompt requires. parseAnalysisPayload correctly preserved that
// text as a score-0 fallback — but the app stored the fallback with no
// second attempt. One retry with an explicit correction suffix recovers
// most of these: the model already knows the answer, it just narrated
// its plan instead of emitting it.

export const JSON_ONLY_RETRY_SUFFIX = `\n\n---\nCORRECTION: A previous attempt at this exact analysis replied with planning prose instead of JSON. Do not describe what you are about to do. Do not plan out loud. Respond with ONLY the single JSON object specified above — begin with { and end with }. No markdown, no commentary, no explanation.`;

export function parsesAsStructuredAnalysis(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  if (typeof raw === 'object') return true; // already-structured provider result
  try {
    return parseAnalysisPayload(raw, 'retry-check').parsedFromStructuredJson;
  } catch {
    return false;
  }
}

export async function withJsonOnlyRetry(
  firstRaw: unknown,
  retry: () => Promise<unknown>,
): Promise<{ raw: unknown; retried: boolean; retryParsed: boolean }> {
  if (parsesAsStructuredAnalysis(firstRaw)) {
    return { raw: firstRaw, retried: false, retryParsed: false };
  }
  try {
    const retryRaw = await retry();
    if (parsesAsStructuredAnalysis(retryRaw)) {
      return { raw: retryRaw, retried: true, retryParsed: true };
    }
    return { raw: firstRaw, retried: true, retryParsed: false };
  } catch {
    return { raw: firstRaw, retried: true, retryParsed: false };
  }
}
