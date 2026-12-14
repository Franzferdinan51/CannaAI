import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Camera, RefreshCw, Sparkles, AlertCircle } from 'lucide-react';
import { getLogger } from '../../lib/logger-browser';

const REFRESH_INTERVAL_MS = 45_000;

type TentView = 'main' | 'bottom';

interface TentFrameInfo {
  view: TentView;
  filename: string;
  capturedAt: string;
  fileSize: number;
  contentType: string;
  width: number;
  height: number;
  url: string;
}

interface TentFrameResponse {
  available: boolean;
  view: TentView | null;
  capturedAt: string | null;
  frame: TentFrameInfo | null;
  frames: Record<TentView, TentFrameInfo | null>;
  viewsAvailable: TentView[];
}

interface TentCameraProps {
  onImageCapture: (imageData: string, deviceInfo: any) => void;
  isAnalyzing?: boolean;
}

function formatCaptureTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

export default function TentCamera({ onImageCapture, isAnalyzing = false }: TentCameraProps) {
  const [frames, setFrames] = useState<Record<TentView, TentFrameInfo | null>>({ main: null, bottom: null });
  const [selectedView, setSelectedView] = useState<TentView>('main');
  const [loaded, setLoaded] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [lastChecked, setLastChecked] = useState<string | null>(null);
  const [fetchingImage, setFetchingImage] = useState(false);
  const mountedRef = useRef(true);

  const loadFrame = useCallback(async () => {
    setChecking(true);
    try {
      const response = await fetch('/api/live-vision/tent-frame', { cache: 'no-store' });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.success) {
        throw new Error(body?.error || `Request failed (${response.status})`);
      }
      const data = body.data as TentFrameResponse;
      if (!mountedRef.current) return;
      setFrames({
        main: data.frames?.main ?? null,
        bottom: data.frames?.bottom ?? null,
      });
      setError('');
      setLastChecked(new Date().toLocaleTimeString());
    } catch (err) {
      getLogger().error('tent_camera_frame_load_failed', { error: err instanceof Error ? err.message : 'unknown' });
      if (mountedRef.current) {
        setError('Could not check for a tent frame. Use Refresh to try again.');
      }
    } finally {
      if (mountedRef.current) {
        setLoaded(true);
        setChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadFrame();
    const timer = window.setInterval(() => void loadFrame(), REFRESH_INTERVAL_MS);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }, [loadFrame]);

  const frame = frames[selectedView];
  const bothViews = Boolean(frames.main && frames.bottom);

  const handleAnalyze = useCallback(async () => {
    if (!frame || fetchingImage || isAnalyzing) return;
    setFetchingImage(true);
    try {
      const response = await fetch(frame.url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Frame request failed (${response.status})`);
      const blob = await response.blob();
      const imageData = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error || new Error('Could not read frame'));
        reader.readAsDataURL(blob);
      });
      onImageCapture(imageData, {
        deviceId: `tent-camera-${frame.view}`,
        label: frame.view === 'main' ? 'Tent camera — main view' : 'Tent camera — under-canopy view',
        mode: 'webcam',
        resolution: { width: frame.width || 0, height: frame.height || 0 },
        timestamp: frame.capturedAt,
        format: 'tent_frame',
        magnification: 1,
        deviceType: 'Spectron tent camera',
      });
    } catch (err) {
      getLogger().error('tent_camera_analyze_failed', { error: err instanceof Error ? err.message : 'unknown' });
      setError('Could not load this frame for analysis. Try Refresh, then Analyze again.');
    } finally {
      setFetchingImage(false);
    }
  }, [frame, fetchingImage, isAnalyzing, onImageCapture]);

  return (
    <Card className="bg-slate-800/50 border-slate-600">
      <CardHeader className="pb-4">
        <CardTitle className="flex items-center justify-between text-slate-200">
          <span className="flex items-center">
            <Camera className="h-5 w-5 mr-2" />
            Tent camera
          </span>
          <Badge variant="outline" className="border-amber-600 text-amber-400">
            Still frame{selectedView === 'bottom' ? ' · under-canopy' : ' · main view'}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <Alert className="border-red-600 bg-red-950/50">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {loaded && !error && !frame ? (
          <div className="rounded-lg border border-slate-700 bg-slate-900/40 p-6 text-center space-y-2">
            <p className="text-slate-200 font-medium">No tent frame yet</p>
            <p className="text-sm text-slate-400">
              {selectedView === 'bottom'
                ? 'No under-canopy frame has been saved yet. The main view may still have one.'
                : 'Spectron frames saved by the grow tent will appear here. Nothing is wrong — there is simply no frame to show yet.'}
            </p>
          </div>
        ) : frame ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <p className="text-sm text-slate-200">
                Captured <span className="font-semibold text-slate-100">{formatCaptureTime(frame.capturedAt)}</span>
              </p>
              <Badge variant="outline" className="border-slate-600 text-slate-300">
                Still photo — refreshes every 45 seconds
              </Badge>
            </div>
            <img
              key={frame.url}
              src={frame.url}
              alt={`Tent camera ${frame.view === 'main' ? 'main' : 'under-canopy'} view captured at ${formatCaptureTime(frame.capturedAt)}`}
              className="w-full rounded-2xl border border-white/[0.07] object-cover"
            />
            <p className="text-xs text-slate-500">
              {frame.filename}
              {lastChecked ? ` · Last checked ${lastChecked}` : ''}
            </p>
          </div>
        ) : (
          <p className="text-sm text-slate-400 text-center py-6">Checking for the latest tent frame…</p>
        )}

        {bothViews && (
          <div className="flex gap-2">
            <Button
              variant={selectedView === 'main' ? 'default' : 'outline'}
              size="sm"
              onClick={() => setSelectedView('main')}
              className="flex-1"
            >
              Main view
            </Button>
            <Button
              variant={selectedView === 'bottom' ? 'default' : 'outline'}
              size="sm"
              onClick={() => setSelectedView('bottom')}
              className="flex-1"
            >
              Under-canopy
            </Button>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => void handleAnalyze()}
            disabled={!frame || fetchingImage || isAnalyzing}
            className="flex-1 bg-blue-600 hover:bg-blue-500"
          >
            {fetchingImage || isAnalyzing ? (
              <>
                <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                Analyzing…
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4 mr-2" />
                Analyze this frame
              </>
            )}
          </Button>
          <Button onClick={() => void loadFrame()} disabled={checking} variant="outline" className="flex-1">
            <RefreshCw className={`h-4 w-4 mr-2 ${checking ? 'animate-spin' : ''}`} />
            Refresh frame
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
