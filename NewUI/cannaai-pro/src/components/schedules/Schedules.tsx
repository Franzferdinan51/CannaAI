import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CalendarClock, Droplets, FlaskConical, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { apiUrl } from '@/lib/api';

interface Named { id: string; name: string }
interface Schedule {
  id: string;
  name?: string | null;
  description?: string | null;
  interval?: string | null;
  enabled?: boolean | null;
  nextRun?: string | null;
  config?: Record<string, unknown> | null;
}

const pickList = (d: any, key: string): any[] =>
  (Array.isArray(d?.[key]) && d[key]) || (Array.isArray(d?.data?.[key]) && d.data[key]) ||
  (Array.isArray(d?.data) && d.data) || (Array.isArray(d) && d) || [];

function SchedulePanel({ endpoint, kind }: { endpoint: string; kind: 'watering' | 'feeding' }) {
  const [rows, setRows] = useState<Schedule[]>([]);
  const [plants, setPlants] = useState<Named[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', interval: 'daily', plantId: '', amount: '', notes: '' });

  const load = useCallback(async () => {
    try {
      const [s, p] = await Promise.all([
        fetch(apiUrl(endpoint)).then((r) => r.json()),
        fetch(apiUrl('/plants')).then((r) => r.json()).catch(() => ({})),
      ]);
      setRows(pickList(s, 'schedules'));
      setPlants(pickList(p, 'plants'));
      setError(null);
    } catch {
      setError('Could not load schedules.');
    }
  }, [endpoint]);

  useEffect(() => { void load(); }, [load]);

  const submit = async () => {
    setError(null);
    const config: Record<string, unknown> = {};
    if (form.plantId) config.plantId = form.plantId;
    if (form.amount) config.amount = form.amount;
    if (form.notes) config.notes = form.notes;
    const res = await fetch(apiUrl(endpoint), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: form.name, interval: form.interval, enabled: true, config }),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.success !== true) { setError(payload.error || 'Could not create the schedule.'); return; }
    setForm({ name: '', interval: 'daily', plantId: '', amount: '', notes: '' });
    void load();
  };

  const toggle = async (row: Schedule) => {
    await fetch(apiUrl(endpoint), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: row.id, enabled: !row.enabled }),
    }).catch(() => undefined);
    void load();
  };

  const remove = async (id: string) => {
    await fetch(apiUrl(`${endpoint}?id=${encodeURIComponent(id)}`), { method: 'DELETE' }).catch(() => undefined);
    void load();
  };

  const selectCls = 'w-full px-3 py-2 bg-slate-800 border border-slate-600 rounded-md text-white';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <Card className="bg-slate-800/50 border-slate-700">
        <CardHeader><CardTitle className="flex items-center gap-2"><Plus className="h-5 w-5 text-emerald-400" /> New {kind} schedule</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {error && <p className="text-sm text-red-300">{error}</p>}
          <div><Label>Name</Label><Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder={kind === 'watering' ? 'e.g. Morning top-up' : 'e.g. Weekly feed'} className="bg-slate-800 border-slate-600" /></div>
          <div><Label>Interval</Label>
            <select value={form.interval} onChange={(e) => setForm((f) => ({ ...f, interval: e.target.value }))} className={selectCls}>
              <option value="hourly">Hourly</option><option value="daily">Daily</option>
              <option value="weekly">Weekly</option><option value="monthly">Monthly</option>
            </select></div>
          <div><Label>Plant (optional)</Label>
            <select value={form.plantId} onChange={(e) => setForm((f) => ({ ...f, plantId: e.target.value }))} className={selectCls}>
              <option value="">— whole room —</option>
              {plants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></div>
          <div><Label>{kind === 'watering' ? 'Amount' : 'Mix / amount'}</Label><Input value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} placeholder={kind === 'watering' ? 'e.g. reservoir refill' : 'e.g. Flora trio, EC 1.6'} className="bg-slate-800 border-slate-600" /></div>
          <div><Label>Notes</Label><Input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} className="bg-slate-800 border-slate-600" /></div>
          <Button className="w-full bg-emerald-600 hover:bg-emerald-500" disabled={!form.name} onClick={() => void submit()}>Create schedule</Button>
        </CardContent>
      </Card>

      <Card className="lg:col-span-2 bg-slate-800/50 border-slate-700">
        <CardHeader><CardTitle className="flex items-center justify-between">
          <span>{kind === 'watering' ? 'Watering' : 'Feeding'} schedules ({rows.length})</span>
          <Button variant="outline" className="border-slate-600" onClick={() => void load()}><RefreshCw className="h-4 w-4" /></Button>
        </CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {rows.length === 0 && <p className="text-slate-400">No schedules yet.</p>}
          {rows.map((s) => (
            <div key={s.id} className="flex items-center justify-between p-3 bg-slate-700/30 rounded-lg">
              <div>
                <p className="font-medium text-slate-100">{s.name || 'Untitled schedule'}</p>
                <p className="text-sm text-slate-400">
                  {s.interval || 'daily'}
                  {s.nextRun ? ` · next ${new Date(s.nextRun).toLocaleString()}` : ''}
                  {s.config?.amount ? ` · ${String(s.config.amount)}` : ''}
                </p>
                {s.description && <p className="text-xs text-slate-500">{s.description}</p>}
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => void toggle(s)}>
                  <Badge className={s.enabled ? 'bg-emerald-600' : 'bg-slate-600'}>{s.enabled ? 'On' : 'Off'}</Badge>
                </button>
                <Button variant="outline" className="border-slate-600" onClick={() => void remove(s.id)}>
                  <Trash2 className="h-4 w-4 text-red-400" />
                </Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export default function Schedules() {
  const [tab, setTab] = useState('watering');
  return (
    <div className="p-6 space-y-6 text-white">
      <div>
        <h1 className="text-3xl font-bold flex items-center gap-3"><CalendarClock className="h-8 w-8 text-emerald-400" /> Care schedules</h1>
        <p className="text-slate-400 mt-1">Watering and feeding schedules. The automation engine runs what comes due.</p>
      </div>
      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList>
          <TabsTrigger value="watering"><Droplets className="h-4 w-4 mr-2" /> Watering</TabsTrigger>
          <TabsTrigger value="feeding"><FlaskConical className="h-4 w-4 mr-2" /> Feeding</TabsTrigger>
        </TabsList>
        <TabsContent value="watering"><SchedulePanel endpoint="/water/schedule" kind="watering" /></TabsContent>
        <TabsContent value="feeding"><SchedulePanel endpoint="/nutrients/schedule" kind="feeding" /></TabsContent>
      </Tabs>
    </div>
  );
}
