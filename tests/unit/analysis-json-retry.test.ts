/** @jest-environment node */
import { parseAnalysisPayload } from '@/lib/analysis-json-extraction';
import {
  withJsonOnlyRetry,
  parsesAsStructuredAnalysis,
  JSON_ONLY_RETRY_SUFFIX,
} from '@/lib/analysis-retry';

// Wave 32: the 2026-12-02 failure mode — the vision model replied with
// planning prose instead of the JSON object, and the app stored a
// score-0 fallback with no retry. These tests pin the parser behavior
// the retry decision relies on, and the retry helper itself.

const VALID_JSON =
  '{"diagnosis":"Powdery Mildew (Podosphaera macularis)","summary":"White powdery patches on upper leaf surfaces.","urgency":"medium","healthScore":64}';

const PLANNING_PROSE =
  'The user wants me to output a single JSON object as the entire response. I need to:\n\n1. Start with { (opening curly brace)\n2. End with } (closing curly brace)\n3. NO markdown code blocks';

describe('parseAnalysisPayload fixtures (retry decision inputs)', () => {
  it('extracts JSON embedded after prose', () => {
    const parsed = parseAnalysisPayload(
      `Here is my analysis of the photo:\n${VALID_JSON}`,
      'lmstudio',
    );
    expect(parsed.parsedFromStructuredJson).toBe(true);
    expect(parsed.structuredResult.diagnosis).toBe(
      'Powdery Mildew (Podosphaera macularis)',
    );
  });

  it('treats planning prose as unstructured and preserves it as fallback text', () => {
    const parsed = parseAnalysisPayload(PLANNING_PROSE, 'lmstudio');
    expect(parsed.parsedFromStructuredJson).toBe(false);
    expect(parsed.rawFallbackText).toContain('single JSON object');
    expect(parsed.structuredResult.healthScore).toBe(0);
  });

  it('strips think blocks before parsing', () => {
    const parsed = parseAnalysisPayload(
      '<think>reasoning here</think>{"diagnosis":"Healthy","summary":"ok","urgency":"low","healthScore":95}',
      'lmstudio',
    );
    expect(parsed.parsedFromStructuredJson).toBe(true);
    expect(parsed.structuredResult.diagnosis).toBe('Healthy');
  });
});

describe('parsesAsStructuredAnalysis', () => {
  it('accepts JSON strings and already-structured objects', () => {
    expect(parsesAsStructuredAnalysis(VALID_JSON)).toBe(true);
    expect(parsesAsStructuredAnalysis({ diagnosis: 'Healthy' })).toBe(true);
  });

  it('rejects planning prose, empty values, and nullish input', () => {
    expect(parsesAsStructuredAnalysis(PLANNING_PROSE)).toBe(false);
    expect(parsesAsStructuredAnalysis('')).toBe(false);
    expect(parsesAsStructuredAnalysis(null)).toBe(false);
    expect(parsesAsStructuredAnalysis(undefined)).toBe(false);
  });
});

describe('withJsonOnlyRetry', () => {
  it('does not retry when the first response already parses', async () => {
    const retry = jest.fn(async () => VALID_JSON);
    const out = await withJsonOnlyRetry(VALID_JSON, retry);
    expect(retry).not.toHaveBeenCalled();
    expect(out).toEqual({ raw: VALID_JSON, retried: false, retryParsed: false });
  });

  it('does not retry when the first response is an already-structured object', async () => {
    const first = { diagnosis: 'Healthy', healthScore: 95 };
    const retry = jest.fn(async () => VALID_JSON);
    const out = await withJsonOnlyRetry(first, retry);
    expect(retry).not.toHaveBeenCalled();
    expect(out.raw).toBe(first);
    expect(out.retried).toBe(false);
  });

  it('uses the retry response when planning prose is followed by valid JSON', async () => {
    const retry = jest.fn(async () => VALID_JSON);
    const out = await withJsonOnlyRetry(PLANNING_PROSE, retry);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(out.retried).toBe(true);
    expect(out.retryParsed).toBe(true);
    expect(out.raw).toBe(VALID_JSON);
  });

  it('keeps the first response when the retry is also prose', async () => {
    const retry = jest.fn(async () => 'Still planning, no JSON here.');
    const out = await withJsonOnlyRetry(PLANNING_PROSE, retry);
    expect(out.retried).toBe(true);
    expect(out.retryParsed).toBe(false);
    expect(out.raw).toBe(PLANNING_PROSE);
  });

  it('keeps the first response when the retry throws', async () => {
    const retry = jest.fn(async () => {
      throw new Error('provider timeout');
    });
    const out = await withJsonOnlyRetry(PLANNING_PROSE, retry);
    expect(out.retried).toBe(true);
    expect(out.retryParsed).toBe(false);
    expect(out.raw).toBe(PLANNING_PROSE);
  });
});

describe('JSON_ONLY_RETRY_SUFFIX', () => {
  it('demands a bare JSON object with no planning or commentary', () => {
    expect(JSON_ONLY_RETRY_SUFFIX).toContain('CORRECTION');
    expect(JSON_ONLY_RETRY_SUFFIX).toContain('ONLY the single JSON object');
    expect(JSON_ONLY_RETRY_SUFFIX).toContain('begin with { and end with }');
  });
});
