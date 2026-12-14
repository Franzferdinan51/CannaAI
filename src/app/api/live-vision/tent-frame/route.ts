import { NextResponse } from 'next/server';
import { listTentFrames, readTentFrame, type TentFrame, type TentFrameView } from '@/lib/plant-images';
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
    url: `/api/live-vision/tent-frame?format=image&view=${frame.view}&v=${encodeURIComponent(frame.capturedAt)}`,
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
 * substitutes the other view.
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
      if (!selected) {
        return NextResponse.json(
          { success: false, error: 'No tent frame available for this view yet', data: { available: false, view } },
          { status: 404 },
        );
      }
      const { buffer, contentType } = await readTentFrame(selected.filename);
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(buffer.length),
          'Cache-Control': 'private, no-cache',
          'X-Content-Type-Options': 'nosniff',
          'X-Tent-View': selected.view,
          'X-Tent-Captured-At': selected.capturedAt,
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
