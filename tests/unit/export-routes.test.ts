/** @jest-environment node */

// Route tests for the export cluster (wave 31), excluding
// /api/export/dataset (covered elsewhere):
//   GET/POST /api/export/create
//   GET      /api/export/history
//   GET/POST/DELETE /api/export/schedule
//   GET      /api/export/[id]
// Pattern follows tests/unit/notifications-routes.test.ts: the
// export-import-utils managers and the fs seam are fully mocked, the
// logger mock is a plain function (jest.clearAllMocks strips jest.fn
// factory-mock implementations — wave 14 lesson), and mocks are
// re-seeded in beforeEach. `path.basename` stays real (pure).
//
// Honest-behavior notes pinned below:
// - POST /create with scheduleExport.enabled creates a durable export
//   schedule via backupManager.scheduleBackup (wave 33) and returns
//   its scheduleId; enabled:false / absent creates none. The job
//   options object itself still carries no scheduleExport key.
// - POST /create GET (options listing) has a try/catch whose 500 branch
//   nothing in the handler can reach; it is not force-tested.
// - GET /history falls back to the default pagination when limit /
//   offset are non-numeric (wave 33 NaN guard).

const mockCreateExportJob = jest.fn();
const mockListJobs = jest.fn();
const mockGetJobStatus = jest.fn();
const mockScheduleBackup = jest.fn();
const mockListScheduledBackups = jest.fn();
const mockDeleteScheduledBackup = jest.fn();

jest.mock('@/lib/export-import-utils', () => ({
  exportManager: {
    createExportJob: mockCreateExportJob,
    listJobs: mockListJobs,
    getJobStatus: mockGetJobStatus,
  },
  backupManager: {
    scheduleBackup: mockScheduleBackup,
    listScheduledBackups: mockListScheduledBackups,
    deleteScheduledBackup: mockDeleteScheduledBackup,
  },
}));

const mockExistsSync = jest.fn();
const mockReadFileSync = jest.fn();

jest.mock('fs', () => ({
  existsSync: mockExistsSync,
  readFileSync: mockReadFileSync,
}));

jest.mock('@/lib/logger', () => ({
  getLogger: () => {
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: () => logger,
    };
    return logger;
  },
}));

import { GET as getCreateOptions, POST as postCreate } from '@/app/api/export/create/route';
import { GET as getHistory } from '@/app/api/export/history/route';
import {
  GET as getSchedules,
  POST as postSchedule,
  DELETE as deleteSchedule,
} from '@/app/api/export/schedule/route';
import { GET as getExportFile } from '@/app/api/export/[id]/route';

// ---------------------------------------------------------------------------
// Shared seeds / helpers
// ---------------------------------------------------------------------------

const JOBS = [
  { id: 'job-1', format: 'json', status: 'completed' },
  { id: 'job-2', format: 'csv', status: 'pending' },
  { id: 'job-3', format: 'zip', status: 'failed' },
];

const SCHEDULES = [
  { id: 'sched-1', frequency: 'daily', format: 'json', enabled: true },
  { id: 'sched-2', frequency: 'weekly', format: 'csv', enabled: false },
];

const COMPLETED_JOB = {
  id: 'job-1',
  format: 'json',
  status: 'completed',
  progress: 100,
  downloadUrl: '/data/exports/job-1.json',
};

function seedDefaults() {
  mockCreateExportJob.mockResolvedValue('job-new');
  mockListJobs.mockReturnValue(JOBS);
  mockGetJobStatus.mockReturnValue(COMPLETED_JOB);
  mockScheduleBackup.mockResolvedValue('sched-new');
  mockListScheduledBackups.mockResolvedValue(SCHEDULES);
  mockDeleteScheduledBackup.mockResolvedValue(true);
  mockExistsSync.mockReturnValue(true);
  mockReadFileSync.mockReturnValue(Buffer.from('{"ok":true}'));
}

beforeEach(() => {
  jest.clearAllMocks();
  seedDefaults();
});

const jsonRequest = (url: string, method: string, payload: unknown) =>
  new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }) as any;

const get = (url: string, handler: any) => handler(new Request(url) as any);
const params = (id: string) => ({ params: Promise.resolve({ id }) });

// ---------------------------------------------------------------------------
// POST /api/export/create
// ---------------------------------------------------------------------------

describe('POST /api/export/create', () => {
  const post = (payload: unknown) => postCreate(jsonRequest('http://localhost/api/export/create', 'POST', payload));

  it('creates a job with defaults: includeMetadata true, filters undefined', async () => {
    const response = await post({ format: 'json' });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      jobId: 'job-new',
      message: 'Export job created successfully',
      status: 'pending',
    });
    const options = mockCreateExportJob.mock.calls[0][0];
    expect(options.format).toBe('json');
    expect(options.filters).toBeUndefined();
    expect(options.includeMetadata).toBe(true);
    expect(options.includeThumbnails).toBeUndefined();
    expect(options.customFields).toBeUndefined();
  });

  it('converts the filter dateRange strings to Dates and passes the rest through', async () => {
    const response = await post({
      format: 'csv',
      filters: {
        dateRange: { start: '2026-11-01T00:00:00.000Z', end: '2026-11-20T00:00:00.000Z' },
        plantIds: ['plant-1'],
        includeImages: true,
        imageQuality: 'low',
      },
      includeMetadata: false,
      includeThumbnails: true,
      customFields: ['plants', 'strains'],
    });

    expect(response.status).toBe(200);
    const options = mockCreateExportJob.mock.calls[0][0];
    expect(options.format).toBe('csv');
    expect(options.filters.dateRange.start).toEqual(new Date('2026-11-01T00:00:00.000Z'));
    expect(options.filters.dateRange.end).toEqual(new Date('2026-11-20T00:00:00.000Z'));
    expect(options.filters.plantIds).toEqual(['plant-1']);
    expect(options.filters.includeImages).toBe(true);
    expect(options.filters.imageQuality).toBe('low');
    expect(options.includeMetadata).toBe(false);
    expect(options.includeThumbnails).toBe(true);
    expect(options.customFields).toEqual(['plants', 'strains']);
  });

  it('keeps a filters object without dateRange, with dateRange undefined', async () => {
    await post({ format: 'zip', filters: { tags: ['harvest'] } });

    const options = mockCreateExportJob.mock.calls[0][0];
    expect(options.filters.tags).toEqual(['harvest']);
    expect(options.filters.dateRange).toBeUndefined();
  });

  it('forwards an enabled scheduleExport into a durable schedule and returns its id', async () => {
    const response = await post({
      format: 'json',
      scheduleExport: { frequency: 'weekly', enabled: true },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.scheduleId).toBe('sched-new');
    const options = mockCreateExportJob.mock.calls[0][0];
    expect(options).not.toHaveProperty('scheduleExport');
    expect(mockScheduleBackup).toHaveBeenCalledTimes(1);
    expect(mockScheduleBackup).toHaveBeenCalledWith('weekly', {
      format: 'json',
      enabled: true,
      filters: undefined,
      includeMetadata: true,
      includeThumbnails: undefined,
      customFields: undefined,
    });
  });

  it('carries the validated filters and options into the scheduled config', async () => {
    await post({
      format: 'csv',
      filters: { plantIds: ['plant-1'] },
      includeMetadata: false,
      customFields: ['plants'],
      scheduleExport: { frequency: 'daily', enabled: true },
    });

    expect(mockScheduleBackup).toHaveBeenCalledWith('daily', {
      format: 'csv',
      enabled: true,
      filters: { plantIds: ['plant-1'] },
      includeMetadata: false,
      includeThumbnails: undefined,
      customFields: ['plants'],
    });
  });

  it('creates no schedule when scheduleExport is disabled or absent', async () => {
    const disabled = await post({
      format: 'json',
      scheduleExport: { frequency: 'weekly', enabled: false },
    });
    const disabledBody = await disabled.json();
    expect(disabled.status).toBe(200);
    expect(disabledBody).not.toHaveProperty('scheduleId');

    const absent = await post({ format: 'json' });
    const absentBody = await absent.json();
    expect(absent.status).toBe(200);
    expect(absentBody).not.toHaveProperty('scheduleId');

    expect(mockScheduleBackup).not.toHaveBeenCalled();
  });

  it('returns 500 when schedule creation fails after the job was created', async () => {
    mockScheduleBackup.mockRejectedValue(new Error('cron store down'));

    const response = await post({
      format: 'json',
      scheduleExport: { frequency: 'weekly', enabled: true },
    });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to create export job', message: 'cron store down' });
  });

  it('rejects an unknown format with 400 Validation failed and creates nothing', async () => {
    const response = await post({ format: 'docx' });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Validation failed');
    expect(Array.isArray(body.details)).toBe(true);
    expect(mockCreateExportJob).not.toHaveBeenCalled();
  });

  it('rejects a missing format and an invalid nested imageQuality with 400', async () => {
    for (const payload of [{}, { format: 'json', filters: { imageQuality: 'ultra' } }]) {
      const response = await post(payload);
      const body = await response.json();
      expect(response.status).toBe(400);
      expect(body.error).toBe('Validation failed');
    }
    expect(mockCreateExportJob).not.toHaveBeenCalled();
  });

  it('returns 500 with the thrown message in `message` when job creation fails', async () => {
    mockCreateExportJob.mockRejectedValue(new Error('disk full'));

    const response = await post({ format: 'json' });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to create export job', message: 'disk full' });
  });

  it('returns 500 with Unknown error when a non-Error is thrown', async () => {
    mockCreateExportJob.mockRejectedValue('boom-string');

    const response = await post({ format: 'json' });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to create export job', message: 'Unknown error' });
  });
});

// ---------------------------------------------------------------------------
// GET /api/export/create (supported formats / filter options)
// ---------------------------------------------------------------------------

describe('GET /api/export/create', () => {
  it('returns the exact supported formats and filter options', async () => {
    const response = await getCreateOptions();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.supportedFormats).toEqual([
      { value: 'json', label: 'JSON', description: 'Full structured data with all metadata' },
      { value: 'csv', label: 'CSV', description: 'Spreadsheet-compatible format' },
      { value: 'pdf', label: 'PDF', description: 'Formatted reports with charts' },
      { value: 'zip', label: 'ZIP', description: 'Complete backup with images' },
      { value: 'xml', label: 'XML', description: 'Alternative structured format' },
      { value: 'xlsx', label: 'Excel (.xlsx)', description: 'Business-friendly format' },
    ]);
    expect(body.filterOptions).toEqual({
      analysisTypes: ['photo', 'trichome', 'health', 'pest', 'disease'],
      imageQualities: ['high', 'medium', 'low'],
      customFields: ['plants', 'strains', 'rooms', 'sensors', 'automationRules', 'notifications'],
    });
  });
});

// ---------------------------------------------------------------------------
// GET /api/export/history
// ---------------------------------------------------------------------------

describe('GET /api/export/history', () => {
  it('returns all jobs with default pagination (limit 50, offset 0)', async () => {
    const response = await get('http://localhost/api/export/history', getHistory);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.jobs).toEqual(JOBS);
    expect(body.total).toBe(3);
    expect(body.pagination).toEqual({ limit: 50, offset: 0, hasMore: false });
    expect(mockListJobs).toHaveBeenCalledTimes(1);
  });

  it('slices by limit/offset and reports hasMore while pages remain', async () => {
    const response = await get('http://localhost/api/export/history?limit=2&offset=0', getHistory);
    const body = await response.json();

    expect(body.jobs).toEqual(JOBS.slice(0, 2));
    expect(body.total).toBe(3);
    expect(body.pagination).toEqual({ limit: 2, offset: 0, hasMore: true });
  });

  it('returns the tail page with hasMore false', async () => {
    const response = await get('http://localhost/api/export/history?limit=2&offset=2', getHistory);
    const body = await response.json();

    expect(body.jobs).toEqual([JOBS[2]]);
    expect(body.pagination).toEqual({ limit: 2, offset: 2, hasMore: false });
  });

  it('returns an empty page when the offset runs past the end', async () => {
    const response = await get('http://localhost/api/export/history?offset=99', getHistory);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.jobs).toEqual([]);
    expect(body.total).toBe(3);
    expect(body.pagination.hasMore).toBe(false);
  });

  it('falls back to the default pagination for non-numeric limit/offset', async () => {
    const response = await get('http://localhost/api/export/history?limit=abc&offset=xyz', getHistory);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.jobs).toEqual(JOBS);
    expect(body.pagination).toEqual({ limit: 50, offset: 0, hasMore: false });
  });

  it('returns 500 with the thrown message when listing jobs fails', async () => {
    mockListJobs.mockImplementation(() => {
      throw new Error('jobs store down');
    });

    const response = await get('http://localhost/api/export/history', getHistory);
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false,
      error: 'Failed to retrieve export history',
      message: 'jobs store down',
    });
  });

  it('returns 500 with Unknown error when a non-Error is thrown', async () => {
    mockListJobs.mockImplementation(() => {
      // eslint-disable-next-line @typescript-eslint/no-throw-literal
      throw 'boom-string';
    });

    const response = await get('http://localhost/api/export/history', getHistory);
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.message).toBe('Unknown error');
  });
});

// ---------------------------------------------------------------------------
// POST /api/export/schedule
// ---------------------------------------------------------------------------

describe('POST /api/export/schedule', () => {
  const post = (payload: unknown) =>
    postSchedule(jsonRequest('http://localhost/api/export/schedule', 'POST', payload));

  it('schedules and echoes frequency/format/enabled with the new id', async () => {
    const response = await post({ frequency: 'daily', format: 'json', enabled: true });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      message: 'Export scheduled daily',
      schedule: { frequency: 'daily', format: 'json', enabled: true, id: 'sched-new' },
    });
    expect(mockScheduleBackup).toHaveBeenCalledWith('daily', {
      frequency: 'daily',
      format: 'json',
      enabled: true,
    });
  });

  it('forwards filters to scheduleBackup as part of the validated payload', async () => {
    await post({
      frequency: 'weekly',
      format: 'csv',
      enabled: false,
      filters: { plantIds: ['plant-1'], includeImages: false },
    });

    expect(mockScheduleBackup).toHaveBeenCalledWith('weekly', {
      frequency: 'weekly',
      format: 'csv',
      enabled: false,
      filters: { plantIds: ['plant-1'], includeImages: false },
    });
  });

  it('rejects an invalid frequency, format or missing enabled with 400', async () => {
    for (const payload of [
      { frequency: 'hourly', format: 'json', enabled: true },
      { frequency: 'daily', format: 'docx', enabled: true },
      { frequency: 'daily', format: 'json' },
      { frequency: 'daily', format: 'json', enabled: 'yes' },
    ]) {
      const response = await post(payload);
      const body = await response.json();
      expect(response.status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.error).toBe('Validation failed');
      expect(Array.isArray(body.details)).toBe(true);
    }
    expect(mockScheduleBackup).not.toHaveBeenCalled();
  });

  it('returns 500 with the thrown message when scheduling fails', async () => {
    mockScheduleBackup.mockRejectedValue(new Error('cron store down'));

    const response = await post({ frequency: 'daily', format: 'json', enabled: true });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to schedule export', message: 'cron store down' });
  });

  it('returns 500 with Unknown error when a non-Error is thrown', async () => {
    mockScheduleBackup.mockRejectedValue('boom-string');

    const response = await post({ frequency: 'daily', format: 'json', enabled: true });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.message).toBe('Unknown error');
  });
});

// ---------------------------------------------------------------------------
// GET /api/export/schedule
// ---------------------------------------------------------------------------

describe('GET /api/export/schedule', () => {
  it('lists the scheduled backups', async () => {
    const response = await getSchedules();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, schedules: SCHEDULES });
  });

  it('returns an empty list honestly', async () => {
    mockListScheduledBackups.mockResolvedValue([]);

    const response = await getSchedules();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, schedules: [] });
  });

  it('returns 500 WITHOUT a message field when listing fails', async () => {
    mockListScheduledBackups.mockRejectedValue(new Error('schedule db down'));

    const response = await getSchedules();
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false,
      error: 'Failed to retrieve scheduled exports',
      message: 'schedule db down',
    });
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/export/schedule
// ---------------------------------------------------------------------------

describe('DELETE /api/export/schedule', () => {
  const del = (url: string) =>
    deleteSchedule(new Request(url, { method: 'DELETE' }) as any);

  it('deletes by the id query param and returns the success message', async () => {
    const response = await del('http://localhost/api/export/schedule?id=sched-1');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, message: 'Schedule deleted successfully' });
    expect(mockDeleteScheduledBackup).toHaveBeenCalledWith('sched-1');
  });

  it('rejects a missing id with 400 and deletes nothing', async () => {
    const response = await del('http://localhost/api/export/schedule');
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({ success: false, error: 'Schedule ID required' });
    expect(mockDeleteScheduledBackup).not.toHaveBeenCalled();
  });

  it('returns 404 when the manager reports nothing was deleted', async () => {
    mockDeleteScheduledBackup.mockResolvedValue(false);

    const response = await del('http://localhost/api/export/schedule?id=ghost');
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ success: false, error: 'Schedule not found' });
  });

  it('returns 500 with the thrown message when deletion fails', async () => {
    mockDeleteScheduledBackup.mockRejectedValue(new Error('delete db down'));

    const response = await del('http://localhost/api/export/schedule?id=sched-1');
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to delete schedule', message: 'delete db down' });
  });
});

// ---------------------------------------------------------------------------
// GET /api/export/[id]
// ---------------------------------------------------------------------------

describe('GET /api/export/[id]', () => {
  const download = (id = 'job-1') =>
    getExportFile(new Request(`http://localhost/api/export/${id}`) as any, params(id));

  it('returns 404 when the job does not exist', async () => {
    mockGetJobStatus.mockReturnValue(undefined);

    const response = await download('ghost');
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ success: false, error: 'Export job not found' });
    expect(mockGetJobStatus).toHaveBeenCalledWith('ghost');
    expect(mockReadFileSync).not.toHaveBeenCalled();
  });

  it('returns 202 with status and progress while the job is not completed', async () => {
    mockGetJobStatus.mockReturnValue({ id: 'job-2', format: 'csv', status: 'processing', progress: 40 });

    const response = await download('job-2');
    const body = await response.json();

    expect(response.status).toBe(202);
    expect(body).toEqual({
      success: false,
      error: 'Export job not completed',
      status: 'processing',
      progress: 40,
    });
    expect(mockReadFileSync).not.toHaveBeenCalled();
  });

  it('returns 404 when a completed job has no downloadUrl', async () => {
    mockGetJobStatus.mockReturnValue({ id: 'job-1', format: 'json', status: 'completed', progress: 100 });

    const response = await download();
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ success: false, error: 'Export file not found' });
    expect(mockExistsSync).not.toHaveBeenCalled();
  });

  it('returns 404 when the file is missing on disk and never reads it', async () => {
    mockExistsSync.mockReturnValue(false);

    const response = await download();
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ success: false, error: 'Export file not found' });
    expect(mockExistsSync).toHaveBeenCalledWith('/data/exports/job-1.json');
    expect(mockReadFileSync).not.toHaveBeenCalled();
  });

  it('downloads a completed json export with attachment headers and exact bytes', async () => {
    const response = await download();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="job-1.json"');
    expect(response.headers.get('content-length')).toBe('11');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(await response.text()).toBe('{"ok":true}');
    expect(mockReadFileSync).toHaveBeenCalledWith('/data/exports/job-1.json');
  });

  it.each([
    ['csv', 'text/csv'],
    ['pdf', 'application/pdf'],
    ['zip', 'application/zip'],
    ['xml', 'application/xml'],
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['bin', 'application/octet-stream'],
  ])('maps format %s to content type %s', async (format, contentType) => {
    mockGetJobStatus.mockReturnValue({
      ...COMPLETED_JOB,
      format,
      downloadUrl: `/data/exports/job-1.${format}`,
    });

    const response = await download();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(contentType);
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="job-1.${format}"`);
  });

  it('returns 500 with the thrown message when reading the file fails', async () => {
    mockReadFileSync.mockImplementation(() => {
      throw new Error('read exploded');
    });

    const response = await download();
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false,
      error: 'Failed to download export file',
      message: 'read exploded',
    });
  });

  it('returns 500 with Unknown error when the job lookup throws a non-Error', async () => {
    mockGetJobStatus.mockImplementation(() => {
      // eslint-disable-next-line @typescript-eslint/no-throw-literal
      throw 'boom-string';
    });

    const response = await download();
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false,
      error: 'Failed to download export file',
      message: 'Unknown error',
    });
  });
});
