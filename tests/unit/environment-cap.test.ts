/** @jest-environment node */

import {
  assessEnvironment,
  applyEnvironmentCap,
  computeVpdKpa,
  detectCannedResult,
} from '@/lib/environment-cap';

describe('computeVpdKpa', () => {
  it('matches the AC Infinity probe reading from 2026-12-15 (75.0F, 43.5% RH -> ~1.67)', () => {
    expect(computeVpdKpa(75.0, 43.5)).toBeCloseTo(1.67, 1);
  });
});

describe('assessEnvironment', () => {
  it('flags the 2026-12-15 evening climate as out of band for early flower', () => {
    // Probe: 75.0F (in band), 43.5% RH (below the 45-55 band),
    // VPD 1.67 (above the 0.80-1.20 band).
    const a = assessEnvironment({ temperatureF: 75.0, humidity: 43.5 }, 'early-flower');
    expect(a.stage).toBe('early-flower');
    expect(a.outOfBand).toBe(true);
    expect(a.readings.vpdSource).toBe('computed');
    expect(a.readings.vpd).toBeCloseTo(1.67, 1);
    // RH penalty 1.5 * 1.5 = 2.25->2.3 (rounded per metric), VPD penalty
    // 0.47 * 60 = 28.2; total ~30.5 -> environment score ~70.
    expect(a.environmentScore).toBeGreaterThanOrEqual(65);
    expect(a.environmentScore).toBeLessThanOrEqual(75);
    expect(a.scoreCap).toBe(a.environmentScore);
    expect(a.summary).toContain('Out of band for early-flower');
  });

  it('leaves an in-band climate unpenalized', () => {
    const a = assessEnvironment({ temperatureF: 75, humidity: 50, vpd: 1.0 }, 'early-flower');
    expect(a.outOfBand).toBe(false);
    expect(a.penalty).toBe(0);
    expect(a.environmentScore).toBe(100);
    expect(a.scoreCap).toBe(100);
  });

  it('uses a caller-provided VPD instead of computing one', () => {
    const a = assessEnvironment({ temperatureF: 75, humidity: 50, vpd: 1.9 }, 'early-flower');
    expect(a.readings.vpdSource).toBe('provided');
    expect(a.outOfBand).toBe(true);
  });
});

describe('applyEnvironmentCap', () => {
  it('caps a 92 model score when the climate is out of band and keeps the model score on record', () => {
    const assessment = assessEnvironment({ temperatureF: 75.0, humidity: 43.5 }, 'early-flower');
    const result: Record<string, any> = {
      healthScore: 92,
      diagnosis: 'Healthy — no deficiency, pest, or disease detected',
      healthScoreBreakdown: [
        { category: 'environmentOptimal', score: 92, reason: 'Available environmental readings did not indicate an acute issue.' },
      ],
      uncertainties: [],
    };
    const capped = applyEnvironmentCap(result, assessment);
    expect(capped.healthScore).toBe(assessment.scoreCap);
    expect(capped.healthScore).toBeLessThan(92);
    expect(capped.environmentCap.modelScore).toBe(92);
    expect(capped.environmentCap.capApplied).toBe(true);
    const envEntry = capped.healthScoreBreakdown.find((e: any) => e.category === 'environmentOptimal');
    expect(envEntry.score).toBe(assessment.environmentScore);
    expect(envEntry.reason).toContain('Out of band for early-flower');
    expect(capped.uncertainties.join(' ')).toContain('deterministic');
    // The model's own diagnosis prose is never rewritten.
    expect(capped.diagnosis).toBe('Healthy — no deficiency, pest, or disease detected');
  });

  it('does not touch scores when the climate is in band', () => {
    const assessment = assessEnvironment({ temperatureF: 75, humidity: 50, vpd: 1.0 }, 'early-flower');
    const result: Record<string, any> = { healthScore: 88, diagnosis: 'Healthy', uncertainties: [] };
    const out = applyEnvironmentCap(result, assessment);
    expect(out.healthScore).toBe(88);
    expect(out.environmentCap.capApplied).toBe(false);
  });
});

describe('detectCannedResult', () => {
  const canned = { healthScore: 92, diagnosis: 'Healthy — no deficiency, pest, or disease detected' };

  it('flags a result identical to the previous 3', () => {
    const verdict = detectCannedResult({ ...canned }, [{ ...canned }, { ...canned }, { ...canned }]);
    expect(verdict.cannedSuspected).toBe(true);
    expect(verdict.identicalStreak).toBe(3);
  });

  it('does not flag when any of the previous 3 differs', () => {
    const verdict = detectCannedResult({ ...canned }, [
      { ...canned },
      { healthScore: 85, diagnosis: canned.diagnosis },
      { ...canned },
    ]);
    expect(verdict.cannedSuspected).toBe(false);
    expect(verdict.identicalStreak).toBe(1);
  });

  it('compares model scores, so an environment-capped repeat still flags', () => {
    const current = {
      healthScore: 70,
      diagnosis: canned.diagnosis,
      environmentCap: { modelScore: 92 },
    };
    const verdict = detectCannedResult(current, [{ ...canned }, { ...canned }, { ...canned }]);
    expect(verdict.cannedSuspected).toBe(true);
  });

  it('handles double-encoded stored results from older rows', () => {
    const encoded = JSON.stringify({ ...canned });
    const verdict = detectCannedResult({ ...canned }, [encoded, encoded, encoded]);
    expect(verdict.cannedSuspected).toBe(true);
  });
});
