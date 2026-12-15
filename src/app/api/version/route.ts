import { NextResponse } from 'next/server';
import { execFile } from 'node:child_process';

// Export configuration for dual-mode compatibility
export const dynamic = 'force-dynamic';
export const revalidate = false;
export const runtime = 'nodejs';

/**
 * Build/version info.
 *
 * Previously this route ran four synchronous `git` commands (`execSync` with a
 * 1.5 s timeout each) on the request path, blocking the whole Node event loop
 * for up to ~6 s every time the 60 s cache expired — and /api/version is a
 * public route, so anyone could repeatedly trigger that stall. It now runs
 * `git` through async `execFile`, caches for 5 minutes, and serves a stale
 * value while a single background refresh runs (never more than one at once).
 */
type BuildInfo = {
  name: string;
  version: string;
  node: string;
  build: {
    sha: string | null;
    longSha: string | null;
    describe: string | null;
    branch: string | null;
    builtAt: string;
  };
};

const CACHE_TTL_MS = 5 * 60_000;
const GIT_TIMEOUT_MS = 1500;

let cached: { value: BuildInfo; ts: number } | null = null;
let inFlight: Promise<BuildInfo> | null = null;

function git(args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd: process.cwd(), encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (error, stdout) => resolve(error ? null : stdout.trim()),
    );
  });
}

async function computeBuildInfo(): Promise<BuildInfo> {
  const [sha, longSha, describe, branch] = await Promise.all([
    git(['rev-parse', '--short', 'HEAD']),
    git(['rev-parse', 'HEAD']),
    git(['describe', '--tags', '--always', '--dirty']),
    git(['rev-parse', '--abbrev-ref', 'HEAD']),
  ]);

  return {
    name: 'CannaAI',
    version: process.env.npm_package_version || '0.2.0',
    node: process.versions.node,
    build: {
      sha: sha || process.env.GIT_SHA || null,
      longSha: longSha || null,
      describe: describe || null,
      branch: branch || process.env.GIT_BRANCH || null,
      builtAt: new Date().toISOString(),
    },
  };
}

function refresh(): Promise<BuildInfo> {
  if (!inFlight) {
    inFlight = computeBuildInfo()
      .then((value) => {
        cached = { value, ts: Date.now() };
        return value;
      })
      .catch(() => cached?.value ?? {
        name: 'CannaAI',
        version: process.env.npm_package_version || '0.2.0',
        node: process.versions.node,
        build: {
          sha: process.env.GIT_SHA || null,
          longSha: null,
          describe: null,
          branch: process.env.GIT_BRANCH || null,
          builtAt: new Date().toISOString(),
        },
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

export async function GET() {
  // For static export, provide client-side compatibility response
  const isStaticExport = process.env.BUILD_MODE === 'static';
  if (isStaticExport) {
    return NextResponse.json({
      success: false,
      message: 'This API is handled client-side in static export mode.',
      clientSide: true,
      buildMode: 'static'
    });
  }

  const now = Date.now();
  if (cached && now - cached.ts < CACHE_TTL_MS) {
    return NextResponse.json(cached.value, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (cached) {
    // Stale-while-revalidate: answer immediately, refresh once in the background.
    void refresh();
    return NextResponse.json(cached.value, { headers: { 'Cache-Control': 'no-store' } });
  }
  const value = await refresh();
  return NextResponse.json(value, { headers: { 'Cache-Control': 'no-store' } });
}
