/** @jest-environment node */

const generateDailyReport = jest.fn();
const aggregateData = jest.fn();
const cleanupOldData = jest.fn();
const processPdf = jest.fn();

jest.mock('@/lib/analytics-utils', () => ({
  generateDailyReport,
  aggregateData,
  cleanupOldData,
}));

jest.mock('@/lib/pdfProcessor', () => ({
  processPdf,
  extractCultivationData: jest.fn(() => ({})),
  classifyDocument: jest.fn(() => 'unknown'),
}));

import { NextRequest } from 'next/server';
import { POST as scheduledTask } from '@/app/api/scheduled-tasks/route';
import { POST as pdfRoute } from '@/app/api/pdf/route';

function post(url: string, body: unknown) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('scheduled task input validation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rejects destructive retention windows outside 1..3650 days', async () => {
    for (const retentionDays of [0, -5, 999999, 1.5, 'abc']) {
      const res = await scheduledTask(post('http://localhost/api/scheduled-tasks', { task: 'cleanup-data', retentionDays }));
      expect(res.status).toBe(400);
    }
    expect(cleanupOldData).not.toHaveBeenCalled();
  });

  it('runs cleanup with a valid retention window', async () => {
    const res = await scheduledTask(post('http://localhost/api/scheduled-tasks', { task: 'cleanup-data', retentionDays: 30 }));
    expect(res.status).toBe(200);
    expect(cleanupOldData).toHaveBeenCalledWith(30);
  });

  it('rejects invalid aggregation periods and inverted date ranges', async () => {
    let res = await scheduledTask(post('http://localhost/api/scheduled-tasks', { task: 'aggregate-data', period: 'yearly' }));
    expect(res.status).toBe(400);
    res = await scheduledTask(post('http://localhost/api/scheduled-tasks', {
      task: 'aggregate-data', period: 'daily', startDate: '2026-12-10', endDate: '2026-12-01',
    }));
    expect(res.status).toBe(400);
    res = await scheduledTask(post('http://localhost/api/scheduled-tasks', { task: 'generate-daily-report', date: 'not-a-date' }));
    expect(res.status).toBe(400);
    expect(aggregateData).not.toHaveBeenCalled();
    expect(generateDailyReport).not.toHaveBeenCalled();
  });
});

describe('PDF endpoint guard rails', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    processPdf.mockResolvedValue({ text: 'hello', images: [] });
  });

  it('rejects non-PDF payloads before invoking the PDF processor', async () => {
    const res = await pdfRoute(post('http://localhost/api/pdf', {
      file: Buffer.from('just some text').toString('base64'),
    }));
    expect(res.status).toBe(400);
    expect(processPdf).not.toHaveBeenCalled();
  });

  it('rejects payloads above the 20 MB decoded limit', async () => {
    const oversized = 'A'.repeat(Math.ceil((20 * 1024 * 1024) / 3) * 4 + 16);
    const res = await pdfRoute(post('http://localhost/api/pdf', { file: oversized }));
    expect(res.status).toBe(413);
    expect(processPdf).not.toHaveBeenCalled();
  });

  it('accepts a real PDF header and strips the data URL prefix', async () => {
    const pdf = Buffer.from('%PDF-1.4\n%fake\n').toString('base64');
    const res = await pdfRoute(post('http://localhost/api/pdf', { file: `data:application/pdf;base64,${pdf}` }));
    expect(res.status).toBe(200);
    expect(processPdf).toHaveBeenCalledTimes(1);
  });
});
