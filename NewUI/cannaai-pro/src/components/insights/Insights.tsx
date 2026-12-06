import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Sparkles, RefreshCw, AlertTriangle, CheckCircle, Info } from 'lucide-react';
import { apiUrl } from '@/lib/api';

interface Insight {
  title?: string;
  message?: string;
  description?: string;
  severity?: string;
  category?: string;
  [key: string]: unknown;
}

export default function Insights() {
  const [insights, setInsights] = useState<Insight[]>([]);
  const [summary, setSummary] = useState<string>('');
  const [copilot, setCopilot] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/ai-insights'));
      const payload = await res.json().catch(() => ({}));
      const list = payload.insights || payload.data?.insights || [];
      setInsights(Array.isArray(list) ? list : []);
      setSummary(payload.summary || payload.data?.summary || '');
      setCopilot(payload.co_pilot_response || payload.data?.co_pilot_response || '');
      setError(null);
    } catch {
      setError('Could not load insights.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const sevBadge = (sev?: string) => {
    const s = (sev || 'info').toLowerCase();
    if (s.includes('crit') || s.includes('high')) return 'bg-red-600';
    if (s.includes('warn') || s.includes('med')) return 'bg-yellow-600';
    return 'bg-blue-600';
  };
  const sevIcon = (sev?: string) => {
    const s = (sev || '').toLowerCase();
    if (s.includes('crit') || s.includes('high') || s.includes('warn')) return <AlertTriangle className="h-5 w-5 text-yellow-400" />;
    return <Info className="h-5 w-5 text-blue-400" />;
  };

  return (
    <div className="p-6 space-y-6 text-white">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-3"><Sparkles className="h-8 w-8 text-emerald-400" /> AI Insights</h1>
          <p className="text-slate-400 mt-1">Generated from the last 24 hours of sensor readings.</p>
        </div>
        <Button variant="outline" className="border-slate-600" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} /> Regenerate
        </Button>
      </div>

      {error && <Card className="bg-red-950/40 border-red-800"><CardContent className="p-4 text-red-200">{error}</CardContent></Card>}

      {copilot && (
        <Card className="bg-emerald-950/30 border-emerald-800">
          <CardHeader><CardTitle className="flex items-center gap-2"><CheckCircle className="h-5 w-5 text-emerald-400" /> Co-pilot summary</CardTitle></CardHeader>
          <CardContent><p className="text-slate-200 whitespace-pre-wrap">{copilot}</p></CardContent>
        </Card>
      )}

      {summary && <p className="text-sm text-slate-400">{summary}</p>}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {insights.length === 0 && !loading && (
          <Card className="bg-slate-800/50 border-slate-700"><CardContent className="p-4 text-slate-300">No insights right now — the room is behaving.</CardContent></Card>
        )}
        {insights.map((ins, i) => (
          <Card key={i} className="bg-slate-800/50 border-slate-700">
            <CardContent className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  {sevIcon(ins.severity)}
                  <div>
                    <p className="font-medium text-slate-100">{ins.title || ins.category || 'Insight'}</p>
                    <p className="text-sm text-slate-300 mt-1">{ins.message || ins.description || ''}</p>
                  </div>
                </div>
                {ins.severity && <Badge className={sevBadge(ins.severity)}>{ins.severity}</Badge>}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
