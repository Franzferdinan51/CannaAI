/** @jest-environment node */

/**
 * GET /api/live-vision/tent-frame — newest Spectron tent frame.
 *
 * Pins the contracts the Tent camera source in Live Vision relies on:
 *  - the newest file per view wins (main vs spectron-bottom), and other
 *    files in the directory are ignored;
 *  - capturedAt comes from the file mtime, and no server filesystem path
 *    leaks (filename only);
 *  - no frame yet is an honest available:false (metadata) / 404 (image),
 *    never a fabricated image;
 *  - asking for a missing view never silently serves the other view;
 *  - an unknown view is a 400.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { GET } from '@/app/api/live-vision/tent-frame/route';

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function request(query = '') {
  return new Request(`http://localhost/api/live-vision/tent-frame${query}`);
}

function writeFrame(dir: string, filename: string, mtimeIso: string, bytes: Buffer = JPEG_BYTES) {
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, bytes);
  const when = new Date(mtimeIso);
  fs.utimesSync(filePath, when, when);
  return filePath;
}

describe('/api/live-vision/tent-frame', () => {
  let tentDir = '';
  const previousTentDir = process.env.CANNAAI_TENT_CAMERA_DIR;

  beforeEach(() => {
    tentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cannaai-tent-frames-'));
    process.env.CANNAAI_TENT_CAMERA_DIR = tentDir;
  });

  afterEach(() => {
    fs.rmSync(tentDir, { recursive: true, force: true });
    if (previousTentDir === undefined) delete process.env.CANNAAI_TENT_CAMERA_DIR;
    else process.env.CANNAAI_TENT_CAMERA_DIR = previousTentDir;
  });

  it('serves an honest empty state when no tent frame exists yet', async () => {
    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.available).toBe(false);
    expect(body.data.frame).toBeNull();
    expect(body.data.capturedAt).toBeNull();
    expect(body.data.frames).toEqual({ main: null, bottom: null });
    expect(body.data.viewsAvailable).toEqual([]);

    const imageResponse = await GET(request('?format=image&view=main'));
    expect(imageResponse.status).toBe(404);
    const imageBody = await imageResponse.json();
    expect(imageBody.success).toBe(false);
    expect(imageBody.data.available).toBe(false);
  });

  it('treats a missing tent directory as no frame, not an error', async () => {
    process.env.CANNAAI_TENT_CAMERA_DIR = path.join(tentDir, 'does-not-exist');

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.available).toBe(false);
    expect(body.data.frames).toEqual({ main: null, bottom: null });
  });

  it('returns the newest frame per view with its capture timestamp, ignoring other files', async () => {
    writeFrame(tentDir, '2026-12-13-pm-spectron.jpg', '2026-12-13T20:22:00.000Z');
    writeFrame(tentDir, '2026-12-14-am-spectron.jpg', '2026-12-14T08:22:00.000Z');
    writeFrame(tentDir, '2026-12-14-am-spectron-bottom.jpg', '2026-12-14T08:23:00.000Z');
    // Newest file overall, but not a Spectron frame name: must be ignored.
    writeFrame(tentDir, '2026-12-14-am-phone-photo.jpg', '2026-12-14T09:00:00.000Z');

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.available).toBe(true);
    expect(body.data.view).toBe('main');
    expect(body.data.capturedAt).toBe('2026-12-14T08:22:00.000Z');
    expect(body.data.frame).toEqual(expect.objectContaining({
      view: 'main',
      filename: '2026-12-14-am-spectron.jpg',
      capturedAt: '2026-12-14T08:22:00.000Z',
      contentType: 'image/jpeg',
      fileSize: JPEG_BYTES.length,
      url: expect.stringContaining('/api/live-vision/tent-frame?format=image&view=main'),
    }));
    expect(body.data.frames.bottom).toEqual(expect.objectContaining({
      view: 'bottom',
      filename: '2026-12-14-am-spectron-bottom.jpg',
      capturedAt: '2026-12-14T08:23:00.000Z',
    }));
    expect(body.data.viewsAvailable).toEqual(['main', 'bottom']);
    // Server filesystem paths never leak; only the bare filename is exposed.
    expect(JSON.stringify(body)).not.toContain(tentDir);
  });

  it('lets the client ask for the bottom view explicitly', async () => {
    writeFrame(tentDir, '2026-12-14-am-spectron.jpg', '2026-12-14T08:22:00.000Z');
    writeFrame(tentDir, '2026-12-14-am-spectron-bottom.jpg', '2026-12-14T08:23:00.000Z', Buffer.from('bottom-bytes'));

    const response = await GET(request('?view=bottom'));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.data.view).toBe('bottom');
    expect(body.data.frame.filename).toBe('2026-12-14-am-spectron-bottom.jpg');

    const imageResponse = await GET(request('?format=image&view=bottom'));
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers.get('content-type')).toBe('image/jpeg');
    expect(imageResponse.headers.get('x-tent-view')).toBe('bottom');
    expect(imageResponse.headers.get('x-tent-captured-at')).toBe('2026-12-14T08:23:00.000Z');
    expect(Buffer.from(await imageResponse.arrayBuffer()).toString()).toBe('bottom-bytes');
  });

  it('never substitutes the main view when the requested bottom view is missing', async () => {
    writeFrame(tentDir, '2026-12-14-am-spectron.jpg', '2026-12-14T08:22:00.000Z');

    const response = await GET(request('?view=bottom'));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.data.available).toBe(false);
    expect(body.data.view).toBe('bottom');
    expect(body.data.frame).toBeNull();
    expect(body.data.frames.main.filename).toBe('2026-12-14-am-spectron.jpg');
    expect(body.data.frames.bottom).toBeNull();

    const imageResponse = await GET(request('?format=image&view=bottom'));
    expect(imageResponse.status).toBe(404);
  });

  it('serves the exact frame a metadata response described, then 404s once it is gone', async () => {
    const frameA = writeFrame(tentDir, '2026-12-14-am-spectron.jpg', '2026-12-14T08:22:00.000Z', Buffer.from('frame-a-bytes'));

    const metadata = await (await GET(request('?view=main'))).json();
    expect(metadata.data.frame.filename).toBe('2026-12-14-am-spectron.jpg');
    const urlA = metadata.data.frame.url as string;
    expect(urlA).toContain(`v=${encodeURIComponent('2026-12-14T08:22:00.000Z')}`);
    expect(urlA).toContain('file=2026-12-14-am-spectron.jpg');

    // A newer frame lands between the metadata fetch and the image fetch.
    writeFrame(tentDir, '2026-12-14-pm-spectron.jpg', '2026-12-14T20:22:00.000Z', Buffer.from('frame-b-bytes'));

    const pinned = await GET(new Request(`http://localhost${urlA}`));
    expect(pinned.status).toBe(200);
    expect(pinned.headers.get('x-tent-captured-at')).toBe('2026-12-14T08:22:00.000Z');
    expect(Buffer.from(await pinned.arrayBuffer()).toString()).toBe('frame-a-bytes');

    // Once frame A is deleted its URL 404s instead of substituting frame B.
    fs.unlinkSync(frameA);
    const gone = await GET(new Request(`http://localhost${urlA}`));
    expect(gone.status).toBe(404);

    // An unpinned request still serves the newest frame.
    const newest = await GET(request('?format=image&view=main'));
    expect(newest.status).toBe(200);
    expect(Buffer.from(await newest.arrayBuffer()).toString()).toBe('frame-b-bytes');
  });

  it('rejects an unknown view instead of guessing', async () => {
    writeFrame(tentDir, '2026-12-14-am-spectron.jpg', '2026-12-14T08:22:00.000Z');

    const response = await GET(request('?view=sideways'));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toContain('main or bottom');
  });
});
