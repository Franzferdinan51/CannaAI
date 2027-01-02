import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { DollarSign, Plus, Trash2, TrendingUp, TrendingDown, Wallet, Loader2, RefreshCw } from 'lucide-react';
import { apiClient } from '@/lib/api';
import { confirmDialog } from '@/lib/dialogs';

interface CostRecord {
  id: string;
  occurredAt: string;
  category: string;
  amount: number;
  note?: string | null;
}

type EntryKind = 'expense' | 'refund' | 'revenue';

const REVENUE_CATEGORY = 'revenue';
const EXPENSE_CATEGORIES = ['nutrients', 'energy', 'water', 'labor', 'equipment', 'supplies', 'media', 'other'];

function isRevenue(category: string): boolean {
  return ['revenue', 'sale', 'sales', 'income'].includes(category.trim().toLowerCase());
}

function formatMoney(value: number): string {
  const abs = Math.abs(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${value < 0 ? '-' : ''}$${abs}`;
}

function todayIso(): string {
  const d = new Date();
  const offset = d.getTimezoneOffset();
  return new Date(d.getTime() - offset * 60 * 1000).toISOString().slice(0, 10);
}

export default function CostsTracker() {
  const [records, setRecords] = useState<CostRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [kind, setKind] = useState<EntryKind>('expense');
  const [category, setCategory] = useState('nutrients');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{ success?: boolean; data?: { costRecords?: CostRecord[] }; costRecords?: CostRecord[] }>('/costs');
      const list = res?.data?.costRecords ?? res?.costRecords ?? [];
      setRecords(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load cost records');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const summary = useMemo(() => {
    let revenue = 0;
    let costs = 0;
    for (const r of records) {
      if (isRevenue(r.category)) revenue += r.amount;
      else costs += r.amount;
    }
    return { revenue, costs, net: revenue - costs, count: records.length };
  }, [records]);

  const byCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of records) {
      map.set(r.category, (map.get(r.category) ?? 0) + r.amount);
    }
    return Array.from(map.entries())
      .map(([name, total]) => ({ name, total }))
      .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
  }, [records]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numeric = Number(amount);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setError('Enter a positive amount');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const resolvedCategory = kind === 'revenue' ? REVENUE_CATEGORY : category;
      const signedAmount = kind === 'refund' ? -Math.abs(numeric) : Math.abs(numeric);
      const occurredAt = date ? new Date(`${date}T12:00:00`).toISOString() : new Date().toISOString();
      await apiClient.post('/costs', {
        category: resolvedCategory,
        amount: signedAmount,
        occurredAt,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setAmount('');
      setNote('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save record');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!(await confirmDialog('Delete this cost record?', 'Delete'))) return;
    setError(null);
    try {
      await apiClient.delete(`/costs?id=${encodeURIComponent(id)}`);
      setRecords((prev) => prev.filter((r) => r.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to delete record');
    }
  };

  const summaryCards = [
    { title: 'Total Expenses', value: formatMoney(summary.costs), icon: <TrendingDown className="h-5 w-5 text-rose-400" /> },
    { title: 'Total Revenue', value: formatMoney(summary.revenue), icon: <TrendingUp className="h-5 w-5 text-emerald-400" /> },
    {
      title: 'Net Profit',
      value: formatMoney(summary.net),
      icon: <DollarSign className={`h-5 w-5 ${summary.net >= 0 ? 'text-emerald-400' : 'text-rose-400'}`} />,
    },
    { title: 'Entries', value: String(summary.count), icon: <Wallet className="h-5 w-5 text-sky-400" /> },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Grow Finances</h1>
          <p className="text-sm text-gray-400">
            Log expenses and revenue. These records power the Financial and Yield reports.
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
        {summaryCards.map((card) => (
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
            <CardTitle className="text-white">Add entry</CardTitle>
            <CardDescription>
              Revenue uses the category <code>revenue</code>; a refund credit reduces the chosen cost category.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="cost-kind">Type</label>
                <select
                  id="cost-kind"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as EntryKind)}
                  className="w-full rounded-md border border-gray-700 bg-[#12151B] px-3 py-2 text-sm text-white"
                >
                  <option value="expense">Expense</option>
                  <option value="refund">Refund / credit</option>
                  <option value="revenue">Revenue</option>
                </select>
              </div>

              {kind !== 'revenue' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="cost-category">Category</label>
                  <select
                    id="cost-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full rounded-md border border-gray-700 bg-[#12151B] px-3 py-2 text-sm text-white"
                  >
                    {EXPENSE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="cost-amount">Amount ($)</label>
                <Input
                  id="cost-amount"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="cost-date">Date</label>
                <Input
                  id="cost-date"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-400" htmlFor="cost-note">Note (optional)</label>
                <Input
                  id="cost-note"
                  placeholder="e.g. 20 lb bag of bloom nutrients"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>

              <Button type="submit" className="w-full bg-emerald-600 hover:bg-emerald-700" disabled={saving}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                <span className="ml-2">Add entry</span>
              </Button>
            </form>
          </CardContent>
        </Card>

        <div className="space-y-6 lg:col-span-2">
          <Card className="border-gray-800 bg-[#1A1D23]">
            <CardHeader>
              <CardTitle className="text-white">By category</CardTitle>
            </CardHeader>
            <CardContent>
              {byCategory.length === 0 ? (
                <p className="text-sm text-gray-500">No entries yet.</p>
              ) : (
                <div className="space-y-2">
                  {byCategory.map((row) => {
                    const share = summary.costs !== 0 && !isRevenue(row.name)
                      ? Math.abs(row.total / summary.costs) * 100
                      : 0;
                    return (
                      <div key={row.name} className="flex items-center gap-3">
                        <Badge variant="outline" className="w-28 justify-center capitalize text-gray-300">{row.name}</Badge>
                        <div className="h-2 flex-1 overflow-hidden rounded bg-gray-800">
                          <div className="h-full rounded bg-emerald-500/70" style={{ width: `${Math.min(100, share)}%` }} />
                        </div>
                        <span className="w-24 text-right text-sm font-medium text-white">{formatMoney(row.total)}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="border-gray-800 bg-[#1A1D23]">
            <CardHeader>
              <CardTitle className="text-white">Recent entries</CardTitle>
              <CardDescription>Newest first. {records.length} total.</CardDescription>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="flex items-center gap-2 text-sm text-gray-400">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading records…
                </div>
              ) : records.length === 0 ? (
                <p className="text-sm text-gray-500">No cost or revenue records yet. Add your first entry on the left.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-gray-800 text-left text-xs uppercase tracking-wide text-gray-500">
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Category</th>
                        <th className="py-2 pr-3">Note</th>
                        <th className="py-2 pr-3 text-right">Amount</th>
                        <th className="py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {records.map((r) => {
                        const revenue = isRevenue(r.category);
                        return (
                          <tr key={r.id} className="border-b border-gray-800/60 last:border-0">
                            <td className="py-2 pr-3 whitespace-nowrap text-gray-300">
                              {new Date(r.occurredAt).toLocaleDateString()}
                            </td>
                            <td className="py-2 pr-3">
                              <Badge variant="outline" className={revenue ? 'border-emerald-500/40 text-emerald-300' : 'text-gray-300'}>
                                {r.category}
                              </Badge>
                            </td>
                            <td className="max-w-[240px] truncate py-2 pr-3 text-gray-400">{r.note || '—'}</td>
                            <td className={`py-2 pr-3 text-right font-medium ${revenue || r.amount < 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                              {formatMoney(r.amount)}
                            </td>
                            <td className="py-2 text-right">
                              <button
                                type="button"
                                aria-label={`Delete ${r.category} entry`}
                                onClick={() => void handleDelete(r.id)}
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
    </div>
  );
}
