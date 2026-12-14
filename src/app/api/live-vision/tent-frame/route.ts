import { NextResponse } from 'next/server';
import {
  findTentFrameByCapturedAt,
  findTentFrameByFilename,
  listTentFrames,
  readTentFrame,
  type TentFrame,
  type TentFrameView,
} from '@/lib/plant-images';
import { getLogger } from '@/lib/logger';

const log = getLogger().child({ tag: '[LIVE-VISION]' });

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function publicFrame(frame: TentFrame) {
  return {
    view: frame.view,
    filename: frame.filename,
    capturedAt: frame.capturedAt,
    fileSize: frame.fileSize,
    contentType: frame.contentType,
    width: frame.width,
    height: frame.height,
    url: `/api/live-vision/tent-frame?format=image&view=${frame.view}&v=${encodeURIComponent(frame.capturedAt)}&file=${encodeURIComponent(frame.filename)}`,
  };
}

function parseView(raw: string | null): TentFrameView | null | 'invalid' {
  if (raw === null) return null;
  if (raw === 'main' || raw === 'bottom') return raw;
  return 'invalid';
}

/**
 * GET /api/live-vision/tent-frame — newest Spectron tent frame metadata.
 * GET /api/live-vision/tent-frame?format=image&view=main|bottom — frame bytes.
 *
 * Metadata always answers 200 with available:false when no frame exists yet,
 * so the client can show an honest empty state instead of spinning. The
 * image form answers 404 for a missing requested view and never silently
 * substitutes the other view. When the image form carries the metadata's
 * version (`v`) and/or bare filename (`file`), it serves exactly that
 * frame — 404 if it is gone or was overwritten — so the bytes always match
 * the label the client displayed. Without a pin it serves the newest.
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const view = parseView(url.searchParams.get('view'));
    if (view === 'invalid') {
      return NextResponse.json(
        { success: false, error: 'view must be main or bottom' },
        { status: 400 },
      );
    }
    const wantImage = url.searchParams.get('format') === 'image';

    const frames = await listTentFrames();
    const selected = view ? frames[view] : (frames.main ?? frames.bottom);

    if (wantImage) {
      const pinnedFilename = url.searchParams.get('file') ?? url.searchParams.get('filename');
      const pinnedVersion = url.searchParams.get('v');
      let frameToServe = selected;
      if (pinnedFilename !== null || pinnedVersion !== null) {
        let pinned: TentFrame | null = null;
        if (pinnedFilename !== null) {
          pinned = await findTentFrameByFilename(pinnedFilename);
          if (pinned && view && pinned.view !== view) pinned = null;
          // Same filename overwritten by a newer capture: the pinned frame
          // no longer exists, so its version must not match another frame.
          if (pinned && pinnedVersion !== null && pinned.capturedAt !== pinnedVersion) pinned = null;
        } else if (pinnedVersion !== null) {
          pinned = await findTentFrameByCapturedAt(view, pinnedVersion);
        }
        frameToServe = pinned;
      }
      if (!frameToServe) {
        return NextResponse.json(
          { success: false, error: 'No tent frame available for this view yet', data: { available: false, view } },
          { status: 404 },
        );
      }
      let buffer: Buffer;
      let contentType: string;
      try {
        ({ buffer, contentType } = await readTentFrame(frameToServe.filename));
      } catch (readError) {
        if ((readError as NodeJS.ErrnoException)?.code === 'ENOENT') {
          return NextResponse.json(
            { success: false, error: 'No tent frame available for this view yet', data: { available: false, view } },
            { status: 404 },
          );
        }
        throw readError;
      }
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(buffer.length),
          'Cache-Control': 'private, no-cache',
          'X-Content-Type-Options': 'nosniff',
          'X-Tent-View': frameToServe.view,
          'X-Tent-Captured-At': frameToServe.capturedAt,
        },
      });
    }

    return NextResponse.json({
      success: true,
      data: {
        available: Boolean(selected),
        view: selected?.view ?? view,
        capturedAt: selected?.capturedAt ?? null,
        frame: selected ? publicFrame(selected) : null,
        frames: {
          main: frames.main ? publicFrame(frames.main) : null,
          bottom: frames.bottom ? publicFrame(frames.bottom) : null,
        },
        viewsAvailable: (['main', 'bottom'] as TentFrameView[]).filter((candidate) => frames[candidate] !== null),
      },
    });
  } catch (error) {
    log.error('live-vision.tent_frame_failed', { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ success: false, error: 'Failed to load tent frame' }, { status: 500 });
  }
}
