import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Dna, Plus, GitBranch, RefreshCw } from 'lucide-react';
import { apiUrl } from '@/lib/api';

interface Named { id: string; name: string }
interface Cross {
  id: string;
  name: string;
  generation?: string | null;
  crossDate?: string | null;
  seedsHarvested?: number | null;
  notes?: string | null;
  motherStrain?: Named | null;
  fatherStrain?: Named | null;
  resultingStrain?: Named | null;
  motherPlant?: Named | null;
  fatherPlant?: Named | null;
  fatherDescription?: string | null;
}

const pickList = (d: any, key: string): any[] =>
  (Array.isArray(d?.[key]) && d[key]) || (Array.isArray(d?.data?.[key]) && d.data[key]) ||
  (Array.isArray(d?.data) && d.data) || (Array.isArray(d) && d) || [];

function LineageNode({ node, depth = 0 }: { node: unknown; depth?: number }) {
  if (node === null || node === undefined) return null;
  if (typeof node !== 'object') return <span className="text-slate-300">{String(node)}</span>;
  const obj = node as Record<string, unknown>;
  const label = (obj.name as string) || (obj.strainName as string) || null;
  const branches: Array<[string, unknown]> = [];
  for (const key of ['mother', 'father', 'motherStrain', 'fatherStrain', 'parents', 'children', 'ancestors', 'descendants']) {
    if (obj[key] !== undefined && obj[key] !== null) branches.push([key, obj[key]]);
  }
  if (!label && branches.length === 0) {
    return <pre className="text-xs text-slate-400 whitespace-pre-wrap">{JSON.stringify(node, null, 2)}</pre>;
  }
  return (
    <div style={{ marginLeft: depth ? 16 : 0 }} className="mt-1">
      {label && <span className="text-slate-200 font-medium">{label}{obj.generation ? ` (${String(obj.generation)})` : ''}</span>}
      {branches.map(([key, val]) => (
        <div key={key}>
          <span className="text-xs uppercase tracking-wide text-slate-500">{key}</span>
          {Array.isArray(val)
            ? val.map((v, i) => <LineageNode key={i} node={v} depth={depth + 1} />)
            : <LineageNode node={val} depth={depth + 1} />}
        </div>
      ))}
    </div>
  );
}

export default function Breeding() {
  const [crosses, setCrosses] = useState<Cross[]>([]);
  const [strains, setStrains] = useState<Named[]>([]);
  const [plants, setPlants] = useState<Named[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '', generation: '', motherStrainId: '', fatherStrainId: '', fatherDescription: '',
    createResultingStrain: true, crossDate: '', seedsHarvested: '', notes: '',
  });
  const [lineageStrainId, setLineageStrainId] = useState('');
  const [lineage, setLineage] = useState<unknown>(null);
  const [lineageError, setLineageError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [c, s, p] = await Promise.all([
        fetch(apiUrl('/breeding/crosses')).then((r) => r.json()),
        fetch(apiUrl('/strains')).then((r) => r.json()).catch(() => ({})),
        fetch(apiUrl('/plants')).then((r) => r.json()).catch(() => ({})),
      ]);
      setCrosses(pickList(c, 'crosses'));
      setStrains(pickList(s, 'strains'));
      setPlants(pickList(p, 'plants'));
      setError(null);
    } catch {
      setError('Could not load breeding data.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const set = (k: string, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async () => {
    setNotice(null); setError(null);
    const body: Record<string, unknown> = { name: form.name, createResultingStrain: form.createResultingStrain };
    if (form.generation) body.generation = form.generation;
    if (form.motherStrainId) body.motherStrainId = form.motherStrainId;
    if (form.fatherStrainId) body.fatherStrainId = form.fatherStrainId;
    if (form.fatherDescription) body.fatherDescription = form.fatherDescription;
    if (form.crossDate) body.crossDate = new Date(form.crossDate).toISOString();
    if (form.seedsHarvested) body.seedsHarvested = Number(form.seedsHarvested);
    if (form.notes) body.notes = form.notes;
    const res = await fetch(apiUrl('/breeding/crosses'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.success !== true) {
      setError(payload.error || 'Could not record the cross.');
      return;
    }
    setNotice(`Recorded cross "${form.name}".`);
    setForm({ name: '', generation: '', motherStrainId: '', fatherStrainId: '', fatherDescription: '', createResultingStrain: true, crossDate: '', seedsHarvested: '', notes: '' });
    void load();
  };

  const loadLineage = async () => {
    if (!lineageStrainId) return;
    setLineageError(null); setLineage(null);
    const res = await fetch(apiUrl(`/breeding/lineage?strainId=${encodeURIComponent(lineageStrainId)}`));
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.success !== true) { setLineageError(payload.error || 'Lineage lookup failed.'); return; }
    setLineage(payload.data ?? payload.tree ?? payload.lineage ?? payload);
  };

  const parentLabel = (c: Cross) =>
    [c.motherStrain?.name || c.motherPlant?.name, c.fatherStrain?.name || c.fatherPlant?.name || c.fatherDescription]
      .filter(Boolean).join(' × ') || 'parents unrecorded';

  const selectCls = 'w-full px-3 py-2 bg-slate-800 border border-slate-600 rounded-md text-white';

  return (
    <div className="p-6 space-y-6 text-white">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-3"><Dna className="h-8 w-8 text-emerald-400" /> Breeding Lab</h1>
          <p className="text-slate-400 mt-1">Record crosses and trace strain lineage.</p>
        </div>
        <Button variant="outline" className="border-slate-600" onClick={() => void load()}>
          <RefreshCw className="h-4 w-4 mr-2" /> Refresh
        </Button>
      </div>

      {error && <Card className="bg-red-950/40 border-red-800"><CardContent className="p-4 text-red-200">{error}</CardContent></Card>}
      {notice && <Card className="bg-emerald-950/40 border-emerald-800"><CardContent className="p-4 text-emerald-200">{notice}</CardContent></Card>}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="bg-slate-800/50 border-slate-700">
          <CardHeader><CardTitle className="flex items-center gap-2"><Plus className="h-5 w-5 text-emerald-400" /> Record a cross</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label>Cross name</Label><Input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. PK2 x Kazakhstan" className="bg-slate-800 border-slate-600" /></div>
            <div><Label>Generation</Label><Input value={form.generation} onChange={(e) => set('generation', e.target.value)} placeholder="F1, F2, BX1..." className="bg-slate-800 border-slate-600" /></div>
            <div><Label>Mother strain</Label>
              <select value={form.motherStrainId} onChange={(e) => set('motherStrainId', e.target.value)} className={selectCls}>
                <option value="">— select —</option>
                {strains.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
            <div><Label>Father strain</Label>
              <select value={form.fatherStrainId} onChange={(e) => set('fatherStrainId', e.target.value)} className={selectCls}>
                <option value="">— select —</option>
                {strains.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
            <div><Label>or father description</Label><Input value={form.fatherDescription} onChange={(e) => set('fatherDescription', e.target.value)} placeholder="e.g. unknown male, open pollination" className="bg-slate-800 border-slate-600" /></div>
            <div><Label>Cross date</Label><Input type="date" value={form.crossDate} onChange={(e) => set('crossDate', e.target.value)} className="bg-slate-800 border-slate-600" /></div>
            <div><Label>Seeds harvested</Label><Input type="number" min="0" value={form.seedsHarvested} onChange={(e) => set('seedsHarvested', e.target.value)} className="bg-slate-800 border-slate-600" /></div>
            <div><Label>Notes</Label><Input value={form.notes} onChange={(e) => set('notes', e.target.value)} className="bg-slate-800 border-slate-600" /></div>
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={form.createResultingStrain} onChange={(e) => set('createResultingStrain', e.target.checked)} />
              Create a strain record from the cross name
            </label>
            <Button className="w-full bg-emerald-600 hover:bg-emerald-500" disabled={!form.name} onClick={() => void submit()}>Record cross</Button>
            <p className="text-xs text-slate-500">A cross needs at least one parent: a mother or father strain, or a father description. {plants.length} plants and {strains.length} strains on record.</p>
          </CardContent>
        </Card>

        <div className="lg:col-span-2 space-y-6">
          <Card className="bg-slate-800/50 border-slate-700">
            <CardHeader><CardTitle>Crosses ({crosses.length})</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {crosses.length === 0 && <p className="text-slate-400">No crosses recorded yet.</p>}
              {crosses.map((c) => (
                <div key={c.id} className="p-3 bg-slate-700/30 rounded-lg">
                  <div className="flex items-center justify-between">
                    <p className="font-medium text-slate-100">{c.name}</p>
                    {c.generation && <Badge className="bg-emerald-600">{c.generation}</Badge>}
                  </div>
                  <p className="text-sm text-slate-400">{parentLabel(c)}{c.resultingStrain ? ` → ${c.resultingStrain.name}` : ''}</p>
                  <p className="text-xs text-slate-500">
                    {c.crossDate ? new Date(c.crossDate).toLocaleDateString() : ''}
                    {c.seedsHarvested != null ? ` · ${c.seedsHarvested} seeds` : ''}
                  </p>
                  {c.notes && <p className="text-sm text-slate-300 mt-1">{c.notes}</p>}
                </div>
              ))}
            </CardContent>
          </Card>

          <Card className="bg-slate-800/50 border-slate-700">
            <CardHeader><CardTitle className="flex items-center gap-2"><GitBranch className="h-5 w-5 text-blue-400" /> Strain lineage</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-2">
                <select value={lineageStrainId} onChange={(e) => setLineageStrainId(e.target.value)} className={selectCls}>
                  <option value="">— select a strain —</option>
                  {strains.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <Button className="bg-blue-600 hover:bg-blue-500" disabled={!lineageStrainId} onClick={() => void loadLineage()}>Trace</Button>
              </div>
              {lineageError && <p className="text-sm text-red-300">{lineageError}</p>}
              {lineage !== null && <LineageNode node={lineage} />}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
