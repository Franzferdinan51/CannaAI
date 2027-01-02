import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Scissors, Plus, Trash2, Sprout, CheckCircle2, Loader2, RefreshCw, TrendingUp } from 'lucide-react';
import { apiClient } from '@/lib/api';
import { confirmDialog } from '@/lib/dialogs';

interface MotherPlant {
  id: string;
  name: string;
  strainId?: string | null;
  stage?: string | null;
}

interface CloneBatch {
  id: string;
  motherPlantId: string;
  takenAt: string;
  cuttings: number;
  rootedCount: number | null;
  method?: string | null;
  notes?: string | null;
  motherPlant?: MotherPlant | null;
}

const METHODS = ['stem cutting', 'air layering', 'tissue culture', 'other'];

function todayIso(): string {
  const d = new Date();
  const offset = d.getTimezoneOffset();
  return new Date(d.getTime() - offset * 60 * 1000).toISOString().slice(0, 10);
}

function rate(rooted: number | null, cuttings: number): number | null {
  if (rooted === null || rooted === undefined || cuttings <= 0) return null;
  return Math.round((rooted / cuttings) * 100);
}

export default function CloningTracker() {
  const [batches, setBatches] = useState<CloneBatch[]>([]);
  const [plants, setPlants] = useState<MotherPlant[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);

  const [motherPlantId, setMotherPlantId] = useState('');
  const [cuttings, setCuttings] = useState('');
  const [takenAt, setTakenAt] = useState(todayIso());
  const [method, setMethod] = useState(METHODS[0]);
  const [notes, setNotes] = useState('');
  const [rootedDrafts, setRootedDrafts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cloneRes, plantRes] = await Promise.all([
        apiClient.get<{ data?: { cloneBatches?: CloneBatch[] }; cloneBatches?: CloneBatch[] }>('/cloning'),
        apiClient.get<{ data?: { plants?: MotherPlant[] } }>('/plants', { limit: 100 }),
      ]);
      const list = cloneRes?.data?.cloneBatches ?? cloneRes?.cloneBatches ?? [];
      setBatches(Array.isArray(list) ? list : []);
      const plantList = plantRes?.data?.plants ?? [];
      setPlants(Array.isArray(plantList) ? plantList : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load cloning data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!motherPlantId && plants.length > 0) {
      setMotherPlantId(plants[0].id);
    }
  }, [plants, motherPlantId]);

  const summary = useMemo(() => {
    const totalCuttings = batches.reduce((sum, b) => sum + b.cuttings, 0);
    const totalRooted = batches.reduce((sum, b) => sum + (b.rootedCount ?? 0), 0);
    const recorded = batches.filter((b) => b.rootedCount !== null && b.rootedCount !== undefined);
    return {
      batches: batches.length,
      totalCuttings,
      totalRooted,
      successRate: totalCuttings > 0 && recorded.length > 0 ? Math.round((totalRooted / totalCuttings) * 100) : null,
    };
  }, [batches]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const count = Number(cuttings);
    if (!motherPlantId) {
      setError('Select a mother plant first');
      return;
    }
    if (!Number.isInteger(count) || count < 1) {
      setError('Cuttings must be a whole number of at least 1');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const occurred = takenAt ? new Date(`${takenAt}T12:00:00`).toISOString() : new Date().toISOString();
      await apiClient.post('/cloning', {
        motherPlantId,
        cuttings: count,
        takenAt: occurred,
        method,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      setCuttings('');
      setNotes('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create clone batch');
    } finally {
      setSaving(false);
    }
  };

  const saveRooted = async (batch: CloneBatch) => {
    const draft = rootedDrafts[batch.id];
    if (draft === undefined || draft === '') return;
    const rooted = Number(draft);
    if (!Number.isInteger(rooted) || rooted < 0 || rooted > batch.cuttings) {
      setError(`Rooted count must be a whole number between 0 and ${batch.cuttings}`);
      return;
    }
    setError(null);
    setSavedId(null);
    try {
      const res = await apiClient.put<{ data?: CloneBatch; cloneBatch?: CloneBatch }>('/cloning', {
        id: batch.id,
        rootedCount: rooted,
      });
      const updated = res?.data ?? res?.cloneBatch;
      if (updated) {
        setBatches((prev) => prev.map((b) => (b.id === batch.id ? { ...b, ...updated } : b)));
      }
      setRootedDrafts((prev) => {
        const next = { ...prev };
        delete next[batch.id];
        return next;
      });
      setSavedId(batch.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update rooted count');
    }
  };

  const handleDelete = async (id: string) => {
    if (!(await confirmDialog('Delete this clone batch?', 'Delete'))) return;
    setError(null);
    try {
      await apiClient.delete(`/cloning?id=${encodeURIComponent(id)}`);
      setBatches((prev) => prev.filter((b) => b.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to delete clone batch');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Cloning</h1>
          <p className="text-sm text-gray-400">
            Log cutting batches from mother plants and track how many clones root.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          <span className="ml-2">Refresh</span>
        </Button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { title: 'Clone Batches', value: String(summary.batches), icon: <Scissors className="h-5 w-5 text-sky-400" /> },
          { title: 'Total Cuttings', value: String(summary.totalCuttings), icon: <Sprout className="h-5 w-5 text-emerald-400" /> },
          { title: 'Rooted', value: String(summary.totalRooted), icon: <CheckCircle2 className="h-5 w-5 text-lime-400" /> },
          {
            title: 'Rooting Rate',
            value: summary.successRate === null ? '—' : `${summary.successRate}%`,
            icon: <TrendingUp className="h-5 w-5 text-amber-400" />,
          },
        ].map((card) => (
          <Card key={card.title} className="border-gray-800 bg-[#1A1D23]">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-gray-400">{card.title}</CardTitle>
              {card.icon}
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-white">{card.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="border-gray-800 bg-[#1A1D23] lg:col-span-1">
          <CardHeader>
            <CardTitle className="text-white">New clone batch</CardTitle>
            <CardDescription>Record a round of cuttings and update rooted counts as they strike.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="clone-mother">Mother plant</label>
                <select
                  id="clone-mother"
                  value={motherPlantId}
                  onChange={(e) => setMotherPlantId(e.target.value)}
                  className="w-full rounded-md border border-gray-700 bg-[#12151B] px-3 py-2 text-sm text-white"
                  disabled={plants.length === 0}
                >
                  {plants.length === 0 ? (
                    <option value="">No plants yet — add a plant first</option>
                  ) : (
                    plants.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}{p.stage ? ` (${p.stage})` : ''}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="clone-cuttings">Cuttings taken</label>
                <Input
                  id="clone-cuttings"
                  type="number"
                  min={1}
                  step={1}
                  placeholder="e.g. 12"
                  value={cuttings}
                  onChange={(e) => setCuttings(e.target.value)}
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="clone-date">Date taken</label>
                <Input id="clone-date" type="date" value={takenAt} onChange={(e) => setTakenAt(e.target.value)} />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="clone-method">Method</label>
                <select
                  id="clone-method"
                  value={method}
                  onChange={(e) => setMethod(e.target.value)}
                  className="w-full rounded-md border border-gray-700 bg-[#12151B] px-3 py-2 text-sm text-white"
                >
                  {METHODS.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="clone-notes">Notes (optional)</label>
                <Input
                  id="clone-notes"
                  placeholder="e.g. Clonex gel, dome at 80% RH"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              <Button
                type="submit"
                className="w-full bg-emerald-600 hover:bg-emerald-700"
                disabled={saving || plants.length === 0}
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                <span className="ml-2">Add batch</span>
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="border-gray-800 bg-[#1A1D23] lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-white">Clone batches</CardTitle>
            <CardDescription>Newest first. Enter rooted counts inline to calculate success rates.</CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-gray-400">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading batches…
              </div>
            ) : batches.length === 0 ? (
              <p className="text-sm text-gray-500">No clone batches yet. Take cuttings from a mother plant and log the batch on the left.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-800 text-left text-xs uppercase tracking-wide text-gray-500">
                      <th className="py-2 pr-3">Taken</th>
                      <th className="py-2 pr-3">Mother</th>
                      <th className="py-2 pr-3">Cuttings</th>
                      <th className="py-2 pr-3">Rooted</th>
                      <th className="py-2 pr-3">Rate</th>
                      <th className="py-2 pr-3">Method</th>
                      <th className="py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {batches.map((batch) => {
                      const draft = rootedDrafts[batch.id];
                      const draftValue = draft !== undefined && draft !== '' ? Number(draft) : batch.rootedCount;
                      const pct = rate(draftValue ?? null, batch.cuttings);
                      const dirty = draft !== undefined && draft !== '' && Number(draft) !== batch.rootedCount;
                      return (
                        <tr key={batch.id} className="border-b border-gray-800/60 align-top last:border-0">
                          <td className="py-2 pr-3 whitespace-nowrap text-gray-300">
                            {new Date(batch.takenAt).toLocaleDateString()}
                          </td>
                          <td className="py-2 pr-3 text-gray-200">
                            {batch.motherPlant?.name ?? batch.motherPlantId}
                            {batch.notes && <div className="max-w-[220px] truncate text-xs text-gray-500">{batch.notes}</div>}
                          </td>
                          <td className="py-2 pr-3 text-gray-300">{batch.cuttings}</td>
                          <td className="py-2 pr-3">
                            <div className="flex items-center gap-1">
                              <Input
                                aria-label={`Rooted count for batch ${batch.id}`}
                                type="number"
                                min={0}
                                max={batch.cuttings}
                                step={1}
                                className="h-8 w-20"
                                value={draft ?? (batch.rootedCount === null || batch.rootedCount === undefined ? '' : String(batch.rootedCount))}
                                placeholder="—"
                                onChange={(e) => setRootedDrafts((prev) => ({ ...prev, [batch.id]: e.target.value }))}
                              />
                              {dirty && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => void saveRooted(batch)}
                                  aria-label={`Save rooted count for batch ${batch.id}`}
                                >
                                  Save
                                </Button>
                              )}
                              {savedId === batch.id && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
                            </div>
                          </td>
                          <td className="py-2 pr-3">
                            {pct === null ? (
                              <span className="text-gray-500">—</span>
                            ) : (
                              <div className="flex items-center gap-2">
                                <div className="h-1.5 w-16 overflow-hidden rounded bg-gray-800">
                                  <div
                                    className={`h-full rounded ${pct >= 75 ? 'bg-emerald-500' : pct >= 40 ? 'bg-amber-500' : 'bg-rose-500'}`}
                                    style={{ width: `${Math.min(100, pct)}%` }}
                                  />
                                </div>
                                <span className="text-gray-200">{pct}%</span>
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-3">
                            <Badge variant="outline" className="capitalize text-gray-300">{batch.method || '—'}</Badge>
                          </td>
                          <td className="py-2 text-right">
                            <button
                              type="button"
                              aria-label={`Delete batch ${batch.id}`}
                              onClick={() => void handleDelete(batch.id)}
                              className="rounded p-1 text-gray-500 hover:bg-gray-800 hover:text-rose-300"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
