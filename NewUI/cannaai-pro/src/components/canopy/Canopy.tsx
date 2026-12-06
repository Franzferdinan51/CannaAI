import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Layers, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { apiUrl } from '@/lib/api';

interface Named { id: string; name: string }
interface Measurement {
  id: string;
  measuredAt?: string | null;
  coveragePercent?: number | null;
  heightCm?: number | null;
  plant?: Named | null;
  room?: Named | null;
  plantId?: string | null;
  roomId?: string | null;
}

const pickList = (d: any, key: string): any[] =>
  (Array.isArray(d?.[key]) && d[key]) || (Array.isArray(d?.data?.[key]) && d.data[key]) ||
  (Array.isArray(d?.data) && d.data) || (Array.isArray(d) && d) || [];

export default function Canopy() {
  const [rows, setRows] = useState<Measurement[]>([]);
  const [plants, setPlants] = useState<Named[]>([]);
  const [rooms, setRooms] = useState<Named[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({ target: '', coveragePercent: '', heightCm: '', measuredAt: '' });

  const load = useCallback(async () => {
    try {
      const [c, p, r] = await Promise.all([
        fetch(apiUrl('/canopy')).then((x) => x.json()),
        fetch(apiUrl('/plants')).then((x) => x.json()).catch(() => ({})),
        fetch(apiUrl('/rooms')).then((x) => x.json()).catch(() => ({})),
      ]);
      setRows(pickList(c, 'canopyMeasurements'));
      setPlants(pickList(p, 'plants'));
      setRooms(pickList(r, 'rooms'));
      setError(null);
    } catch {
      setError('Could not load canopy data.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const submit = async () => {
    setError(null); setNotice(null);
    const body: Record<string, unknown> = {};
    if (form.target.startsWith('plant:')) body.plantId = form.target.slice(6);
    if (form.target.startsWith('room:')) body.roomId = form.target.slice(5);
    if (form.coveragePercent) body.coveragePercent = Number(form.coveragePercent);
    if (form.heightCm) body.heightCm = Number(form.heightCm);
    if (form.measuredAt) body.measuredAt = new Date(form.measuredAt).toISOString();
    const res = await fetch(apiUrl('/canopy'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.success !== true) { setError(payload.error || 'Could not save the measurement.'); return; }
    setNotice('Measurement recorded.');
    setForm({ target: '', coveragePercent: '', heightCm: '', measuredAt: '' });
    void load();
  };

  const remove = async (id: string) => {
    const res = await fetch(apiUrl(`/canopy?id=${encodeURIComponent(id)}`), { method: 'DELETE' });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.success !== true) { setError(payload.error || 'Delete failed.'); return; }
    void load();
  };

  const selectCls = 'w-full px-3 py-2 bg-slate-800 border border-slate-600 rounded-md text-white';

  return (
    <div className="p-6 space-y-6 text-white">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-3"><Layers className="h-8 w-8 text-emerald-400" /> Canopy</h1>
          <p className="text-slate-400 mt-1">Canopy coverage and height measurements per plant or room.</p>
        </div>
        <Button variant="outline" className="border-slate-600" onClick={() => void load()}>
          <RefreshCw className="h-4 w-4 mr-2" /> Refresh
        </Button>
      </div>

      {error && <Card className="bg-red-950/40 border-red-800"><CardContent className="p-4 text-red-200">{error}</CardContent></Card>}
      {notice && <Card className="bg-emerald-950/40 border-emerald-800"><CardContent className="p-4 text-emerald-200">{notice}</CardContent></Card>}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="bg-slate-800/50 border-slate-700">
          <CardHeader><CardTitle className="flex items-center gap-2"><Plus className="h-5 w-5 text-emerald-400" /> New measurement</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label>Plant or room</Label>
              <select value={form.target} onChange={(e) => setForm((f) => ({ ...f, target: e.target.value }))} className={selectCls}>
                <option value="">— select —</option>
                <optgroup label="Plants">{plants.map((p) => <option key={p.id} value={`plant:${p.id}`}>{p.name}</option>)}</optgroup>
                <optgroup label="Rooms">{rooms.map((r) => <option key={r.id} value={`room:${r.id}`}>{r.name}</option>)}</optgroup>
              </select></div>
            <div><Label>Coverage %</Label><Input type="number" min="0" max="100" value={form.coveragePercent} onChange={(e) => setForm((f) => ({ ...f, coveragePercent: e.target.value }))} className="bg-slate-800 border-slate-600" /></div>
            <div><Label>Height (cm)</Label><Input type="number" min="0" value={form.heightCm} onChange={(e) => setForm((f) => ({ ...f, heightCm: e.target.value }))} className="bg-slate-800 border-slate-600" /></div>
            <div><Label>Measured at</Label><Input type="datetime-local" value={form.measuredAt} onChange={(e) => setForm((f) => ({ ...f, measuredAt: e.target.value }))} className="bg-slate-800 border-slate-600" /></div>
            <Button className="w-full bg-emerald-600 hover:bg-emerald-500" disabled={!form.target} onClick={() => void submit()}>Record measurement</Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2 bg-slate-800/50 border-slate-700">
          <CardHeader><CardTitle>Measurements ({rows.length})</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {rows.length === 0 && <p className="text-slate-400">No canopy measurements recorded yet.</p>}
            {rows.map((m) => (
              <div key={m.id} className="flex items-center justify-between p-3 bg-slate-700/30 rounded-lg">
                <div>
                  <p className="font-medium text-slate-100">{m.plant?.name || m.room?.name || m.plantId || m.roomId || '—'}</p>
                  <p className="text-sm text-slate-400">
                    {m.coveragePercent != null ? `${m.coveragePercent}% coverage` : ''}
                    {m.heightCm != null ? ` · ${m.heightCm} cm tall` : ''}
                    {m.measuredAt ? ` · ${new Date(m.measuredAt).toLocaleString()}` : ''}
                  </p>
                </div>
                <Button variant="outline" className="border-slate-600" onClick={() => void remove(m.id)}>
                  <Trash2 className="h-4 w-4 text-red-400" />
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
