import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_PLANT_IMAGE_BYTES = 25 * 1024 * 1024;

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const EXTENSION_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

export interface StoredPlantImage {
  id: string;
  url: string;
  filename: string;
  description?: string;
  type: string;
  capturedAt: string;
  uploadedAt: string;
  fileSize: number;
  dimensions: { width: number; height: number };
  isPrimary: boolean;
  tags: string[];
  storageKey: string;
}

export function plantImageRoot(): string {
  const configured = process.env.CANNAAI_PLANT_IMAGE_DIR?.trim();
  if (configured) return path.resolve(configured);
  // The Robin deployment keeps every grow artifact on the plant store.
  // The repository lives at ~/cannaai and the plant store at ~/plants.
  return path.resolve(process.cwd(), '..', 'plants', 'photos', 'cannaai');
}

function extensionFor(file: File, buffer: Buffer): string | null {
  const byMime = MIME_EXTENSIONS[file.type];
  if (byMime) return byMime;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 6 && buffer.subarray(0, 6).toString('ascii').startsWith('GIF8')) return 'gif';
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) return 'webp';
  return null;
}

async function imageDimensions(buffer: Buffer): Promise<{ width: number; height: number }> {
  try {
    const sharp = (await import('sharp')).default;
    const metadata = await sharp(buffer).metadata();
    return { width: metadata.width || 0, height: metadata.height || 0 };
  } catch {
    return { width: 0, height: 0 };
  }
}

export async function savePlantImage(
  plantId: string,
  file: File,
  options: { description?: string; type?: string; isPrimary?: boolean } = {},
): Promise<StoredPlantImage> {
  if (!file || typeof file.arrayBuffer !== 'function') {
    throw new Error('An image file is required.');
  }
  if (file.size > MAX_PLANT_IMAGE_BYTES) {
    throw new Error('Plant image is larger than the 25 MB limit.');
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length === 0) throw new Error('Plant image file is empty.');
  const extension = extensionFor(file, buffer);
  if (!extension) throw new Error('Unsupported plant image type. Use JPEG, PNG, WebP, or GIF.');

  const id = randomUUID();
  const storageKey = `${plantId}/${id}.${extension}`;
  const target = resolvePlantImagePath(storageKey);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, buffer, { flag: 'wx' });

  const now = new Date().toISOString();
  return {
    id,
    url: `/api/plants/${encodeURIComponent(plantId)}/images/${id}`,
    filename: file.name || `plant-${id}.${extension}`,
    description: options.description || undefined,
    type: options.type || 'overview',
    capturedAt: now,
    uploadedAt: now,
    fileSize: buffer.length,
    dimensions: await imageDimensions(buffer),
    isPrimary: Boolean(options.isPrimary),
    tags: [],
    storageKey,
  };
}

// Tent camera (Spectron) frames live beside the uploaded plant photos on
// the Robin plant store: uploads in photos/cannaai, camera frames in
// photos/pk2, e.g. 2026-12-14-am-spectron.jpg (main/top view) and
// 2026-12-14-am-spectron-bottom.jpg (under-canopy view). They are read
// through the same extension/content-type handling as stored plant images
// rather than a parallel photo store.
export type TentFrameView = 'main' | 'bottom';

export interface TentFrame {
  view: TentFrameView;
  filename: string;
  capturedAt: string;
  fileSize: number;
  contentType: string;
  width: number;
  height: number;
}

export function tentCameraDir(): string {
  const configured = process.env.CANNAAI_TENT_CAMERA_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.join(path.dirname(plantImageRoot()), 'pk2');
}

function tentFrameView(filename: string): TentFrameView | null {
  const lower = filename.toLowerCase();
  if (/-spectron-bottom\.(jpg|jpeg|png|webp|gif)$/.test(lower)) return 'bottom';
  if (/-spectron\.(jpg|jpeg|png|webp|gif)$/.test(lower)) return 'main';
  return null;
}

async function fileDimensions(filePath: string): Promise<{ width: number; height: number }> {
  try {
    const sharp = (await import('sharp')).default;
    const metadata = await sharp(filePath).metadata();
    return { width: metadata?.width || 0, height: metadata?.height || 0 };
  } catch {
    return { width: 0, height: 0 };
  }
}

async function scanTentFrames(): Promise<TentFrame[]> {
  const root = tentCameraDir();
  let entries: Array<{ name: string; isFile: () => boolean }>;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const frames: TentFrame[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const view = tentFrameView(entry.name);
    if (!view) continue;
    const filePath = path.join(root, entry.name);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(filePath);
    } catch {
      continue;
    }
    if (!info.isFile()) continue;
    const extension = path.extname(entry.name).slice(1).toLowerCase();
    const dimensions = await fileDimensions(filePath);
    frames.push({
      view,
      filename: entry.name,
      // Capture time is the file's mtime: the filename only carries the
      // date and am/pm, not the clock time.
      capturedAt: info.mtime.toISOString(),
      fileSize: info.size,
      contentType: EXTENSION_MIME[extension],
      width: dimensions.width,
      height: dimensions.height,
    });
  }
  frames.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
  return frames;
}

export async function listTentFrames(): Promise<Record<TentFrameView, TentFrame | null>> {
  const newest: Record<TentFrameView, TentFrame | null> = { main: null, bottom: null };
  for (const frame of await scanTentFrames()) {
    if (!newest[frame.view]) newest[frame.view] = frame;
  }
  return newest;
}

/** Exact frame named by a bare filename from a metadata response, or null. */
export async function findTentFrameByFilename(filename: string): Promise<TentFrame | null> {
  const basename = path.basename(filename);
  if (!tentFrameView(basename)) return null;
  const frames = await scanTentFrames();
  return frames.find((frame) => frame.filename === basename) ?? null;
}

/** Exact frame whose capture time matches a metadata response's version. */
export async function findTentFrameByCapturedAt(
  view: TentFrameView | null,
  capturedAt: string,
): Promise<TentFrame | null> {
  const frames = await scanTentFrames();
  return frames.find((frame) => frame.capturedAt === capturedAt && (!view || frame.view === view)) ?? null;
}

export async function readTentFrame(filename: string): Promise<{ buffer: Buffer; contentType: string }> {
  const root = tentCameraDir();
  const resolved = path.resolve(root, path.basename(filename));
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error('Invalid tent frame filename.');
  }
  const extension = path.extname(resolved).slice(1).toLowerCase();
  const contentType = EXTENSION_MIME[extension];
  if (!contentType) throw new Error('Unsupported tent frame type.');
  return { buffer: await readFile(resolved), contentType };
}

export function resolvePlantImagePath(storageKey: string): string {
  const root = plantImageRoot();
  const resolved = path.resolve(root, storageKey);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error('Invalid plant image storage key.');
  }
  return resolved;
}

export async function readPlantImage(storageKey: string): Promise<{ buffer: Buffer; contentType: string }> {
  const filePath = resolvePlantImagePath(storageKey);
  const extension = path.extname(filePath).slice(1).toLowerCase();
  const contentType = EXTENSION_MIME[extension];
  if (!contentType) throw new Error('Unsupported stored plant image type.');
  return { buffer: await readFile(filePath), contentType };
}

export async function deletePlantImageFile(record: unknown): Promise<void> {
  if (!record || typeof record !== 'object') return;
  const storageKey = (record as { storageKey?: unknown }).storageKey;
  if (typeof storageKey !== 'string' || !storageKey) return;
  try {
    await unlink(resolvePlantImagePath(storageKey));
  } catch {
    // The database record is the source of truth for the UI. A file that was
    // already removed manually should not make image deletion fail.
  }
}

export function publicPlantImage<T extends Record<string, unknown>>(record: T): T {
  // storageKey is a server-side locator. The API contract exposes the file
  // through its /file URL, never through a filesystem path.
  const { storageKey: _storageKey, ...rest } = record as T & { storageKey?: unknown };
  return rest as T;
}
