// CannaAI System — sidebar tab for the CannaAI grow room.
// Snapshot of the CannaAI backend (plants, alerts, tent climate, engine
// health, finances, environment ports) proxied by the Python half at
// /api/plugins/cannaai-system/. Plain disk-plugin ESM; React and the UI kit
// are supplied by Desktop.
import { host, Button, StatusDot, ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA } from '@hermes/plugin-sdk';
import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';

const ID = 'cannaai-system';
const PATH = '/cannaai';

// External links must go through the Desktop SDK's ctx.os.openExternal —
// a plain <a target="_blank"> is denied by the Electron popup guard, and the
// WebUI chip was dead/misfiring instead of opening the browser.
let OPEN_EXTERNAL = null;

// The web URL comes from the CannaAI server, so treat it as untrusted input:
// only real http(s) URLs may be rendered as links or handed to the OS opener
// (a javascript:, data: or file: URL would otherwise be honoured).
function safeHttpUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const text = url.trim();
  if (!text) return null;
  try {
    const probe = new URL(text, typeof window !== 'undefined' && window.location ? window.location.origin : undefined);
    return probe.protocol === 'http:' || probe.protocol === 'https:' ? text : null;
  } catch { return null; }
}
function openExternally(url) {
  const href = safeHttpUrl(url);
  if (!href) return;
  if (OPEN_EXTERNAL) { void OPEN_EXTERNAL(href); return; }
  try { window.open(href, '_blank', 'noopener,noreferrer'); } catch { /* ignore */ }
}
function WebAnchor({ href, className, children }) {
  const safe = safeHttpUrl(href);
  if (!safe) return jsx('span', { className, children });
  return jsx('a', {
    href: safe,
    className,
    onClick: (event) => { event.preventDefault(); openExternally(safe); },
    children,
  });
}
const PREFS_KEY = 'cannaai-plugin-prefs-v1';
const SCAN_SENT_KEY = 'cannaai-scan-agent-sent-job';
const SCAN_JOB_KEY = 'cannaai-scan-active-job';

const DEFAULT_PREFS = {
  autoRefresh: 15,        // seconds; 0 = manual only
  tempUnit: 'F',          // 'F' | 'C'
  showAcknowledged: true,
  showSensors: true,
  showPlants: true,
  showEngine: true,
  compact: false,
  alertsLimit: 8,
  showAlerts: true,
  showTasks: true,
  showJournal: true,
  showControllers: true,
  notifyCritical: true,
  mutedAlertTypes: [],
  scanPlantName: '',
  scanCamera: 'main',
};

function loadPrefs() {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS, mutedAlertTypes: [] };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PREFS, mutedAlertTypes: [] };
    const muted = Array.isArray(parsed.mutedAlertTypes) ? parsed.mutedAlertTypes.filter((t) => typeof t === 'string') : [];
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      autoRefresh: [0, 15, 30, 60].includes(Number(parsed.autoRefresh)) ? Number(parsed.autoRefresh) : DEFAULT_PREFS.autoRefresh,
      tempUnit: parsed.tempUnit === 'C' ? 'C' : 'F',
      alertsLimit: [4, 8, 12, 50].includes(Number(parsed.alertsLimit)) ? Number(parsed.alertsLimit) : DEFAULT_PREFS.alertsLimit,
      mutedAlertTypes: muted,
    };
  } catch {
    return { ...DEFAULT_PREFS, mutedAlertTypes: [] };
  }
}

function usePrefs() {
  const [prefs, setPrefs] = useState(loadPrefs);
  const save = useCallback((next) => {
    try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }, []);
  const update = useCallback((patch) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      save(next);
      return next;
    });
    emitChanged();
  }, [save]);
  const reset = useCallback(() => {
    const next = { ...DEFAULT_PREFS, mutedAlertTypes: [] };
    save(next);
    setPrefs(next);
    emitChanged();
  }, [save]);
  return { prefs, update, reset };
}

// ------------------------------------------------------------ change bus
// Lets mutations (in-pane or from Hermes tools) refresh every mounted piece
// (page, status chip, sidebar badge) without waiting for the poll timer.
const changeListeners = new Set();
function emitChanged() {
  for (const fn of changeListeners) {
    try { fn(); } catch { /* ignore listener errors */ }
  }
}
function subscribeChanged(fn) {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

// A quieter bus for the status chip: a manual page refresh should update the
// chip without making the page reload itself through subscribeChanged.
const chipListeners = new Set();
function emitChipRefresh() {
  for (const fn of chipListeners) {
    try { fn(); } catch { /* ignore listener errors */ }
  }
}
function subscribeChipRefresh(fn) {
  chipListeners.add(fn);
  return () => chipListeners.delete(fn);
}

const uiListeners = new Set();
let pendingUi = null;
function requestUi(kind) {
  // Only queue the request when nobody is listening: a live listener handles it
  // now, and a leftover pendingUi would replay on the next effect run/remount.
  if (uiListeners.size === 0) pendingUi = kind;
  for (const fn of uiListeners) {
    try { fn(kind); } catch { /* ignore */ }
  }
}
function onUiRequest(fn) {
  uiListeners.add(fn);
  return () => uiListeners.delete(fn);
}
function consumeUi() {
  const kind = pendingUi;
  pendingUi = null;
  return kind;
}

// ------------------------------------------------------------ formatting

function fmtNumber(value, digits = 1) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits).replace(/\.0$/, '') : '—';
}

function fmtTemp(value, unit = 'F') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const converted = unit === 'C' ? (value - 32) * 5 / 9 : value;
  return fmtNumber(converted) + '°' + unit;
}

function fmtPct(value) {
  return typeof value === 'number' && Number.isFinite(value) ? fmtNumber(value) + '%' : '—';
}

function fmtUptime(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return days + 'd ' + hours + 'h';
  if (hours > 0) return hours + 'h ' + mins + 'm';
  return mins + 'm';
}

function fmtWhen(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return diffSec + 's ago';
  if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm ago';
  if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h ago';
  return d.toLocaleDateString();
}

function fmtDate(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function fmtMoney(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return '$' + value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtGrams(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value >= 1000) return fmtNumber(value / 1000, 2) + ' kg';
  return fmtNumber(value, 1) + ' g';
}

function daysSince(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

function severityTone(severity) {
  const s = String(severity || '').toLowerCase();
  if (s === 'critical' || s === 'error' || s === 'high') return 'bad';
  if (s === 'warning' || s === 'warn' || s === 'medium') return 'warn';
  return 'neutral';
}

function isCriticalSeverity(severity) {
  const s = String(severity || '').toLowerCase();
  return s === 'critical' || s === 'error' || s === 'high';
}

function healthTone(status, score) {
  const s = String(status || '').toLowerCase();
  if (s === 'critical' || s === 'unhealthy' || s === 'poor') return 'bad';
  if (s === 'warning' || s === 'stressed' || s === 'moderate') return 'warn';
  if (typeof score === 'number' && score < 60) return 'warn';
  return 'ok';
}

function typeLabel(type) {
  const value = String(type || '').trim();
  if (!value) return 'Alert';
  return value.replace(/[_-]+/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
}

// Every route answers {success:false, error, code, hint, retryable} flat, but a
// route that raises HTTPException (the write guard, a 403) arrives as
// {detail: {...}} instead. Read both so the message is never "unknown error".
function errText(res, fallback) {
  if (!res) return fallback;
  const body = (res.detail && typeof res.detail === 'object') ? res.detail : res;
  return body.error || body.message || (typeof res.detail === 'string' ? res.detail : '') || fallback;
}

function isMuted(alert, mutedTypes) {
  return Array.isArray(mutedTypes) && mutedTypes.includes(alert.type);
}

const GLYPHS = {
  link: ['M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11.4 4.5', 'M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07l1.42-1.42'],
  leaf: ['M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z', 'M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12'],
  thermometer: ['M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z'],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'],
  cpu: ['M4 4h16v16H4z', 'M9 9h6v6H9z', 'M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2'],
  sprout: ['M7 20h10', 'M12 20v-8', 'M12 12C12 8 9 5 5 5c0 4 3 7 7 7Z', 'M12 12c0-3 2-6 6-6 0 3-2 6-6 6Z'],
  droplet: ['M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5S5 13 5 15a7 7 0 0 0 7 7Z'],
  refresh: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
  trash: ['M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6M14 11v6'],
  sliders: ['M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3', 'M2 14h4M10 8h4M18 16h4'],
  chevron: ['M9 18l6-6-6-6'],
  alert: ['M12 9v4', 'M12 17h.01', 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z'],
  check: ['M20 6 9 17l-5-5'],
  plus: ['M12 5v14', 'M5 12h14'],
  x: ['M18 6 6 18', 'M6 6l12 12'],
  camera: ['M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z', 'M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
  fan: ['M12 12a2 2 0 1 0 4 0 4 4 0 0 0-8 0c0 4 3 6 3 8', 'M12 12a2 2 0 1 0-4 0 4 4 0 0 0 8 0c0-4-3-6-3-8'],
  wallet: ['M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1', 'M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4'],
  external: ['M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6', 'M15 3h6v6', 'M10 14 21 3'],
  book: ['M4 19.5A2.5 2.5 0 0 1 6.5 17H20', 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z'],
  task: ['M9 11l3 3L22 4', 'M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'],
};

function Glyph({ name, className }) {
  const paths = GLYPHS[name] || GLYPHS.leaf;
  return jsx('svg', {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    className,
    'aria-hidden': true,
    children: paths.map((d, i) => jsx('path', { d, key: i })),
  });
}

const accentTint = { background: 'color-mix(in srgb, var(--ui-accent) 12%, transparent)' };
const accentBorder = { borderColor: 'color-mix(in srgb, var(--ui-accent) 32%, var(--ui-stroke-tertiary))' };
const chipClass = 'inline-flex items-center gap-1 rounded-md border border-(--ui-stroke-tertiary) px-1.5 py-0.5 text-[10px] font-medium text-(--ui-text-secondary) transition-colors hover:text-(--ui-text-primary) disabled:opacity-50';

function Sparkline({ values, color, height = 22 }) {
  const vals = values.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
  const nums = vals.filter((v) => v != null);
  if (nums.length < 2) return null;
  const width = 120;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const pts = [];
  vals.forEach((v, i) => {
    if (v == null) return;
    const x = (i / Math.max(1, vals.length - 1)) * width;
    const y = height - 2 - ((v - min) / span) * (height - 4);
    pts.push([x, y]);
  });
  if (pts.length < 2) return null;
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  return jsx('svg', {
    viewBox: '0 0 ' + width + ' ' + height,
    className: 'h-6 w-full',
    preserveAspectRatio: 'none',
    'aria-hidden': true,
    children: jsx('path', {
      d,
      fill: 'none',
      stroke: color || 'var(--ui-accent)',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      vectorEffect: 'non-scaling-stroke',
    }),
  });
}

function Tile({ label, value, detail, tone, icon, spark }) {
  return jsxs('div', {
    className: 'relative overflow-hidden rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-1.5',
    children: [
      jsxs('div', { className: 'flex items-center justify-between gap-2', children: [
        jsx('p', { className: 'text-[10.5px] font-semibold uppercase tracking-wider text-(--ui-text-tertiary)', children: label }),
        jsx('span', { className: 'grid h-7 w-7 place-items-center rounded-lg text-(--ui-accent)', style: accentTint, children: jsx(Glyph, { name: icon, className: 'h-3.5 w-3.5' }) }),
      ] }),
      jsx('p', { className: 'text-[22px] font-semibold leading-tight tabular-nums', children: value }),
      spark || null,
      detail ? jsx('p', { className: 'text-[11.5px] leading-snug text-(--ui-text-secondary) break-words', children: detail }) : null,
      tone ? jsx('div', { className: 'pt-0.5', children: jsx(StatusDot, { tone }) }) : null,
    ],
  });
}

function Pill({ children, tone, title }) {
  let style;
  if (tone === 'bad') style = { color: '#f87171', borderColor: 'color-mix(in srgb, #f87171 40%, var(--ui-stroke-tertiary))' };
  else if (tone === 'warn') style = { color: '#fbbf24', borderColor: 'color-mix(in srgb, #fbbf24 40%, var(--ui-stroke-tertiary))' };
  else if (tone === 'ok') style = { color: 'var(--ui-accent)', borderColor: 'color-mix(in srgb, var(--ui-accent) 40%, var(--ui-stroke-tertiary))' };
  return jsx('span', {
    className: 'inline-flex shrink-0 items-center gap-1 rounded-full border border-(--ui-stroke-tertiary) px-2 py-0.5 text-[10px] uppercase tracking-wide text-(--ui-text-tertiary)',
    style,
    title,
    children,
  });
}

function SectionTitle({ title, icon, count, children }) {
  return jsxs('div', { className: 'flex flex-wrap items-center justify-between gap-2', children: [
    jsxs('h2', { className: 'flex items-center gap-2 text-sm font-semibold', children: [
      jsx('span', { className: 'grid h-6 w-6 place-items-center rounded-md text-(--ui-accent)', style: accentTint, children: jsx(Glyph, { name: icon, className: 'h-3.5 w-3.5' }) }),
      title,
      typeof count === 'number' ? jsx('span', { className: 'rounded-full border border-(--ui-stroke-tertiary) px-1.5 py-px text-[10px] font-medium text-(--ui-text-tertiary)', children: count }) : null,
    ] }),
    children || null,
  ] });
}

// ------------------------------------------------------------ status bar chip

function StatusChip({ ctx, mounted }) {
  const [data, setData] = useState(null);

  const load = useCallback(async () => {
    try {
      const d = await ctx.rest('/overview', { timeoutMs: 15000 });
      if (mounted() && d && typeof d === 'object') setData(d);
    } catch { /* chip is best-effort */ }
  }, [ctx, mounted]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { void load(); }, 30000);
    const off = subscribeChanged(() => { void load(); });
    const offChip = subscribeChipRefresh(() => { void load(); });
    return () => { clearInterval(timer); off(); offChip(); };
  }, [load]);

  // Read once per snapshot instead of on every host re-render. The hook MUST sit
  // above the `if (!data) return null` below: a hook after an early return runs on
  // the second render but not the first, which is React error #310 ("rendered more
  // hooks than during the previous render") and crashed the status bar chip.
  const prefs = useMemo(() => loadPrefs(), [data]);
  if (!data) return null;
  const today = data.today || {};
  const sensors = Array.isArray(data.sensors) ? data.sensors : [];
  const primary = sensors.find((s) => typeof s.temperature === 'number' || typeof s.humidity === 'number') || sensors[0] || {};
  const climate = today.climate || {};
  const temp = typeof climate.temperature === 'number' ? climate.temperature : primary.temperature;
  const humidity = typeof climate.humidity === 'number' ? climate.humidity : primary.humidity;
  const muted = prefs.mutedAlertTypes || [];
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  const open = alerts.filter((a) => !a.acknowledged);
  const critical = open.filter((a) => isCriticalSeverity(a.severity) && !isMuted(a, muted));
  const unreachable = data.reachable === false;

  return jsxs('button', {
    type: 'button',
    onClick: () => host.navigate(PATH),
    title: unreachable ? 'CannaAI cached snapshot (unreachable) — click to open' : 'Open CannaAI',
    className: 'inline-flex items-center gap-1.5 rounded-full border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1 text-[11px] font-medium text-(--ui-text-secondary) transition-colors hover:text-(--ui-text-primary)',
    children: [
      jsx('span', { className: 'text-[12px] leading-none', 'aria-hidden': true, children: unreachable ? '⚠️' : '🌿' }),
      jsx('span', { className: 'tabular-nums', children: fmtTemp(temp, prefs.tempUnit) + ' · ' + fmtPct(humidity) }),
      jsx('span', {
        className: 'inline-flex items-center gap-1 rounded-full px-1.5 text-[10px]',
        style: critical.length ? { background: 'color-mix(in srgb, #f87171 18%, transparent)', color: '#fca5a5' } : open.length ? accentTint : { color: 'var(--ui-text-tertiary)' },
        children: open.length + ' alert' + (open.length === 1 ? '' : 's'),
      }),
    ],
  });
}

// ------------------------------------------------------------ pieces

function SensorCard({ sensor, unit }) {
  const metrics = [
    { label: 'Temp', value: fmtTemp(sensor.temperature, unit), icon: 'thermometer' },
    { label: 'Humidity', value: fmtPct(sensor.humidity), icon: 'droplet' },
    { label: 'VPD', value: sensor.vpd != null ? fmtNumber(sensor.vpd, 2) : '—', icon: 'sprout' },
  ];
  return jsxs('div', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-2.5', children: [
    jsxs('div', { className: 'flex items-center justify-between gap-2', children: [
      jsx('span', { className: 'font-medium truncate', children: sensor.name }),
      jsx(Pill, { children: fmtWhen(sensor.lastUpdated) || 'no reading' }),
    ] }),
    jsx('div', { className: 'grid grid-cols-3 gap-2', children: metrics.map((m) => jsxs('div', {
      key: m.label,
      className: 'rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-2',
      children: [
        jsxs('p', { className: 'flex items-center gap-1 text-[10px] uppercase tracking-wider text-(--ui-text-tertiary)', children: [
          jsx(Glyph, { name: m.icon, className: 'h-3 w-3' }), m.label,
        ] }),
        jsx('p', { className: 'mt-0.5 text-sm font-semibold tabular-nums', children: m.value }),
      ],
    })) }),
  ] });
}

function AlertRow({ alert, onAck, onMute, muted, busy }) {
  const open = !alert.acknowledged;
  const tone = alert.acknowledged ? 'neutral' : severityTone(alert.severity);
  return jsxs('li', {
    className: 'relative rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3 pl-4 space-y-1.5 overflow-hidden',
    children: [
      open ? jsx('span', { className: 'absolute inset-y-0 left-0 w-[3px]', style: { background: tone === 'bad' ? '#f87171' : tone === 'warn' ? '#fbbf24' : 'var(--ui-accent)' } }) : null,
      jsxs('div', { className: 'flex flex-wrap items-center gap-1.5', children: [
        jsx(StatusDot, { tone }),
        jsx(Pill, { tone, children: alert.severity || 'info' }),
        alert.type ? jsx(Pill, { title: 'Alert type ' + alert.type, children: typeLabel(alert.type) }) : null,
        muted ? jsx(Pill, { title: 'Notifications for this alert type are muted', children: 'muted' }) : null,
        open ? null : jsx(Pill, { children: 'acknowledged' }),
        jsx('span', { className: 'text-[10px] text-(--ui-text-tertiary) ml-auto', children: fmtWhen(alert.createdAt) }),
      ] }),
      jsx('p', { className: 'text-[12.5px] leading-snug break-words ' + (alert.acknowledged ? 'text-(--ui-text-tertiary)' : 'text-(--ui-text-primary)'), children: alert.message }),
      jsxs('div', { className: 'flex flex-wrap items-center gap-1.5 pt-0.5', children: [
        open ? jsxs('button', {
          type: 'button',
          disabled: !!busy,
          onClick: () => onAck(alert),
          className: chipClass,
          children: [jsx(Glyph, { name: 'check', className: 'h-3 w-3' }), busy === 'ack:' + alert.id ? 'Acknowledging…' : 'Acknowledge'],
        }) : null,
        alert.type ? jsxs('button', {
          type: 'button',
          onClick: () => onMute(alert.type),
          title: muted ? 'Unmute notifications for this alert type' : 'Mute notifications for this alert type',
          className: chipClass,
          style: muted ? accentBorder : undefined,
          children: [(muted ? 'Unmute ' : 'Mute ') + typeLabel(alert.type)],
        }) : null,
      ] }),
    ],
  });
}

function TasksSection({ tasks, onComplete, onAdd, busy }) {
  const [title, setTitle] = useState('');
  const [adding, setAdding] = useState(false);
  const list = Array.isArray(tasks) ? tasks : [];
  const open = list.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');

  const submit = async (event) => {
    event.preventDefault();
    const value = title.trim();
    if (!value || adding) return;
    setAdding(true);
    const ok = await onAdd(value);
    if (ok) setTitle('');
    setAdding(false);
  };

  return jsxs('section', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-2.5', children: [
    jsx(SectionTitle, { title: 'Tasks', icon: 'task', count: open.length }),
    jsx('form', { onSubmit: submit, className: 'flex items-center gap-2', children: [
      jsx('input', {
        type: 'text',
        value: title,
        onChange: (e) => setTitle(e.target.value),
        placeholder: 'Add a task — e.g. Water the 3x3 tent',
        'aria-label': 'New task title',
        className: 'flex-1 min-w-0 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1.5 text-[12px] text-(--ui-text-primary) outline-none',
      }),
      jsxs('button', {
        type: 'submit',
        disabled: adding || !title.trim(),
        className: 'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium text-(--ui-accent) disabled:opacity-50',
        style: { ...accentTint, ...accentBorder },
        children: [jsx(Glyph, { name: 'plus', className: 'h-3.5 w-3.5' }), adding ? 'Adding…' : 'Add'],
      }),
    ] }),
    open.length
      ? jsx('ul', { className: 'space-y-1.5', children: open.slice(0, 12).map((t) => jsxs('li', {
          className: 'flex items-start gap-2 rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-2',
          children: [
            jsxs('div', { className: 'min-w-0 flex-1', children: [
              jsx('p', { className: 'text-[12.5px] leading-snug break-words', children: t.title }),
              jsx('p', { className: 'text-[10.5px] text-(--ui-text-tertiary)', children: [t.priority ? t.priority + ' priority' : null, t.scheduledAt ? 'due ' + fmtWhen(t.scheduledAt) : null, t.type].filter(Boolean).join(' · ') || 'open' }),
            ] }),
            jsxs('button', {
              type: 'button',
              disabled: !!busy,
              onClick: () => onComplete(t),
              title: 'Mark task completed',
              className: chipClass + ' shrink-0',
              children: [jsx(Glyph, { name: 'check', className: 'h-3 w-3' }), busy === 'task:' + t.id ? '…' : 'Done'],
            }),
          ],
        }, t.id || t.title)) })
      : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No open tasks — add one above.' }),
  ] });
}

function PlantCard({ plant, analysis, onJournal, onOpenPhoto, onScan, webUrl, busy }) {
  const [open, setOpen] = useState(false);
  const score = typeof plant.healthScore === 'number' ? Math.max(0, Math.min(100, plant.healthScore)) : null;
  // Change since the previous snapshot that had a score (never invented server-side).
  const delta = typeof plant.healthDelta === 'number' && plant.healthDelta !== 0 ? plant.healthDelta : null;
  const age = typeof plant.age === 'number' ? plant.age : daysSince(plant.plantedDate);
  const img = Array.isArray(plant.images) && plant.images.length ? plant.images[0] : null;
  return jsxs('li', {
    className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3 space-y-2',
    children: [
      jsxs('div', { className: 'flex items-center justify-between gap-2', children: [
        jsxs('button', {
          type: 'button',
          'aria-expanded': open,
          onClick: () => setOpen((v) => !v),
          className: 'flex items-center gap-2 min-w-0 flex-1 text-left',
          children: [
            jsx('span', { className: 'grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-lg border border-(--ui-stroke-tertiary)', style: accentTint, children: img ? jsx('img', { src: img.url, alt: '', className: 'h-full w-full object-cover' }) : jsx(Glyph, { name: 'sprout', className: 'h-4 w-4 text-(--ui-accent)' }) }),
            jsxs('span', { className: 'min-w-0', children: [
              jsx('span', { className: 'block font-medium truncate', children: plant.name }),
              jsx('span', { className: 'block text-[11px] text-(--ui-text-tertiary)', children: [plant.strain, plant.stage, plant.active === false ? 'inactive' : null].filter(Boolean).join(' · ') || '—' }),
            ] }),
          ],
        }),
        jsxs('div', { className: 'flex items-center gap-2 shrink-0', children: [
          score != null ? jsx('span', { className: 'text-xs font-medium tabular-nums text-(--ui-text-secondary)', children: score + '/100' }) : null,
          delta != null ? jsx('span', {
            className: 'text-[10.5px] font-medium tabular-nums',
            style: { color: delta > 0 ? '#34d399' : '#f87171' },
            title: (delta > 0 ? 'up ' : 'down ') + Math.abs(delta) + ' since ' + (plant.healthDeltaFrom ? fmtWhen(plant.healthDeltaFrom) : 'the last check'),
            children: (delta > 0 ? '+' : '') + delta,
          }) : null,
          jsx(StatusDot, { tone: healthTone(plant.healthStatus, plant.healthScore) }),
          jsx('button', { type: 'button', onClick: () => setOpen((v) => !v), 'aria-label': 'Toggle plant details', className: 'grid h-6 w-6 place-items-center rounded-md text-(--ui-text-tertiary) hover:text-(--ui-text-primary)', children: jsx(Glyph, { name: 'chevron', className: 'h-3.5 w-3.5 transition-transform ' + (open ? 'rotate-90' : '') }) }),
        ] }),
      ] }),
      score != null ? jsx('div', { className: 'h-1 w-full overflow-hidden rounded-full bg-(--ui-stroke-tertiary)', children: jsx('div', { className: 'h-full rounded-full', style: { width: score + '%', background: 'var(--ui-accent)' } }) }) : null,
      open ? jsxs('div', { className: 'space-y-2 border-t border-(--ui-stroke-tertiary) pt-2', children: [
        jsxs('div', { className: 'grid grid-cols-2 gap-1.5 text-[11px]', children: [
          jsx('span', { className: 'text-(--ui-text-tertiary)', children: 'Stage' }),
          jsx('span', { className: 'text-right', children: plant.stage || '—' }),
          jsx('span', { className: 'text-(--ui-text-tertiary)', children: 'Age' }),
          jsx('span', { className: 'text-right tabular-nums', children: age != null ? age + ' days' : '—' }),
          jsx('span', { className: 'text-(--ui-text-tertiary)', children: 'Room' }),
          jsx('span', { className: 'text-right', children: plant.room || '—' }),
          jsx('span', { className: 'text-(--ui-text-tertiary)', children: 'Planted' }),
          jsx('span', { className: 'text-right', children: plant.plantedDate ? new Date(plant.plantedDate).toLocaleDateString() : '—' }),
        ] }),
        img ? jsxs('button', {
          type: 'button',
          onClick: () => onOpenPhoto({ image: img, plantName: plant.name, analysis }),
          className: 'block w-full overflow-hidden rounded-lg border border-(--ui-stroke-tertiary)',
          children: jsx('img', { src: img.url, alt: 'Photo of ' + plant.name, className: 'h-24 w-full object-cover' }),
        }) : null,
        analysis ? jsxs('div', { className: 'rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-2 space-y-0.5', children: [
          jsx('p', { className: 'text-[10px] uppercase tracking-wider text-(--ui-text-tertiary)', children: 'Latest analysis · ' + fmtWhen(analysis.createdAt) }),
          jsx('p', { className: 'text-[12px] leading-snug break-words', children: analysis.diagnosis || analysis.summary || 'Analysis recorded' }),
          typeof analysis.healthScore === 'number' ? jsx('p', { className: 'text-[10.5px] text-(--ui-text-tertiary)', children: 'Health score ' + analysis.healthScore + '/100' }) : null,
        ] }) : jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: 'No vision analysis recorded for this plant yet.' }),
        plant.notes ? jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary) break-words', children: plant.notes }) : null,
        jsxs('div', { className: 'flex flex-wrap items-center gap-1.5', children: [
          onScan ? jsxs('button', {
            type: 'button',
            disabled: !!busy,
            onClick: () => onScan(plant),
            className: chipClass,
            children: [jsx(Glyph, { name: 'camera', className: 'h-3 w-3' }), busy === 'scan:' + plant.id ? 'Starting…' : 'Scan this plant'],
          }) : null,
          jsxs('button', {
            type: 'button',
            disabled: !!busy,
            onClick: () => onJournal(plant, 'watering'),
            className: chipClass,
            children: [jsx(Glyph, { name: 'droplet', className: 'h-3 w-3' }), busy === 'log:' + plant.id ? 'Logging…' : 'Log watering'],
          }),
          jsxs('button', {
            type: 'button',
            disabled: !!busy,
            onClick: () => onJournal(plant, 'feeding'),
            className: chipClass,
            children: [jsx(Glyph, { name: 'leaf', className: 'h-3 w-3' }), 'Log feeding'],
          }),
          webUrl ? jsx(WebAnchor, {
            href: webUrl + '/plants',
            className: chipClass,
            children: ['Open plant', jsx(Glyph, { name: 'external', className: 'h-3 w-3' })],
          }) : null,
        ] }),
      ] }) : null,
    ],
  });
}

function JournalSection({ plants, entries, onSubmit, focusTick, busy }) {
  const [description, setDescription] = useState('');
  const [type, setType] = useState('observation');
  const [plantId, setPlantId] = useState('');
  const [saving, setSaving] = useState(false);
  const inputRef = useRef(null);
  const list = Array.isArray(entries) ? entries : [];

  useEffect(() => {
    if (focusTick > 0 && inputRef.current) {
      try { inputRef.current.focus(); } catch { /* ignore */ }
    }
  }, [focusTick]);

  const submit = async (event) => {
    event.preventDefault();
    const text = description.trim();
    if (!text || saving) return;
    setSaving(true);
    const ok = await onSubmit({ description: text, type, plantId: plantId || undefined });
    if (ok) setDescription('');
    setSaving(false);
  };

  return jsxs('section', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-2.5', children: [
    jsx(SectionTitle, { title: 'Grow journal', icon: 'book', count: list.length }),
    jsx('form', { onSubmit: submit, className: 'space-y-2', children: [
      jsxs('div', { className: 'grid grid-cols-2 gap-2', children: [
        jsx('select', {
          value: type,
          onChange: (e) => setType(e.target.value),
          'aria-label': 'Journal entry type',
          className: 'rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2 py-1.5 text-[12px] text-(--ui-text-primary) outline-none',
          children: ['observation', 'watering', 'feeding', 'defoliation', 'transplant', 'training', 'harvest'].map((t) => jsx('option', { value: t, children: typeLabel(t) }, t)),
        }),
        jsx('select', {
          value: plantId,
          onChange: (e) => setPlantId(e.target.value),
          'aria-label': 'Journal plant',
          className: 'rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2 py-1.5 text-[12px] text-(--ui-text-primary) outline-none',
          children: [
            jsx('option', { value: '', children: 'Whole crop' }),
            ...(Array.isArray(plants) ? plants.filter((p) => p.active !== false) : []).map((p) => jsx('option', { value: p.id, children: p.name }, p.id || p.name)),
          ],
        }),
      ] }),
      jsxs('div', { className: 'flex items-start gap-2', children: [
        jsx('textarea', {
          ref: inputRef,
          rows: 2,
          value: description,
          onChange: (e) => setDescription(e.target.value),
          placeholder: 'Watering, feeding, what you noticed…',
          'aria-label': 'Journal note',
          className: 'flex-1 min-w-0 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1.5 text-[12px] text-(--ui-text-primary) outline-none resize-y',
        }),
        jsxs('button', {
          type: 'submit',
          disabled: saving || !description.trim(),
          className: 'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium text-(--ui-accent) disabled:opacity-50',
          style: { ...accentTint, ...accentBorder },
          children: [jsx(Glyph, { name: 'plus', className: 'h-3.5 w-3.5' }), saving ? 'Saving…' : 'Log'],
        }),
      ] }),
    ] }),
    list.length ? jsx('ul', { className: 'space-y-1.5', children: list.slice(0, 5).map((a) => jsxs('li', {
      className: 'rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-2 space-y-0.5',
      children: [
        jsxs('div', { className: 'flex items-center gap-1.5 text-[10px] text-(--ui-text-tertiary)', children: [
          jsx(Pill, { children: typeLabel(a.type) }),
          a.plantName ? jsx('span', { className: 'truncate', children: a.plantName }) : null,
          jsx('span', { className: 'ml-auto shrink-0', children: fmtWhen(a.createdAt) }),
        ] }),
        jsx('p', { className: 'text-[12px] leading-snug break-words', children: a.description }),
      ],
    }, a.id || a.createdAt)) }) : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No journal entries recorded yet.' }),
  ] });
}

// AC Infinity controllers under program/AI control can report mode "OFF"
// (loadState 0) while the port is actually driving; currentOn is derived
// from speed, so suppress an OFF label that contradicts it.
function isConflictingOffMode(d) {
  return !!(d && d.currentOn && typeof d.mode === 'string' && d.mode.trim().toUpperCase() === 'OFF');
}

function ControllersSection({ controllers, climate, webUrl }) {
  const list = Array.isArray(controllers) ? controllers : [];
  const ports = climate && Array.isArray(climate.ports) ? climate.ports : [];
  const hasAny = list.some((c) => Array.isArray(c.devices) && c.devices.length) || ports.length;
  if (!hasAny) return null;
  return jsxs('section', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-2.5', children: [
    jsx(SectionTitle, { title: 'Environment controls', icon: 'fan', count: list.length || ports.length, children:
      webUrl ? jsx(WebAnchor, { href: webUrl + '/', className: chipClass, children: ['Adjust in WebUI', jsx(Glyph, { name: 'external', className: 'h-3 w-3' })] }) : null,
    }),
    jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: 'Read-only view of AC Infinity ports. Change levels in the CannaAI WebUI.' }),
    list.length ? list.map((c) => jsxs('div', { key: c.sensorId || c.name, className: 'space-y-1.5', children: [
      jsxs('div', { className: 'flex items-center justify-between gap-2', children: [
        jsx('p', { className: 'text-[12px] font-medium truncate', children: c.name }),
        jsx(Pill, { children: fmtWhen(c.lastUpdated) || 'live' }),
      ] }),
      jsx('ul', { className: 'grid grid-cols-1 sm:grid-cols-2 gap-1.5', children: (c.devices || []).map((d) => jsxs('li', {
        className: 'flex items-center gap-2 rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-1.5',
        children: [
          jsx(StatusDot, { tone: d.currentOn ? 'ok' : 'neutral' }),
          jsxs('div', { className: 'min-w-0 flex-1', children: [
            jsx('p', { className: 'text-[11.5px] truncate', children: d.name + (d.port != null ? ' · port ' + d.port : '') }),
            jsx('p', { className: 'text-[10px] text-(--ui-text-tertiary)', children: [d.currentOn ? 'on' : 'off', isConflictingOffMode(d) ? null : (d.mode ? d.mode : null), d.currentSpeed != null ? 'speed ' + d.currentSpeed : null, typeof d.dutyPct === 'number' ? 'avg ' + d.dutyPct + '%' : null].filter(Boolean).join(' · ') }),
          ] }),
          typeof d.dutyPct === 'number' ? jsx('div', { className: 'h-1.5 w-12 shrink-0 overflow-hidden rounded-full bg-(--ui-stroke-tertiary)', children: jsx('div', { className: 'h-full rounded-full', style: { width: Math.max(0, Math.min(100, d.dutyPct)) + '%', background: 'var(--ui-accent)' } }) }) : null,
        ],
      }, d.port + '-' + d.name)) }),
    ] }, c.sensorId || c.name)) : jsx('ul', { className: 'grid grid-cols-1 sm:grid-cols-2 gap-1.5', children: ports.map((d) => jsxs('li', {
        className: 'flex items-center gap-2 rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-1.5',
        children: [jsx(StatusDot, { tone: d.on ? 'ok' : 'neutral' }), jsx('span', { className: 'text-[11.5px] truncate flex-1', children: d.name }), jsx(Pill, { children: d.on ? 'on' : 'off' })],
      }, String(d.port) + d.name)) }),
  ] });
}

function WebLinks({ webUrl }) {
  if (!webUrl) return null;
  const links = [
    ['Dashboard', '/'],
    ['Scanner', '/scanner'],
    ['Plants', '/plants'],
    ['Cloning', '/cloning'],
    ['Chat', '/chat'],
  ];
  return jsxs('div', { className: 'flex flex-wrap items-center gap-1.5', children: [
    jsx('span', { className: 'text-[10.5px] uppercase tracking-wider text-(--ui-text-tertiary)', children: 'WebUI' }),
    links.map(([label, path]) => jsx(WebAnchor, {
      href: webUrl + path,
      className: chipClass,
      children: [label, jsx(Glyph, { name: 'external', className: 'h-3 w-3' })],
    }, path)),
  ] });
}

function Lightbox({ photo, onClose, pack }) {
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const restoreRef = useRef(null);
  const [showGrid, setShowGrid] = useState(false);
  // Focus trap: move focus in on open, keep Tab inside, restore on close.
  useEffect(() => {
    restoreRef.current = document.activeElement;
    if (closeRef.current) closeRef.current.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      const back = restoreRef.current;
      if (back && typeof back.focus === 'function') back.focus();
    };
  }, [onClose]);
  if (!photo) return null;
  const img = photo.image || {};
  const analysis = photo.analysis || null;
  const grid = pack && pack.available && pack.grid ? pack.grid : null;
  const stem = (v) => String(v || '').split('?')[0].split('/').pop().replace(/\.[a-z0-9]+$/i, '').toLowerCase();
  const sameSource = grid && pack.source && stem(pack.source) && stem(img.url || '').includes(stem(pack.source));
  const canGrid = Boolean(grid && (sameSource || !img.url));
  return jsx('div', {
    className: 'fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm',
    role: 'dialog',
    'aria-modal': true,
    'aria-label': 'Plant photo',
    onClick: onClose,
    children: jsxs('div', {
      ref: dialogRef,
      className: 'w-full max-w-4xl max-h-[90vh] overflow-auto rounded-2xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3 space-y-3',
      onClick: (e) => e.stopPropagation(),
      children: [
        jsxs('div', { className: 'flex items-center justify-between gap-2', children: [
          jsxs('div', { className: 'min-w-0', children: [
            jsx('p', { className: 'font-semibold truncate', children: photo.plantName || 'Plant photo' }),
            jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: [img.capturedAt ? fmtDate(img.capturedAt) : null, img.description].filter(Boolean).join(' · ') }),
          ] }),
          jsxs('div', { className: 'flex items-center gap-1.5', children: [
            canGrid ? jsx('button', {
              type: 'button',
              onClick: () => setShowGrid((v) => !v),
              'aria-pressed': showGrid,
              className: 'rounded-md border border-(--ui-stroke-tertiary) px-2 py-1 text-[11px] font-medium text-(--ui-text-secondary) hover:text-(--ui-text-primary)',
              children: showGrid ? 'Hide tile grid' : 'Show tile grid',
            }) : null,
            jsx('button', { ref: closeRef, type: 'button', onClick: onClose, 'aria-label': 'Close photo', className: 'grid h-8 w-8 place-items-center rounded-lg border border-(--ui-stroke-tertiary) text-(--ui-text-secondary) hover:text-(--ui-text-primary)', children: jsx(Glyph, { name: 'x', className: 'h-4 w-4' }) }),
          ] }),
        ] }),
        jsxs('div', { className: 'relative mx-auto w-fit max-w-full', children: [
          jsx('img', { src: img.url, alt: 'Photo of ' + (photo.plantName || 'plant'), className: 'mx-auto block max-h-[68vh] w-auto max-w-full rounded-xl border border-(--ui-stroke-tertiary) object-contain' }),
          (showGrid && canGrid) ? jsx('div', {
            className: 'pointer-events-none absolute inset-0 grid',
            style: { gridTemplateColumns: 'repeat(' + grid.cols + ', minmax(0, 1fr))', gridTemplateRows: 'repeat(' + grid.rows + ', minmax(0, 1fr))' },
            'aria-hidden': true,
            children: Array.from({ length: grid.cols * grid.rows }).map((_, i) => jsx('div', {
              key: i,
              style: { border: '1px dashed rgba(255,255,255,0.55)' },
              className: 'text-[9px] leading-none text-white/80',
              children: (Math.floor(i / grid.cols) + 1) + ',' + ((i % grid.cols) + 1),
            })),
          }) : null,
        ] }),
        analysis ? jsxs('div', { className: 'rounded-xl border border-(--ui-stroke-tertiary) p-3 space-y-1', children: [
          jsxs('p', { className: 'text-[10.5px] uppercase tracking-wider text-(--ui-text-tertiary)', children: [
            'Latest analysis',
            typeof analysis.healthScore === 'number' ? ' · health ' + analysis.healthScore + '/100' : '',
            analysis.createdAt ? ' · ' + fmtWhen(analysis.createdAt) : '',
          ] }),
          jsx('p', { className: 'text-[13px] font-medium', children: analysis.diagnosis || 'Analysis recorded' }),
          analysis.summary ? jsx('p', { className: 'text-[12px] text-(--ui-text-secondary) leading-snug break-words', children: analysis.summary }) : null,
        ] }) : null,
      ],
    }),
  });
}

function ToggleRow({ label, description, checked, onChange }) {
  return jsxs('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': checked,
    'aria-label': label,
    onClick: () => onChange(!checked),
    className: 'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-(--ui-bg-card)',
    children: [
      jsxs('span', { className: 'min-w-0', children: [
        jsx('span', { className: 'block text-xs font-medium', children: label }),
        jsx('span', { className: 'block text-[10.5px] text-(--ui-text-tertiary)', children: description }),
      ] }),
      jsx('span', {
        className: 'relative h-5 w-9 shrink-0 rounded-full border border-(--ui-stroke-tertiary) transition-colors',
        style: checked ? accentTint : undefined,
        children: jsx('span', {
          className: 'absolute top-0.5 h-3.5 w-3.5 rounded-full transition-all',
          style: checked ? { left: '18px', background: 'var(--ui-accent)' } : { left: '3px', background: 'var(--ui-text-tertiary)' },
        }),
      }),
    ],
  });
}

function Segmented({ label, options, value, onChange }) {
  return jsxs('div', { className: 'flex items-center justify-between gap-3 px-2.5 py-1.5', children: [
    jsx('span', { className: 'text-xs font-medium', children: label }),
    jsx('div', { className: 'flex items-center gap-1 rounded-lg border border-(--ui-stroke-tertiary) p-0.5', children: options.map((opt) => {
      const active = String(opt.value) === String(value);
      return jsx('button', {
        type: 'button',
        onClick: () => onChange(opt.value),
        'aria-pressed': active,
        className: 'rounded-md px-2 py-1 text-[11px] font-medium transition-colors ' + (active ? 'text-(--ui-accent)' : 'text-(--ui-text-tertiary) hover:text-(--ui-text-primary)'),
        style: active ? accentTint : undefined,
        children: opt.label,
      }, String(opt.value));
    }) }),
  ] });
}

const selectClass = 'w-full rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1.5 text-[12px] text-(--ui-text-primary) outline-none focus:border-(--ui-accent) disabled:opacity-50';

function ModelPicker({ state, onLoad, onSave }) {
  const data = state && state.data ? state.data : null;
  const loading = !!(state && state.loading);
  const saving = !!(state && state.saving);
  const error = state && state.error;
  const [vision, setVision] = useState('');
  const [chat, setChat] = useState('');
  useEffect(() => {
    if (!data) return;
    setVision(data.current && data.current.visionModel ? data.current.visionModel : '');
    setChat(data.current && data.current.chatModel ? data.current.chatModel : '');
  }, [data]);
  const models = data && Array.isArray(data.models) ? data.models : [];
  const withVision = models.filter((m) => {
    const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
    return caps.includes('vision') || caps.includes('image-analysis');
  });
  const effective = data && data.effectiveVisionModel ? data.effectiveVisionModel : {};
  const effectiveId = effective.model || '';
  const ensure = (list, id) => (id && !list.some((m) => m.id === id) ? [{ id, name: id + ' (current)', capabilities: ['vision'] }, ...list] : list);
  const visionOptions = ensure(withVision, effectiveId);
  const chatOptions = ensure(models, '');
  const curVision = data && data.current ? data.current.visionModel || '' : '';
  const curChat = data && data.current ? data.current.chatModel || '' : '';
  const dirty = !!data && (vision !== curVision || chat !== curChat);
  return jsxs('div', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3 space-y-2.5', children: [
    jsxs('div', { className: 'flex items-center justify-between gap-2 px-1', children: [
      jsx('p', { className: 'flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-(--ui-text-tertiary)', children: [
        jsx(Glyph, { name: 'cpu', className: 'h-3.5 w-3.5' }), 'AI model',
      ] }),
      jsx('button', {
        type: 'button',
        disabled: loading || saving,
        onClick: onLoad,
        className: 'inline-flex items-center gap-1 rounded-md border border-(--ui-stroke-tertiary) px-2 py-1 text-[11px] font-medium text-(--ui-text-secondary) hover:text-(--ui-text-primary) disabled:opacity-50',
        children: [jsx(Glyph, { name: 'refresh', className: 'h-3 w-3' }), loading ? 'Loading…' : 'Refresh models'],
      }),
    ] }),
    data ? jsxs('div', { className: 'space-y-0.5 px-1', children: [
      jsx('p', { className: 'text-[11.5px] text-(--ui-text-secondary)', children: 'Provider: ' + (data.providerLabel || data.provider || 'unknown') }),
      jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: 'Effective plant-analysis model: ' + (effectiveId || 'not resolved') + (effective.source ? ' (' + effective.source + ')' : '') + (data.modelsMessage ? ' · ' + data.modelsMessage : '') }),
    ] }) : null,
    error ? jsx('p', { className: 'px-1 text-[11.5px] text-red-300 break-words', children: error }) : null,
    data ? jsxs('div', { className: 'space-y-2 px-1', children: [
      jsxs('label', { className: 'block space-y-1', children: [
        jsx('span', { className: 'text-[11px] font-medium text-(--ui-text-secondary)', children: 'Plant analysis model (photo scans)' }),
        jsxs('select', {
          value: vision,
          disabled: saving,
          'aria-label': 'Plant analysis model',
          onChange: (e) => setVision(e.target.value),
          className: selectClass,
          children: [
            jsx('option', { value: '', children: 'Auto' + (effectiveId ? ' — ' + effectiveId : ' (env/provider default)') }, 'auto-vision'),
            ...visionOptions.map((m) => jsx('option', { value: m.id, children: m.name && m.name !== m.id ? m.name + ' — ' + m.id : m.id }, m.id)),
          ],
        }),
      ] }),
      jsxs('label', { className: 'block space-y-1', children: [
        jsx('span', { className: 'text-[11px] font-medium text-(--ui-text-secondary)', children: 'Chat model (text conversations)' }),
        jsxs('select', {
          value: chat,
          disabled: saving,
          'aria-label': 'Chat model',
          onChange: (e) => setChat(e.target.value),
          className: selectClass,
          children: [
            jsx('option', { value: '', children: 'Auto (provider default)' }, 'auto-chat'),
            ...chatOptions.map((m) => jsx('option', { value: m.id, children: m.name && m.name !== m.id ? m.name + ' — ' + m.id : m.id }, m.id)),
          ],
        }),
      ] }),
      jsxs('div', { className: 'flex flex-wrap items-center gap-2 pt-0.5', children: [
        jsx('button', {
          type: 'button',
          disabled: saving || !dirty,
          onClick: () => { void onSave({ visionModel: vision, chatModel: chat }); },
          className: 'rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium text-(--ui-accent) disabled:opacity-40',
          style: accentBorder,
          children: saving ? 'Saving…' : 'Save model',
        }),
        state.message ? jsx('span', { className: 'text-[11px] text-(--ui-text-secondary)', role: 'status', children: state.message }) : null,
      ] }),
      jsx('p', { className: 'text-[10.5px] leading-snug text-(--ui-text-tertiary)', children: 'Switching the plant analysis model takes effect on the next CannaAI scan/analysis. Auto leaves the choice to the provider/env default. Vision-capable models only for photo analysis.' }),
    ] }) : (!loading ? jsx('p', { className: 'px-1 text-[11.5px] text-(--ui-text-tertiary)', children: 'No model settings loaded yet.' }) : null),
  ] });
}

// Connection to the user's own CannaAI backend: the address lives in
// local_config.json next to the plugin, so anyone installing the plugin can
// point it at their server without editing files by hand.
function ConnectionEditor({ ctx }) {
  const [connection, setConnection] = useState(null);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await ctx.rest('/config', { timeoutMs: 15000 });
      if (data && data.success !== false && data.connection) {
        setConnection(data.connection);
        setDraft(data.connection.savedUrl || '');
      } else {
        setLoadError((data && data.error) || 'Could not load connection settings');
      }
    } catch (err) {
      setLoadError(err && err.message ? err.message : 'Could not load connection settings');
    }
    setLoading(false);
  }, [ctx]);

  useEffect(() => { void load(); }, [load]);

  const save = useCallback(async (value) => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await ctx.rest('/config', { method: 'POST', body: { cannaiUrl: value }, timeoutMs: 20000 });
      if (res && res.success) {
        const conn = res.connection || connection;
        setConnection(conn);
        setDraft((conn && conn.savedUrl) || '');
        const probe = res.probe;
        if (conn && conn.envOverride) {
          setNotice({ kind: 'warn', text: 'Saved to local_config.json, but CANNAAI_URL is set in the environment and takes precedence.' });
        } else if (!value.trim()) {
          setNotice({ kind: 'ok', text: 'Cleared — using the default ' + ((conn && conn.cannaiUrl) || 'http://127.0.0.1:3000') });
        } else if (probe && probe.verified && !probe.authRequired) {
          setNotice({ kind: 'ok', text: 'Connected to ' + conn.cannaiUrl + ' (HTTP ' + probe.status + ')' });
        } else if (probe && (probe.authRequired || (probe.reachable && !probe.verified))) {
          setNotice({ kind: 'bad', text: 'Saved ' + conn.cannaiUrl + ', but ' + (probe.error || 'that address did not look like CannaAI') });
        } else {
          setNotice({ kind: 'bad', text: 'Saved ' + conn.cannaiUrl + ', but it did not answer' + (probe && probe.error ? ': ' + probe.error : '') + ' — check the address and that CannaAI is running there.' });
        }
      } else {
        setNotice({ kind: 'bad', text: errText(res, 'Could not save the address')
          + ((res && (res.hint || (res.detail && res.detail.hint))) ? ' — ' + (res.hint || res.detail.hint) : '') });
      }
    } catch (err) {
      setNotice({ kind: 'bad', text: err && err.message ? err.message : 'Could not save the address' });
    }
    setSaving(false);
  }, [ctx, connection]);

  const sourceLabel = connection
    ? (connection.source === 'env' ? 'from CANNAAI_URL (environment)'
      : connection.source === 'config' ? 'saved in local_config.json'
      : 'default — nothing saved yet')
    : null;
  const tone = notice && notice.kind === 'ok' ? '#34d399' : (notice && notice.kind === 'bad' ? '#f87171' : '#fbbf24');

  return jsxs('div', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3 space-y-2.5', children: [
    jsx('p', { className: 'flex items-center gap-2 px-1 text-xs font-semibold uppercase tracking-wider text-(--ui-text-tertiary)', children: [
      jsx(Glyph, { name: 'link', className: 'h-3.5 w-3.5' }), 'CannaAI connection',
    ] }),
    jsx('p', { className: 'px-1 text-[11px] text-(--ui-text-secondary)', children: 'Address of your CannaAI backend. Leave empty for the local default (http://127.0.0.1:3000).' }),
    loading ? jsx('p', { className: 'px-1 text-[11.5px] text-(--ui-text-tertiary)', children: 'Loading…' })
      : loadError ? jsxs('div', { className: 'px-1 space-y-1.5', children: [
          jsx('p', { className: 'text-[11.5px]', style: { color: '#f87171' }, children: loadError }),
          jsx('button', {
            type: 'button',
            onClick: () => { void load(); },
            className: 'rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-1 text-[11.5px] font-medium text-(--ui-text-secondary) hover:text-(--ui-text-primary)',
            children: 'Retry',
          }),
        ] })
      : jsxs('form', {
        className: 'space-y-2',
        onSubmit: (e) => { e.preventDefault(); void save(draft); },
        children: [
          jsx('input', {
            type: 'text',
            value: draft,
            disabled: saving,
            spellCheck: false,
            autoComplete: 'off',
            placeholder: 'http://192.168.1.50:3000',
            'aria-label': 'CannaAI address',
            onChange: (e) => setDraft(e.target.value),
            className: 'w-full rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1.5 text-[12px] text-(--ui-text-primary) outline-none focus:border-(--ui-accent) disabled:opacity-50',
          }),
          jsxs('div', { className: 'flex flex-wrap items-center gap-2', children: [
            jsx('button', {
              type: 'submit',
              disabled: saving,
              className: 'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium text-(--ui-accent) disabled:opacity-50',
              style: { ...accentTint, ...accentBorder },
              children: saving ? 'Saving…' : 'Save & test',
            }),
            connection && connection.savedUrl ? jsx('button', {
              type: 'button',
              disabled: saving,
              onClick: () => { void save(''); },
              className: 'rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-(--ui-text-tertiary) hover:text-(--ui-text-primary) disabled:opacity-50',
              children: 'Use default',
            }) : null,
            jsx('button', {
              type: 'button',
              disabled: saving,
              onClick: () => { void load(); },
              className: 'rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-(--ui-text-tertiary) hover:text-(--ui-text-primary) disabled:opacity-50',
              children: 'Reload',
            }),
          ] }),
          jsxs('div', { className: 'px-1 space-y-0.5', children: [
            jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: 'In use: ' + ((connection && connection.cannaiUrl) || '—') + (sourceLabel ? ' · ' + sourceLabel : '') }),
            connection && connection.envOverride ? jsx('p', { className: 'text-[11px]', style: { color: '#fbbf24' }, children: 'The CANNAAI_URL environment variable is set and overrides this setting.' }) : null,
            connection && connection.configPath ? jsx('p', { className: 'text-[10.5px] text-(--ui-text-quaternary, var(--ui-text-tertiary))', children: 'Saved to ' + connection.configPath }) : null,
          ] }),
          notice ? jsx('p', { className: 'px-1 text-[11.5px]', style: { color: tone }, role: 'status', children: notice.text }) : null,
        ],
      }),
  ] });
}

function DiagnosticsPanel({ ctx }) {
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [showJson, setShowJson] = useState(false);
  const run = useCallback(async () => {
    setBusy(true); setErr(null);
    try {
      const res = await ctx.rest('/diagnostics', { timeoutMs: 15000 });
      if (!alive.current) return;
      if (!res || res.success === false) throw new Error(errText(res, 'diagnostics failed'));
      setData(res);
    } catch (e) {
      if (alive.current) setErr(e && e.message ? e.message : 'diagnostics failed');
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [ctx]);
  const probeText = (p) => {
    if (!p) return 'n/a';
    const state = p.authRequired ? 'CannaAI rejected the credentials'
      : (p.verified ? 'verified CannaAI' : (p.reachable ? 'answered, but not CannaAI' : 'nothing answered'));
    return state + (p.status ? ' · HTTP ' + p.status : '') + (p.error ? ' · ' + p.error : '') + (p.note ? ' · ' + p.note : '');
  };
  const rows = data ? [
    ['Plugin', (data.plugin && data.plugin.version) || '?'],
    ['CannaAI URL', data.connection.cannaiUrl + '  (' + data.connection.source + ')'],
    ['Probe now', probeText(data.probe)],
    ['Snapshot', data.cache.hasData
      ? (data.cache.reachable ? 'reachable' : 'unreachable') + ' · age ' + data.cache.ageSeconds + 's' +
        (data.cache.stale ? ' · STALE' : '') + (data.cache.healthEndpoint === false ? ' · no /api/health' : '')
      : 'no snapshot yet'],
    ['Last scan', data.scan && data.scan.status
      ? data.scan.status + (data.scan.jobId ? ' · ' + data.scan.jobId : '') +
        (data.scan.durationSeconds != null ? ' · ' + data.scan.durationSeconds + 's' : '') +
        (data.scan.error ? ' · ' + data.scan.error : '')
      : 'none recorded'],
    ['Pillow', data.pillow || 'not installed — analysis pack disabled'],
    ['Log', data.log.path + ' · ' + data.log.bytes + ' B'],
  ] : [];
  return jsxs('div', { className: 'rounded-lg border border-(--ui-stroke-tertiary) p-2.5 space-y-2', children: [
    jsxs('div', { className: 'flex items-center justify-between gap-2', children: [
      jsxs('p', { className: 'flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-(--ui-text-tertiary)', children: [
        jsx(Glyph, { name: 'sliders', className: 'h-3.5 w-3.5' }), 'Diagnostics',
      ] }),
      jsxs('div', { className: 'flex items-center gap-1.5', children: [
        data ? jsx('button', {
          type: 'button',
          onClick: () => setShowJson((v) => !v),
          className: 'rounded-md px-2 py-1 text-[11px] font-medium text-(--ui-text-tertiary) hover:text-(--ui-text-primary)',
          children: showJson ? 'Hide JSON' : 'Show JSON',
        }) : null,
        jsx('button', {
          type: 'button',
          onClick: run,
          disabled: busy,
          className: 'rounded-md border border-(--ui-stroke-tertiary) px-2 py-1 text-[11px] font-medium disabled:opacity-50',
          children: busy ? 'Checking…' : (data ? 'Re-run' : 'Run diagnostics'),
        }),
      ] }),
    ] }),
    err ? jsx('p', { className: 'text-[11px]', style: { color: 'var(--ui-danger, #f87171)' }, children: err }) : null,
    rows.length ? jsx('dl', { className: 'grid grid-cols-[90px_1fr] gap-x-2 gap-y-1 text-[11px]', children: rows.flatMap(([k, v]) => [
      jsx('dt', { key: k + '-k', className: 'text-(--ui-text-tertiary)', children: k }),
      jsx('dd', { key: k + '-v', className: 'break-words text-(--ui-text-secondary)', children: v }),
    ]) }) : jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: 'Shows the effective address, a live probe, snapshot age, last scan and where the debug log lives.' }),
    (showJson && data) ? jsx('pre', { className: 'max-h-64 overflow-auto rounded-md border border-(--ui-stroke-tertiary) p-2 text-[10px] leading-snug', children: JSON.stringify(data, null, 2) }) : null,
  ] });
}

function OptionsPanel({ prefs, update, reset, alertTypes, modelState, ctx, onLoadModels, onSaveModel }) {
  const muted = prefs.mutedAlertTypes || [];
  const toggleMuted = (type) => {
    const next = muted.includes(type) ? muted.filter((t) => t !== type) : [...muted, type];
    update({ mutedAlertTypes: next });
  };
  const types = Array.isArray(alertTypes) ? alertTypes : [];
  const allTypes = Array.from(new Set([...types, ...muted]));
  return jsxs('div', {
    className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3 space-y-2',
    children: [
      modelState ? jsx(ModelPicker, { state: modelState, onLoad: onLoadModels, onSave: onSaveModel }) : null,
      ctx ? jsx(ConnectionEditor, { ctx }) : null,
      ctx ? jsx(DiagnosticsPanel, { ctx }) : null,
      jsxs('div', { className: 'flex items-center justify-between px-1', children: [
        jsx('p', { className: 'flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-(--ui-text-tertiary)', children: [
          jsx(Glyph, { name: 'sliders', className: 'h-3.5 w-3.5' }), 'Panel options',
        ] }),
        jsx('button', {
          type: 'button',
          onClick: reset,
          className: 'rounded-md px-2 py-1 text-[11px] font-medium text-(--ui-text-tertiary) hover:text-(--ui-text-primary)',
          children: 'Reset defaults',
        }),
      ] }),
      jsx(Segmented, {
        label: 'Auto refresh',
        value: prefs.autoRefresh,
        onChange: (v) => update({ autoRefresh: Number(v) }),
        options: [
          { value: 15, label: '15s' },
          { value: 30, label: '30s' },
          { value: 60, label: '60s' },
          { value: 0, label: 'Off' },
        ],
      }),
      jsx(Segmented, {
        label: 'Temperature unit',
        value: prefs.tempUnit,
        onChange: (v) => update({ tempUnit: v }),
        options: [
          { value: 'F', label: '°F' },
          { value: 'C', label: '°C' },
        ],
      }),
      jsx(Segmented, {
        label: 'Alerts shown',
        value: prefs.alertsLimit,
        onChange: (v) => update({ alertsLimit: Number(v) }),
        options: [
          { value: 4, label: '4' },
          { value: 8, label: '8' },
          { value: 12, label: '12' },
          { value: 50, label: 'All' },
        ],
      }),
      jsxs('div', { className: 'grid gap-0.5 pt-1', children: [
        jsx(ToggleRow, { label: 'Acknowledged alerts', description: 'Include cleared/acknowledged alerts in the All tab', checked: prefs.showAcknowledged, onChange: (v) => update({ showAcknowledged: v }) }),
        jsx(ToggleRow, { label: 'Alert notifications', description: 'Desktop notification when a new critical alert arrives', checked: prefs.notifyCritical, onChange: (v) => update({ notifyCritical: v }) }),
        jsx(ToggleRow, { label: 'Sensors section', description: 'Show tent climate sensor cards', checked: prefs.showSensors, onChange: (v) => update({ showSensors: v }) }),
        jsx(ToggleRow, { label: 'Plants section', description: 'Show tracked plants', checked: prefs.showPlants, onChange: (v) => update({ showPlants: v }) }),
        jsx(ToggleRow, { label: 'Environment controls', description: 'Show read-only AC Infinity fan/port state', checked: prefs.showControllers, onChange: (v) => update({ showControllers: v }) }),
        jsx(ToggleRow, { label: 'Engine tile', description: 'Show engine health summary tile', checked: prefs.showEngine, onChange: (v) => update({ showEngine: v }) }),
        jsx(ToggleRow, { label: 'Compact layout', description: 'Tighter spacing and smaller cards', checked: prefs.compact, onChange: (v) => update({ compact: v }) }),
      ] }),
      allTypes.length ? jsxs('div', { className: 'space-y-1.5 pt-1 border-t border-(--ui-stroke-tertiary)', children: [
        jsxs('div', { className: 'flex items-center justify-between gap-2 px-1 pt-1', children: [
          jsx('p', { className: 'text-[10.5px] font-semibold uppercase tracking-wider text-(--ui-text-tertiary)', children: 'Alert notifications by type' }),
          muted.length ? jsx('button', {
            type: 'button',
            onClick: () => update({ mutedAlertTypes: [] }),
            className: 'rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-(--ui-accent) hover:underline',
            children: 'Unmute all',
          }) : null,
        ] }),
        jsx('p', { className: 'px-1 text-[10.5px] text-(--ui-text-tertiary)', children: 'Muted types stay visible in the alert list but do not trigger desktop notifications. Click to toggle.' }),
        jsx('div', { className: 'flex flex-wrap gap-1.5 px-1', children: allTypes.map((type) => {
          const isMutedType = muted.includes(type);
          return jsxs('button', {
            type: 'button',
            key: type,
            'aria-pressed': isMutedType,
            'aria-label': (isMutedType ? 'Unmute ' : 'Mute ') + typeLabel(type),
            onClick: () => toggleMuted(type),
            className: 'rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors ' + (isMutedType ? 'text-(--ui-text-tertiary)' : 'text-(--ui-text-secondary) hover:text-(--ui-text-primary)'),
            style: isMutedType ? { borderColor: 'var(--ui-stroke-tertiary)' } : accentBorder,
            children: [
              isMutedType ? jsx(Glyph, { name: 'bell', className: 'h-3 w-3 opacity-60' }) : null,
              typeLabel(type),
              isMutedType ? ' · muted (click to unmute)' : '',
            ],
          }, type);
        }) }),
      ] }) : null,
    ],
  });
}

// ------------------------------------------------------------ tabs

function Overview({ data, prefs, webUrl, clearing, busy, notice, onClear, onAck, onMute, onCompleteTask, onAddTask, onLogJournal, onQuickLog, onOpenPhoto, onScanPlant, focusTick }) {
  const health = data.health || {};
  const providers = health.providers || {};
  const sensors = Array.isArray(data.sensors) ? data.sensors : [];
  const plants = Array.isArray(data.plants) ? data.plants : [];
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  const today = data.today || {};
  const climate = today.climate || {};
  const analyses = Array.isArray(today.analyses) ? today.analyses : [];
  const actions = Array.isArray(today.actions) ? today.actions : [];
  const tasks = Array.isArray(today.tasks) ? today.tasks : [];
  const history = today.last24Hours || {};
  const points = Array.isArray(history.points) ? history.points : [];
  const mutedTypes = prefs.mutedAlertTypes || [];

  const openAll = alerts.filter((a) => !a.acknowledged);
  const openAlerts = openAll;
  // Three-state view: muted types used to vanish from the list entirely, so a
  // grower could not check what had been silenced. Now they are their own view.
  const mutedAlerts = alerts.filter((a) => isMuted(a, mutedTypes));
  const mutedOpen = mutedAlerts.filter((a) => !a.acknowledged);
  const ackedAlerts = alerts.filter((a) => a.acknowledged);
  const activePlants = plants.filter((p) => p.active !== false);
  const primarySensor = sensors.find((s) => typeof s.temperature === 'number' || typeof s.humidity === 'number') || sensors[0];
  const temp = typeof climate.temperature === 'number' ? climate.temperature : primarySensor && primarySensor.temperature;
  const humidity = typeof climate.humidity === 'number' ? climate.humidity : primarySensor && primarySensor.humidity;
  const vpd = climate.vpd != null ? climate.vpd : primarySensor && primarySensor.vpd;
  const unit = prefs.tempUnit;

  const [alertView, setAlertView] = useState('open');
  const [criticalOnly, setCriticalOnly] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const viewPool = alertView === 'open' ? openAll
    : alertView === 'acked' ? ackedAlerts
    : alertView === 'muted' ? mutedAlerts
    : alerts;
  let visibleAlerts = viewPool;
  if (alertView === 'open') visibleAlerts = visibleAlerts.filter((a) => !isMuted(a, mutedTypes));
  // The 'All' tab honours the "Acknowledged alerts" option (the Acked tab is the
  // explicit way to see them either way).
  if (alertView === 'all' && !prefs.showAcknowledged) visibleAlerts = visibleAlerts.filter((a) => !a.acknowledged);
  if (criticalOnly) visibleAlerts = visibleAlerts.filter((a) => isCriticalSeverity(a.severity));
  const capped = expanded ? visibleAlerts : visibleAlerts.slice(0, prefs.alertsLimit);

  const criticalCount = openAlerts.filter((a) => isCriticalSeverity(a.severity)).length;
  const warnCount = openAlerts.filter((a) => severityTone(a.severity) === 'warn').length;
  const mutedCount = alerts.filter((a) => isMuted(a, mutedTypes) && !a.acknowledged).length;

  const latestPhoto = today.latestPhoto || null;
  const photoAt = latestPhoto && latestPhoto.image && latestPhoto.image.capturedAt ? Date.parse(latestPhoto.image.capturedAt) : NaN;
  // Attach an analysis to the photo only when it is for the same plant —
  // otherwise an older diagnosis would read as an assessment of this image.
  const latestAnalysis = analyses.find((a) => {
    if (!latestPhoto) return true;
    if (a.plantId && latestPhoto.plantId) return a.plantId === latestPhoto.plantId;
    if (a.plantName && latestPhoto.plantName) return a.plantName === latestPhoto.plantName;
    return false;
  }) || null;

  return jsxs('div', { className: 'space-y-4', children: [
    jsxs('div', { className: 'grid grid-cols-2 lg:grid-cols-4 gap-3', children: [
      jsx(Tile, {
        label: 'Tent climate',
        icon: 'thermometer',
        value: temp != null || humidity != null ? fmtTemp(temp, unit) + ' / ' + fmtPct(humidity) : 'No sensor',
        spark: points.length > 1 ? jsxs('div', { className: 'space-y-1', children: [
          jsx(Sparkline, { values: points.map((p) => p.temperature), color: 'var(--ui-accent)' }),
          jsx(Sparkline, { values: points.map((p) => p.humidity), color: 'var(--ui-text-tertiary)' }),
        ] }) : null,
        detail: (vpd != null ? 'VPD ' + fmtNumber(vpd, 2) + ' · ' : '') + (climate.sensorName || (primarySensor && primarySensor.name) || 'Waiting for a sensor reading'),
      }, 'climate'),
      jsx(Tile, {
        label: 'Plants',
        icon: 'sprout',
        value: String(activePlants.length),
        detail: plants.length + ' total · ' + (today.rooms ? today.rooms.length + ' room' + (today.rooms.length === 1 ? '' : 's') : '—') + (today.tasksDue ? ' · ' + today.tasksDue + ' task' + (today.tasksDue === 1 ? '' : 's') : ''),
      }, 'plants'),
      jsx(Tile, {
        label: 'Open alerts',
        icon: 'bell',
        value: String(openAlerts.length),
        detail: openAlerts.length
          ? [criticalCount ? criticalCount + ' critical' : null, warnCount ? warnCount + ' warning' : null].filter(Boolean).join(' · ') || alerts.length + ' recent'
          : (alerts.length + ' recent · all quiet'),
        tone: openAlerts.some((a) => isCriticalSeverity(a.severity)) ? 'bad' : openAlerts.length ? 'warn' : 'ok',
      }, 'alerts'),
      prefs.showEngine ? jsx(Tile, {
        label: 'Engine',
        icon: 'cpu',
        value: health.environment ? String(health.environment) : '—',
        detail: (providers.primary || 'no provider') + ' · up ' + fmtUptime(health.uptimeSeconds) + (providers.visionModel ? ' · vision ' + providers.visionModel : ''),
        tone: data.reachable ? 'ok' : 'bad',
      }, 'engine') : null,
    ] }),

    prefs.showAlerts ? jsxs('section', {
      className: 'rounded-xl border p-3.5 space-y-2.5',
      style: accentBorder,
      children: [
        jsx(SectionTitle, {
          title: 'Alerts',
          icon: 'bell',
          count: openAll.length || undefined,
          children: jsxs('div', { className: 'flex flex-wrap items-center gap-1.5', children: [
            jsx('div', { className: 'flex items-center gap-1 rounded-lg border border-(--ui-stroke-tertiary) p-0.5', children: [
              { id: 'open', label: 'Open (' + openAlerts.filter((a) => !isMuted(a, mutedTypes)).length + ')' },
              { id: 'acked', label: 'Acked (' + ackedAlerts.length + ')' },
              { id: 'muted', label: 'Muted (' + mutedAlerts.length + ')' },
              { id: 'all', label: 'All (' + alerts.length + ')' },
            ].map((tab) => jsx('button', {
              type: 'button',
              key: tab.id,
              'aria-pressed': alertView === tab.id,
              onClick: () => { setAlertView(tab.id); setExpanded(false); },
              className: 'rounded-md px-2 py-1 text-[11px] font-medium transition-colors ' + (alertView === tab.id ? 'text-(--ui-accent)' : 'text-(--ui-text-tertiary) hover:text-(--ui-text-primary)'),
              style: alertView === tab.id ? accentTint : undefined,
              children: tab.label,
            })) }),
            jsx('button', {
              type: 'button',
              'aria-pressed': criticalOnly,
              onClick: () => setCriticalOnly((v) => !v),
              className: 'rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ' + (criticalOnly ? 'text-(--ui-accent)' : 'text-(--ui-text-tertiary) hover:text-(--ui-text-primary)'),
              style: criticalOnly ? { ...accentTint, ...accentBorder } : { borderColor: 'var(--ui-stroke-tertiary)' },
              children: 'Critical only',
            }),
            alerts.length || openAll.length ? jsxs('button', {
              type: 'button',
              disabled: clearing,
              onClick: () => onClear(alertView === 'open' ? 'open' : 'all'),
              className: 'inline-flex items-center gap-1.5 rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-1.5 text-[11px] font-medium text-(--ui-text-secondary) transition-colors hover:text-(--ui-text-primary) disabled:opacity-50',
              children: [
                jsx(Glyph, { name: 'trash', className: 'h-3.5 w-3.5' }),
                clearing ? 'Clearing…' : alertView === 'open' ? 'Clear open' : 'Clear all',
              ],
            }) : null,
          ] }),
        }),
        mutedTypes.length ? jsxs('div', { className: 'flex flex-wrap items-center gap-1.5 rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-1.5', children: [
          jsx('span', { className: 'text-[10.5px] text-(--ui-text-tertiary)', children: 'Muted notifications:' }),
          mutedTypes.map((type) => jsxs('button', {
            type: 'button',
            key: type,
            onClick: () => onMute(type),
            title: 'Unmute notifications for this alert type',
            className: chipClass,
            children: [jsx(Glyph, { name: 'bell', className: 'h-3 w-3 opacity-60' }), typeLabel(type), ' · unmute'],
          }, type)),
        ] }) : null,
        notice ? jsx('p', { className: 'text-[11.5px] text-(--ui-text-secondary)', role: 'status', children: notice }) : null,
        visibleAlerts.length
          ? jsxs('ul', { className: 'space-y-2', children: [
              capped.map((a) => jsx(AlertRow, { alert: a, onAck, onMute, muted: isMuted(a, mutedTypes), busy }, a.id || a.message)),
              !expanded && visibleAlerts.length > prefs.alertsLimit
                ? jsx('li', { children: jsx('button', {
                    type: 'button',
                    onClick: () => setExpanded(true),
                    className: 'w-full rounded-lg border border-(--ui-stroke-tertiary) px-3 py-1.5 text-[11px] font-medium text-(--ui-text-secondary) hover:text-(--ui-text-primary)',
                    children: 'Show all ' + visibleAlerts.length + ' alerts',
                  }) })
                : null,
            ] })
          : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: alertView === 'open' ? 'No open alerts — everything is in range.'
            : alertView === 'acked' ? 'No acknowledged alerts yet.'
            : alertView === 'muted' ? (mutedAlerts.length ? 'No muted alerts match this filter.' : 'Nothing is muted — use the type chips to silence a kind of alert.')
            : 'No alerts reported.' }),
      ],
    }) : null,

    jsxs('div', { className: 'grid grid-cols-1 lg:grid-cols-2 gap-3', children: [
      prefs.showTasks ? jsx(TasksSection, { tasks, onComplete: onCompleteTask, onAdd: onAddTask, busy }) : null,
      prefs.showJournal ? jsx(JournalSection, { plants, entries: actions, onSubmit: onLogJournal, focusTick, busy }) : null,
    ], }),

    prefs.showPlants ? jsxs('section', { className: 'space-y-2', children: [
      jsx(SectionTitle, { title: 'Plants', icon: 'sprout', count: plants.length }),
      plants.length
        ? jsx('ul', { className: 'grid grid-cols-1 lg:grid-cols-2 gap-2', children: plants.map((p) => jsx(PlantCard, {
            plant: p,
            analysis: analyses.find((a) => a.plantId === p.id) || null,
            onJournal: onQuickLog,
            onOpenPhoto,
            onScan: onScanPlant,
            webUrl,
            busy,
          }, p.id || p.name)) })
        : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No plants tracked yet.' }),
    ] }) : null,

    jsxs('section', {
      className: 'rounded-xl border p-3.5 space-y-2.5',
      style: accentBorder,
      children: [
        jsx(SectionTitle, { title: 'Latest photo', icon: 'camera', children:
          webUrl ? jsx(WebAnchor, { href: webUrl + '/plants', className: chipClass, children: ['Open plants', jsx(Glyph, { name: 'external', className: 'h-3 w-3' })] }) : null,
        }),
        latestPhoto ? jsxs('div', { className: 'grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 items-start', children: [
          jsx('button', {
            type: 'button',
            onClick: () => onOpenPhoto({ image: latestPhoto.image, plantName: latestPhoto.plantName, analysis: latestAnalysis }),
            className: 'block w-full overflow-hidden rounded-xl border border-(--ui-stroke-tertiary)',
            title: 'Click to inspect',
            children: jsx('img', { src: latestPhoto.image.url, alt: 'Latest photo of ' + latestPhoto.plantName, className: 'max-h-72 w-full object-cover' }),
          }),
          jsxs('div', { className: 'space-y-1.5', children: [
            jsx('p', { className: 'font-medium', children: latestPhoto.plantName }),
            jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: [latestPhoto.image.capturedAt ? fmtDate(latestPhoto.image.capturedAt) : null, latestPhoto.image.description].filter(Boolean).join(' · ') }),
            latestAnalysis ? jsxs('div', { className: 'rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-2 space-y-0.5', children: [
              jsx('p', { className: 'text-[10px] uppercase tracking-wider text-(--ui-text-tertiary)', children: (function () {
                const analysedAt = latestAnalysis.createdAt ? Date.parse(latestAnalysis.createdAt) : NaN;
                const before = !Number.isNaN(photoAt) && !Number.isNaN(analysedAt) && analysedAt < photoAt;
                return (before ? 'Earlier analysis (before this photo)' : 'Recent analysis') +
                  (typeof latestAnalysis.healthScore === 'number' ? ' · health ' + latestAnalysis.healthScore + '/100' : '');
              })() }),
              jsx('p', { className: 'text-[12px] leading-snug break-words', children: latestAnalysis.diagnosis || latestAnalysis.summary || 'Analysis recorded' }),
            ] }) : null,
            jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: 'Click the photo to open the lightbox.' }),
          ] }),
        ] }) : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No plant photo attached yet.' }),
      ],
    }),

    prefs.showControllers ? jsx(ControllersSection, { controllers: data.controllers, climate, webUrl }) : null,

    prefs.showSensors ? jsxs('section', { className: 'space-y-2', children: [
      jsx(SectionTitle, { title: 'Tent sensors', icon: 'droplet', count: sensors.length }),
      sensors.length
        ? jsx('div', { className: 'grid grid-cols-1 md:grid-cols-2 gap-2', children: sensors.map((s) => jsx(SensorCard, { sensor: s, unit }, s.id || s.name)) })
        : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No sensor readings reported.' }),
    ] }) : null,

    jsx(WebLinks, { webUrl }),

    Array.isArray(data.errors) && data.errors.length
      ? jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: 'Partial data: ' + data.errors.join('; ')
          + (Array.isArray(data.errorHints) && data.errorHints.length ? ' — ' + data.errorHints[0] : '') })
      : null,
  ] });
}

function rangeStatus(value, range) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Array.isArray(range) || range.length < 2) return { tone: 'neutral', label: 'No target' };
  const lo = Number(range[0]);
  const hi = Number(range[1]);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { tone: 'neutral', label: 'No target' };
  if (value < lo) return { tone: value < lo * 0.85 ? 'bad' : 'warn', label: 'Below target' };
  if (value > hi) return { tone: value > hi * 1.15 ? 'bad' : 'warn', label: 'Above target' };
  return { tone: 'ok', label: 'In target range' };
}

function ScanPanel({ data, prefs, update, scanState, onStart }) {
  const plants = (Array.isArray(data.plants) ? data.plants : []).filter((p) => p.active !== false);
  const selectedPlant = plants.some((p) => p.name === prefs.scanPlantName)
    ? prefs.scanPlantName
    : (plants[0] ? plants[0].name : '');
  const camera = prefs.scanCamera === 'sub' ? 'sub' : 'main';
  const [symptoms, setSymptoms] = useState('');
  const scan = scanState && scanState.data ? scanState.data : null;
  const running = !!(scan && (scan.status === 'running' || scan.scanning));
  const starting = !!(scanState && scanState.starting);
  const result = scan && scan.status === 'done' && scan.result ? scan.result : null;
  const report = result && result.report ? result.report : null;
  const summary = result && result.summary ? result.summary : {};
  const unstructured = !!(Array.isArray(summary.issues) && summary.issues.some((i) => String(i).toLowerCase().includes('unstructured')));
  const handoff = scanState && scanState.handoff;
  const err = (scanState && scanState.error) || (scan && scan.status === 'error' ? scan.error : null);
  // The backend now sends what to do about a failed scan (code + hint); show it.
  const scanHint = (scan && scan.status === 'error' && scan.errorHint) || null;

  return jsxs('section', {
    className: 'rounded-xl border p-3.5 space-y-3',
    style: accentBorder,
    'aria-label': 'CannaAI scan',
    children: [
      jsxs('div', { className: 'flex flex-wrap items-center justify-between gap-2', children: [
        jsxs('div', { className: 'flex items-center gap-2', children: [
          jsx('span', { className: 'flex h-6 w-6 items-center justify-center rounded-lg', style: accentTint, children: jsx(Glyph, { name: 'camera', className: 'h-3.5 w-3.5' }) }),
          jsx('h2', { className: 'text-sm font-semibold', children: 'Scan a plant' }),
          running ? jsx(Pill, { tone: 'warn', children: 'scanning' }) : null,
        ] }),
        jsx('span', { className: 'text-[10.5px] text-(--ui-text-tertiary)', children: 'Fresh Spectron photo → CannaAI vision analysis → full report to Hermes chat' }),
      ] }),
      jsxs('div', { className: 'grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto] items-end', children: [
        jsxs('label', { className: 'block space-y-1', children: [
          jsx('span', { className: 'text-[10.5px] font-medium uppercase tracking-wider text-(--ui-text-tertiary)', children: 'Plant' }),
          jsxs('select', {
            value: selectedPlant,
            disabled: running || starting || !plants.length,
            'aria-label': 'Plant to scan',
            onChange: (e) => update({ scanPlantName: e.target.value }),
            className: selectClass,
            children: [
              plants.length ? null : jsx('option', { value: '', children: 'Tent-wide (no plant)' }, 'none'),
              ...plants.map((p) => jsx('option', { value: p.name, children: p.name + (p.strain ? ' · ' + p.strain : '') }, p.id || p.name)),
            ],
          }),
        ] }),
        jsxs('label', { className: 'block space-y-1', children: [
          jsx('span', { className: 'text-[10.5px] font-medium uppercase tracking-wider text-(--ui-text-tertiary)', children: 'Camera' }),
          jsxs('select', {
            value: camera,
            disabled: running || starting,
            'aria-label': 'Camera view',
            onChange: (e) => update({ scanCamera: e.target.value }),
            className: selectClass,
            children: [
              jsx('option', { value: 'main', children: 'Canopy (main)' }, 'main'),
              jsx('option', { value: 'sub', children: 'Under-canopy (sub)' }, 'sub'),
            ],
          }),
        ] }),
        jsxs('label', { className: 'block space-y-1', children: [
          jsx('span', { className: 'text-[10.5px] font-medium uppercase tracking-wider text-(--ui-text-tertiary)', children: 'Symptoms / notes (optional)' }),
          jsx('input', {
            type: 'text',
            value: symptoms,
            disabled: running || starting,
            placeholder: 'e.g. yellow lower leaves, spots',
            onChange: (e) => setSymptoms(e.target.value),
            className: 'w-full rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1.5 text-[12px] text-(--ui-text-primary) outline-none focus:border-(--ui-accent) disabled:opacity-50',
          }),
        ] }),
        jsxs('button', {
          type: 'button',
          disabled: running || starting,
          onClick: () => onStart({ plantName: selectedPlant, camera, leafSymptoms: symptoms }),
          className: 'inline-flex h-[31px] items-center justify-center gap-1.5 rounded-lg border px-3 text-[12px] font-semibold text-(--ui-accent) disabled:opacity-50',
          style: accentTint,
          children: [
            jsx(Glyph, { name: 'camera', className: 'h-3.5 w-3.5' }),
            running ? 'Scanning…' : starting ? 'Starting…' : 'Scan now',
          ],
        }),
      ] }),
      running ? jsxs('div', { className: 'rounded-lg border border-(--ui-stroke-tertiary) px-3 py-2.5 space-y-1', role: 'status', 'aria-live': 'polite', children: [
        jsxs('p', { className: 'text-[12px] font-medium', children: [
          'Scanning ', scan.plantName || 'tent', ' (', (scan.camera || 'main') === 'sub' ? 'under-canopy' : 'canopy', ')…',
        ] }),
        jsx('p', { className: 'text-[11px] text-(--ui-text-secondary)', children: (scan.progress || 'Taking a fresh Spectron photo, then running CannaAI vision analysis.') + (typeof scan.elapsedSeconds === 'number' ? ' · ' + Math.round(scan.elapsedSeconds) + 's elapsed' : '') }),
        jsx('div', { className: 'h-1 w-full overflow-hidden rounded-full bg-(--ui-stroke-tertiary)', children: jsx('div', { className: 'h-full w-1/2 rounded-full animate-pulse', style: { background: 'var(--ui-accent)' } }) }),
      ] }) : null,
      err && !running ? jsx('p', { className: 'rounded-lg border px-2.5 py-1.5 text-[11.5px] text-red-300 break-words', style: { borderColor: 'color-mix(in srgb, #f87171 35%, var(--ui-stroke-tertiary))' }, role: 'alert', children: 'Scan failed: ' + err + (scanHint ? ' — ' + scanHint : '') }) : null,
      result && report ? jsxs('div', { className: 'rounded-xl border border-(--ui-stroke-tertiary) p-3 space-y-2.5', children: [
        jsxs('div', { className: 'flex flex-wrap items-center gap-1.5', children: [
          jsx(StatusDot, { tone: unstructured ? 'warn' : ((typeof summary.healthScore === 'number' && summary.healthScore >= 80) ? 'ok' : (typeof summary.healthScore === 'number' && summary.healthScore < 60 ? 'bad' : 'warn')) }),
          jsx('span', { className: 'text-[13px] font-semibold', children: result.plant && result.plant.name ? result.plant.name : 'Tent scan' }),
          unstructured
            ? jsx(Pill, { tone: 'warn', children: 'unparsed model reply' })
            : typeof summary.healthScore === 'number' ? jsx(Pill, { children: summary.healthScore + '/100' }) : null,
          !unstructured && summary.severity ? jsx(Pill, { tone: severityTone(summary.severity), children: summary.severity }) : null,
          !unstructured && summary.urgency ? jsx(Pill, { children: 'urgency ' + summary.urgency }) : null,
          !unstructured && (typeof summary.confidence === 'number' || typeof summary.confidence === 'string') ? jsx(Pill, { children: 'confidence ' + summary.confidence }) : null,
          jsx('span', { className: 'ml-auto text-[10px] text-(--ui-text-tertiary)', children: fmtWhen(scan.finishedAt) || '' }),
        ] }),
        unstructured
          ? jsx('p', { className: 'rounded-lg border px-2.5 py-1.5 text-[11.5px] text-(--ui-text-secondary)', style: { borderColor: 'color-mix(in srgb, #fbbf24 35%, var(--ui-stroke-tertiary))' }, children: 'The vision model replied in a format CannaAI could not parse, so this scan is NOT a health verdict. The raw reply is in the report below; run the scan again or switch the model.' })
          : jsx('p', { className: 'text-[12.5px] font-medium leading-snug break-words', children: summary.diagnosis || report.diagnosis || 'Analysis complete' }),
        jsxs('p', { className: 'text-[10.5px] text-(--ui-text-tertiary) break-words', children: [
          'Model ' + (result.model || summary.model || 'unknown'),
          result.provider || summary.provider ? ' · ' + (result.provider || summary.provider) : '',
          result.photoAttachedToPlant && result.photoAttachedToPlant.success ? ' · photo attached to plant' : '',
          result.analysisSavedInCannaAI ? ' · analysis saved' : '',
          typeof scan.durationSeconds === 'number' ? ' · ' + Math.round(scan.durationSeconds) + 's' : '',
        ] }),
        handoff === 'sent'
          ? jsx('p', { className: 'text-[11px] text-(--ui-text-secondary)', role: 'status', children: 'Full report sent to Hermes chat — the agent will read and break it down.' })
          : handoff && String(handoff).startsWith('failed')
            ? jsx('p', { className: 'text-[11px] text-red-300 break-words', role: 'status', children: 'Report ready here, but sending to chat failed: ' + String(handoff).replace(/^failed:?/, '') + (result.fullReportPath ? ' — full report saved at ' + result.fullReportPath : '') })
            : handoff === 'no-session'
              ? jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: 'Report ready' + (result.fullReportPath ? ' — saved at ' + result.fullReportPath : '') + '. Open a chat and ask me to review it.' })
              : null,
        result.fullReportPath ? jsx('p', { className: 'text-[10.5px] text-(--ui-text-tertiary) break-all', children: 'Full report file: ' + result.fullReportPath }) : null,
        jsxs('details', { className: 'rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-2', children: [
          jsxs('summary', { className: 'cursor-pointer text-[11.5px] font-medium text-(--ui-text-secondary)', children: ['Full report (', Object.keys(report).length, ' fields)'] }),
          jsx('pre', { className: 'mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-(--ui-bg-card) p-2.5 text-[10.5px] leading-relaxed text-(--ui-text-secondary)', children: JSON.stringify(report, null, 2) }),
        ] }),
      ] }) : null,
    ],
  });
}

function HealthReportsTab({ data, webUrl, prefs, update, scanState, onStartScan }) {
  const today = data.today || {};
  const climate = today.climate || {};
  const plants = Array.isArray(data.plants) ? data.plants : [];
  const activePlants = plants.filter((p) => p.active !== false);
  const analyses = Array.isArray(today.analyses) ? today.analyses : [];
  const actions = Array.isArray(today.actions) ? today.actions : [];
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  const openAlerts = alerts.filter((a) => !a.acknowledged);
  const unit = prefs && prefs.tempUnit === 'C' ? 'C' : 'F';

  const scored = activePlants.filter((p) => typeof p.healthScore === 'number' && Number.isFinite(p.healthScore));
  const avgHealth = scored.length ? Math.round(scored.reduce((sum, p) => sum + p.healthScore, 0) / scored.length) : null;
  const latestFor = (plant) => analyses.find((a) => a.plantId === plant.id) || null;
  const attention = activePlants.filter((p) => {
    const tone = healthTone(p.healthStatus, p.healthScore);
    return (typeof p.healthScore === 'number' && p.healthScore < 75) || tone === 'warn' || tone === 'bad';
  });
  const criticalOpen = openAlerts.filter((a) => isCriticalSeverity(a.severity)).length;
  const warnOpen = openAlerts.filter((a) => severityTone(a.severity) === 'warn').length;
  const latestAnalysis = analyses.length ? analyses[0] : null;

  const hist = today.last24Hours || {};
  const stats = hist.stats || {};
  const points = Array.isArray(hist.points) ? hist.points : [];
  const targets = today.targets || {};
  const tempNow = typeof climate.temperature === 'number' ? climate.temperature : null;
  const humNow = typeof climate.humidity === 'number' ? climate.humidity : null;
  const vpdNow = typeof climate.vpd === 'number' ? climate.vpd : null;
  const metrics = [
    {
      key: 'temperature',
      label: 'Temperature',
      icon: 'thermometer',
      value: tempNow,
      avg: stats.temperature && stats.temperature.average,
      min: stats.temperature && stats.temperature.min,
      max: stats.temperature && stats.temperature.max,
      range: targets.temperatureF,
      series: points.map((p) => p.temperature),
      fmt: (v) => fmtTemp(v, unit),
      rangeFmt: (lo, hi) => fmtTemp(lo, unit) + '–' + fmtTemp(hi, unit),
    },
    {
      key: 'humidity',
      label: 'Humidity',
      icon: 'droplet',
      value: humNow,
      avg: stats.humidity && stats.humidity.average,
      min: stats.humidity && stats.humidity.min,
      max: stats.humidity && stats.humidity.max,
      range: targets.humidity,
      series: points.map((p) => p.humidity),
      fmt: (v) => fmtPct(v),
      rangeFmt: (lo, hi) => fmtPct(lo) + '–' + fmtPct(hi),
    },
    {
      key: 'vpd',
      label: 'VPD',
      icon: 'leaf',
      value: vpdNow,
      avg: stats.vpd && stats.vpd.average,
      min: stats.vpd && stats.vpd.min,
      max: stats.vpd && stats.vpd.max,
      range: targets.vpd,
      series: points.map((p) => p.vpd),
      fmt: (v) => fmtNumber(v, 2) + ' kPa',
      rangeFmt: (lo, hi) => fmtNumber(lo, 2) + '–' + fmtNumber(hi, 2) + ' kPa',
    },
  ];

  const actionCounts = actions.reduce((acc, a) => {
    const key = String(a.type || 'note');
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  const actionSummary = Object.entries(actionCounts).map(([type, n]) => n + ' ' + typeLabel(type).toLowerCase()).join(' · ');

  return jsxs('div', { className: 'space-y-4', children: [
    jsx(ScanPanel, { data, prefs, update, scanState, onStart: onStartScan }),
    jsxs('div', { className: 'grid grid-cols-2 lg:grid-cols-4 gap-3', children: [
      jsx(Tile, {
        label: 'Avg plant health',
        icon: 'leaf',
        value: avgHealth != null ? avgHealth + '/100' : '—',
        detail: scored.length ? scored.length + ' plant' + (scored.length === 1 ? '' : 's') + ' scored' : 'No health scores recorded yet',
        tone: avgHealth != null ? healthTone('healthy', avgHealth) : 'neutral',
      }, 'health'),
      jsx(Tile, {
        label: 'Needs attention',
        icon: 'alert',
        value: String(attention.length),
        detail: attention.length ? attention.slice(0, 3).map((p) => p.name).join(', ') + (attention.length > 3 ? ' +' + (attention.length - 3) + ' more' : '') : 'All plants look healthy',
        tone: attention.length ? 'warn' : 'ok',
      }, 'attention'),
      jsx(Tile, {
        label: 'Health analyses',
        icon: 'camera',
        value: String(analyses.length),
        detail: latestAnalysis ? 'Latest ' + (fmtDate(latestAnalysis.createdAt) || '—') + (latestAnalysis.provider ? ' · ' + latestAnalysis.provider : '') : 'No analyses recorded yet',
      }, 'analyses'),
      jsx(Tile, {
        label: 'Open alerts',
        icon: 'bell',
        value: String(openAlerts.length),
        detail: openAlerts.length ? [criticalOpen ? criticalOpen + ' critical' : null, warnOpen ? warnOpen + ' warning' : null].filter(Boolean).join(' · ') || 'Open alerts need review' : 'No open alerts',
        tone: openAlerts.length ? (criticalOpen ? 'bad' : 'warn') : 'ok',
      }, 'alerts'),
    ] }),

    jsxs('section', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-2.5', children: [
      jsx(SectionTitle, { title: 'Plant health', icon: 'sprout', count: activePlants.length }),
      activePlants.length
        ? jsx('div', { className: 'grid gap-2.5 md:grid-cols-2', children: activePlants.map((plant) => {
          const score = typeof plant.healthScore === 'number' ? Math.max(0, Math.min(100, plant.healthScore)) : null;
          const latest = latestFor(plant);
          const days = daysSince(plant.plantedDate);
          const count = analyses.filter((a) => a.plantId === plant.id).length;
          return jsxs('div', { className: 'rounded-xl border border-(--ui-stroke-tertiary) p-3 space-y-2', children: [
            jsxs('div', { className: 'flex items-center gap-1.5 flex-wrap', children: [
              jsx(StatusDot, { tone: healthTone(plant.healthStatus, plant.healthScore) }),
              jsx('span', { className: 'text-[13px] font-semibold', children: plant.name }),
              plant.strain ? jsx(Pill, { children: plant.strain }) : null,
              plant.stage ? jsx(Pill, { children: String(plant.stage).replace(/[_-]+/g, ' ') }) : null,
              score != null ? jsx('span', { className: 'ml-auto text-[12.5px] font-semibold tabular-nums', children: score + '/100' }) : null,
            ] }),
            score != null ? jsx('div', { className: 'h-1.5 w-full overflow-hidden rounded-full bg-(--ui-stroke-tertiary)', children: jsx('div', { className: 'h-full rounded-full', style: { width: Math.max(3, score) + '%', background: score >= 80 ? 'var(--ui-accent)' : score >= 60 ? '#fbbf24' : '#f87171' } }) }) : null,
            jsx('p', { className: 'text-[11px] text-(--ui-text-tertiary)', children: [
              days != null ? 'Day ' + days : null,
              plant.room || null,
              plant.healthStatus ? 'status ' + String(plant.healthStatus).replace(/[_-]+/g, ' ') : null,
              count ? count + ' analysis' + (count === 1 ? '' : 'es') : 'no analyses yet',
            ].filter(Boolean).join(' · ') }),
            latest ? jsx('p', { className: 'text-[11.5px] text-(--ui-text-secondary) leading-snug', children: (latest.diagnosis || 'Latest analysis') + (typeof latest.healthScore === 'number' ? ' · ' + latest.healthScore + '/100' : '') + (latest.createdAt ? ' · ' + fmtWhen(latest.createdAt) : '') }) : null,
          ] }, plant.id || plant.name);
        }) })
        : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No active plants recorded yet.' }),
    ] }),

    jsxs('section', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-2.5', children: [
      jsx(SectionTitle, { title: 'Environment health · last 24h', icon: 'thermometer' }),
      points.length || stats.temperature || stats.humidity || stats.vpd
        ? jsx('ul', { className: 'space-y-2.5', children: metrics.map((m) => {
          const status = rangeStatus(m.avg != null ? m.avg : m.value, m.range);
          const hasRange = Array.isArray(m.range) && m.range.length >= 2;
          return jsxs('li', { className: 'rounded-lg border border-(--ui-stroke-tertiary) p-2.5 space-y-1', children: [
            jsxs('div', { className: 'flex flex-wrap items-center gap-1.5', children: [
              jsx('span', { className: 'inline-flex items-center gap-1 text-[12px] font-medium', children: [jsx(Glyph, { name: m.icon, className: 'h-3.5 w-3.5 text-(--ui-accent)' }), m.label] }),
              m.value != null ? jsx('span', { className: 'text-[12px] font-semibold tabular-nums', children: 'now ' + m.fmt(m.value) }) : null,
              jsx('span', { className: 'ml-auto', children: jsx(Pill, { tone: status.tone, children: status.label }) }),
            ] }),
            jsxs('div', { className: 'flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-(--ui-text-tertiary)', children: [
              m.avg != null ? jsx('span', { children: '24h avg ' + m.fmt(m.avg) }) : null,
              m.min != null && m.max != null ? jsx('span', { children: 'range ' + m.fmt(m.min) + '–' + m.fmt(m.max) }) : null,
              hasRange ? jsx('span', { children: 'target ' + m.rangeFmt(Number(m.range[0]), Number(m.range[1])) }) : null,
            ] }),
            m.series.filter((v) => typeof v === 'number').length > 1 ? jsx(Sparkline, { values: m.series, color: status.tone === 'bad' ? '#f87171' : status.tone === 'warn' ? '#fbbf24' : 'var(--ui-accent)' }) : null,
          ] }, m.key);
        }) })
        : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No 24h sensor history recorded yet.' }),
    ] }),

    jsxs('section', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-2.5', children: [
      jsx(SectionTitle, { title: 'Recent health analyses', icon: 'camera', count: analyses.length }),
      analyses.length
        ? jsx('ul', { className: 'space-y-1.5', children: analyses.map((a) => jsxs('li', { className: 'rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-2 space-y-1', children: [
            jsxs('div', { className: 'flex flex-wrap items-center gap-1.5', children: [
              jsx(Pill, { tone: typeof a.healthScore === 'number' ? healthTone('healthy', a.healthScore) : 'neutral', children: typeof a.healthScore === 'number' ? a.healthScore + '/100' : 'no score' }),
              jsx('span', { className: 'text-[12px] font-medium', children: a.plantName || 'Plant' }),
              a.severity ? jsx(Pill, { tone: severityTone(a.severity), children: a.severity }) : null,
              jsx('span', { className: 'text-[10px] text-(--ui-text-tertiary) ml-auto', children: [fmtWhen(a.createdAt), a.provider].filter(Boolean).join(' · ') }),
            ] }),
            jsx('p', { className: 'text-[12px] text-(--ui-text-primary)', children: a.diagnosis || 'Analysis' }),
            a.summary ? jsx('p', { className: 'text-[11px] text-(--ui-text-secondary) leading-snug', children: a.summary }) : null,
          ] }, a.id || a.createdAt + a.plantName)) })
        : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No plant health analyses recorded yet. Run a scan in the WebUI scanner.' }),
    ] }),

    jsxs('section', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-2.5', children: [
      jsx(SectionTitle, { title: 'Care journal', icon: 'book', count: actions.length }),
      actionSummary ? jsx('p', { className: 'text-[10.5px] text-(--ui-text-tertiary)', children: actionSummary }) : null,
      actions.length
        ? jsx('ul', { className: 'space-y-1.5', children: actions.slice(0, 10).map((a) => jsxs('li', { className: 'rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-2 space-y-0.5', children: [
            jsxs('div', { className: 'flex flex-wrap items-center gap-1.5', children: [
              jsx(Pill, { children: typeLabel(a.type) }),
              a.plantName ? jsx('span', { className: 'text-[11.5px] font-medium', children: a.plantName }) : null,
              jsx('span', { className: 'text-[10px] text-(--ui-text-tertiary) ml-auto', children: fmtWhen(a.createdAt) || '—' }),
            ] }),
            jsx('p', { className: 'text-[11.5px] text-(--ui-text-secondary) leading-snug break-words', children: a.description }),
          ] }, a.id || a.createdAt + a.description)) })
        : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No care entries recorded yet.' }),
      actions.length > 10 ? jsx('p', { className: 'text-[10.5px] text-(--ui-text-tertiary)', children: 'Showing latest 10 of ' + actions.length + ' entries.' }) : null,
    ] }),

    jsxs('section', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3.5 space-y-2.5', children: [
      jsx(SectionTitle, { title: 'Open alerts', icon: 'bell', count: openAlerts.length }),
      openAlerts.length
        ? jsx('ul', { className: 'space-y-1.5', children: openAlerts.slice(0, 6).map((a) => jsxs('li', { className: 'flex items-start gap-2 rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-2', children: [
            jsx(StatusDot, { tone: severityTone(a.severity) }),
            jsxs('div', { className: 'min-w-0 flex-1', children: [
              jsx('p', { className: 'text-[11.5px] leading-snug', children: a.message }),
              jsxs('div', { className: 'flex flex-wrap items-center gap-1.5 pt-1', children: [
                a.severity ? jsx(Pill, { tone: severityTone(a.severity), children: a.severity }) : null,
                a.type ? jsx(Pill, { children: typeLabel(a.type) }) : null,
                jsx('span', { className: 'text-[10px] text-(--ui-text-tertiary)', children: fmtWhen(a.createdAt) }),
              ] }),
            ] }),
          ] }, a.id || a.message)) })
        : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'No open alerts — the grow is in range.' }),
      openAlerts.length > 6 ? jsx('p', { className: 'text-[10.5px] text-(--ui-text-tertiary)', children: 'Showing latest 6 of ' + openAlerts.length + ' open alerts.' }) : null,
    ] }),

    jsxs('div', { className: 'flex flex-wrap items-center gap-1.5', children: [
      webUrl ? jsx(WebAnchor, { href: webUrl + '/scanner', className: chipClass, children: ['Scan a plant in WebUI', jsx(Glyph, { name: 'external', className: 'h-3 w-3' })] }) : null,
      webUrl ? jsx(WebAnchor, { href: webUrl + '/plants', className: chipClass, children: ['Open plants in WebUI', jsx(Glyph, { name: 'external', className: 'h-3 w-3' })] }) : null,
    ] }),
    jsx(WebLinks, { webUrl }),
  ] });
}

// ------------------------------------------------------------ page

function Page({ ctx, mounted }) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  // Last time the /events socket delivered: read by the fallback REST timers.
  const socketSeenRef = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(null);
  // Several actions can be in flight at once: count them so the first to finish
  // does not clear the busy state of the others.
  const busyCount = useRef(0);
  const beginBusy = (key) => { busyCount.current += 1; setBusy(key); };
  const endBusy = () => { busyCount.current = Math.max(0, busyCount.current - 1); if (busyCount.current === 0) setBusy(null); };
  const [notice, setNotice] = useState(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [tab, setTab] = useState('overview');
  const [photo, setPhoto] = useState(null);
  const [focusTick, setFocusTick] = useState(0);
  const [confirmClear, setConfirmClear] = useState(null);
  const [modelState, setModelState] = useState({ data: null, loading: false, saving: false, error: null, message: null });
  const [scanState, setScanState] = useState({ data: null, starting: false, error: null, handoff: null });
  const { prefs, update, reset } = usePrefs();

  const load = useCallback(async (silent) => {
    if (!mounted()) return;
    if (!silent) setRefreshing(true);
    try {
      const data = await ctx.rest('/overview', { timeoutMs: 20000 });
      if (mounted() && data && typeof data === 'object') {
        setState({ data, error: null, loading: false });
      }
    } catch (err) {
      if (mounted()) {
        setState((prev) => ({ data: prev.data, error: err && err.message ? err.message : 'Request failed', loading: false }));
      }
    } finally {
      if (mounted()) setRefreshing(false);
    }
  }, [ctx, mounted]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    if (!prefs.autoRefresh) return undefined;
    const timer = setInterval(() => {
      if (Date.now() - socketSeenRef.current < 25000) return; // socket is current
      void load(true);
    }, prefs.autoRefresh * 1000);
    return () => clearInterval(timer);
  }, [load, prefs.autoRefresh]);

  useEffect(() => {
    const offBus = subscribeChanged(() => { void load(true); });
    const offUi = onUiRequest((kind) => {
      if (kind === 'journal') {
        setTab('overview');
        setFocusTick((t) => t + 1);
      } else if (kind === 'refresh') {
        void load(false);
      }
    });
    const pending = consumeUi();
    if (pending === 'journal') {
      setTab('overview');
      setFocusTick((t) => t + 1);
    } else if (pending === 'refresh') {
      void load(false);
    }
    return () => { offBus(); offUi(); };
  }, [load]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => { if (mounted()) setNotice(null); }, 5000);
    return () => clearTimeout(timer);
  }, [notice, mounted]);

  const loadModels = useCallback(async (silent) => {
    if (!mounted()) return;
    setModelState((s) => ({ ...s, loading: true, error: silent ? s.error : null }));
    try {
      const data = await ctx.rest('/ai/models', { timeoutMs: 25000 });
      if (!mounted()) return;
      if (data && data.success !== false) {
        setModelState((s) => ({ ...s, data, loading: false, error: null }));
      } else {
        setModelState((s) => ({ ...s, loading: false, error: (data && data.error) || 'Could not load AI models' }));
      }
    } catch (err) {
      if (mounted()) setModelState((s) => ({ ...s, loading: false, error: err && err.message ? err.message : 'Could not load AI models' }));
    }
  }, [ctx, mounted]);

  const saveModel = useCallback(async (updates) => {
    if (!updates || !Object.keys(updates).length) return;
    setModelState((s) => ({ ...s, saving: true, error: null, message: null }));
    try {
      const res = await ctx.rest('/ai/models', { method: 'POST', body: updates, timeoutMs: 20000 });
      if (!mounted()) return;
      if (!res || res.success === false) {
        const msg = errText(res, 'Model update failed');
        setModelState((s) => ({ ...s, saving: false, error: msg }));
        setNotice('Model switch failed: ' + msg);
        return;
      }
      const job = res.jobModels || {};
      const effRaw = res.effectiveVisionModel && res.effectiveVisionModel.model ? res.effectiveVisionModel.model : '';
      const eff = effRaw === '__hermes__' ? 'Hermes (this agent)' : effRaw;
      setModelState((s) => {
        const cur = s.data ? { ...s.data } : {};
        cur.current = { ...(cur.current || {}), visionModel: job.visionModel || '', chatModel: job.chatModel || '', agentModel: job.agentModel || (cur.current && cur.current.agentModel) || '' };
        cur.effectiveVisionModel = res.effectiveVisionModel || cur.effectiveVisionModel || { model: '', source: 'none' };
        return { ...s, saving: false, error: null, message: 'Saved' + (eff ? ' · ' + eff : ''), data: cur };
      });
      setNotice('Model saved' + (eff ? ' — plant analysis now uses ' + eff : '') + '. Takes effect on the next scan.');
      emitChanged();
      void loadModels(true);
    } catch (err) {
      const msg = err && err.message ? err.message : 'request failed';
      setModelState((s) => ({ ...s, saving: false, error: msg }));
      setNotice('Model switch failed: ' + msg);
    }
  }, [ctx, loadModels, mounted]);

  const refreshNow = useCallback(async () => {
    setNotice(null);
    // load() already refreshes this page — emitChipRefresh only tells the
    // sidebar chip to re-read its snapshot (emitChanged would re-fetch /overview
    // here a second time through this page's own subscription).
    await load(false);
    emitChipRefresh();
  }, [load]);

  // ---- CannaAI scan: background job in plugin_api -> full report -> Hermes chat
  const handoffScanReport = useCallback(async (job) => {
    if (!job || job.status !== 'done' || !job.jobId || !job.result) return;
    const result = job.result;
    if (result.agentAnalyze) {
      let alreadyDone = false;
      try { alreadyDone = window.localStorage.getItem(SCAN_SENT_KEY) === job.jobId; } catch { /* ignore */ }
      if (alreadyDone) {
        if (mounted()) setScanState((s) => ({ ...s, handoff: 'sent' }));
        return;
      }
      const photo = result.photo || {};
      const env = result.environment || {};
      const req = (result.report && result.report.requested) || {};
      const pack = result.analysisPack || (result.report && result.report.analysisPack) || {};
      const lines = [
        'Hermes scan captured fresh Spectron photo(s) for ' + ((result.plant && result.plant.name) || job.plantName || 'the tent') + ' (' + (job.camera || 'main') + ' view). You are the analysis model for this scan — analyze the photo yourself now with your current model.',
        'Do NOT call cannaai_scan or cannaai_analyze (they would re-run CannaAI\'s LM Studio model). Instead call vision_analyze directly on the captured image file(s), inspect the pixels yourself, and use read-only CannaAI sensor tools if helpful.',
        photo.chosen ? 'Chosen photo: ' + photo.chosen : null,
        photo.main || photo.sub ? 'Captured photos: main=' + (photo.main || 'none') + ' · sub=' + (photo.sub || 'none') : null,
        pack.overview && pack.overview.path ? 'Analysis pack overview (1568 px, already under the vision embed budget — no downscale): ' + pack.overview.path : null,
        (pack.available === false) ? 'Analysis pack unavailable (' + (pack.reason || 'unknown reason') + ') — analyze the chosen photo directly, and expect less node-level detail.' : null,
        (Array.isArray(pack.tiles) && pack.tiles.length) ? 'Analysis pack tiles (' + (pack.tiles.some(function (t) { return t.native === false; }) ? 'grid tiles, some downscaled to fit the budget' : 'native-resolution grid ' + ((pack.grid && pack.grid.cols) || '?') + 'x' + ((pack.grid && pack.grid.rows) || '?') + ', each under the embed budget') + '): ' + pack.tiles.map(function (t) { return t.path + ' [box ' + (t.box || []).join(',') + ']'; }).join(' · ') : null,
        (pack.underCanopy && pack.underCanopy.overview && pack.underCanopy.overview.path) ? 'Under-canopy overview: ' + pack.underCanopy.overview.path : null,
        (pack.exposure && pack.exposure.warning) ? 'Exposure warning (main): ' + pack.exposure.warning : null,
        (pack.underCanopy && pack.underCanopy.exposure && pack.underCanopy.exposure.warning) ? 'Exposure warning (under-canopy): ' + pack.underCanopy.exposure.warning : null,
        'Read the overview for the whole-canopy verdict. For anything at node level (pistils vs. pollen sacs, underside pests) call vision_analyze on the tile(s) covering that area — tiles are native resolution, so they keep full detail. Mention tile boxes when you report a node finding.',
        (env.temperatureF != null || env.humidity != null) ? 'Environment at capture: ' + (env.temperatureF != null ? env.temperatureF + ' °F' : 'temp n/a') + ' · ' + (env.humidity != null ? env.humidity + '% RH' : 'RH n/a') : null,
        req.leafSymptoms ? 'Grower-reported symptoms: ' + req.leafSymptoms : null,
        req.additionalNotes ? 'Additional notes: ' + req.additionalNotes : null,
        (result.imageUpload && result.imageUpload.success === false) ? 'Note: the fresh photo could not be attached to the plant record in CannaAI (' + (result.imageUpload.error || 'unknown error') + ') — say so if the grower expects the plant gallery to update.' : null,
        result.fullReportPath ? 'Scan context JSON: ' + result.fullReportPath : null,
        'Reply in chat with a detailed grower-style assessment: health verdict, visible issues, bud development for the stage, pest/disease signs, and what to watch. State limitations when the photo cannot show something.',
        (result.plant && result.plant.id)
          // JSON.stringify the ids: a quote or a newline in an id must not break the
          // quoting of this instruction or inject extra prompt lines.
          ? 'After your assessment, record it on the plant so CannaAI\'s timeline and health trend show this reading: call cannaai_record_verdict with plant_id ' + JSON.stringify(String(result.plant.id)) + ', health_score (0-100), diagnosis (your verdict), urgency, confidence, issues, recommendations and scan_id ' + JSON.stringify(String(job.jobId)) + '.'
          : null,
      ].filter(Boolean);
      const sid = host.state && host.state.activeSessionId ? host.state.activeSessionId.get() : null;
      if (!sid) {
        if (mounted()) setScanState((s) => ({ ...s, handoff: 'no-session' }));
        return;
      }
      if (!host.request) {
        if (mounted()) setScanState((s) => ({ ...s, handoff: 'failed:this host cannot submit prompts' }));
        return;
      }
      try {
        await host.request('prompt.submit', {
          session_id: sid,
          text: lines.join('\n'),
          display_kind: 'hidden',
          input_id: 'cannaai-hermes-' + job.jobId,
        });
        // Mark sent only once the submit actually went through, so a failure
        // can be retried instead of being remembered as delivered.
        try { window.localStorage.setItem(SCAN_SENT_KEY, job.jobId); } catch { /* ignore */ }
        if (mounted()) setScanState((s) => ({ ...s, handoff: 'sent' }));
      } catch (err) {
        if (mounted()) setScanState((s) => ({ ...s, handoff: 'failed:' + (err && err.message ? err.message : 'could not reach chat') }));
      }
      return;
    }
    let already = false;
    try { already = window.localStorage.getItem(SCAN_SENT_KEY) === job.jobId; } catch { /* ignore */ }
    if (already) {
      if (mounted()) setScanState((s) => ({ ...s, handoff: 'sent' }));
      return;
    }
    const summary = result.summary || {};
    const unstructured = Array.isArray(summary.issues) && summary.issues.some((i) => String(i).toLowerCase().includes('unstructured'));
    const plantName = (result.plant && result.plant.name) || job.plantName || 'tent';
    const lines = [
      'CannaAI scan completed for ' + plantName + ' (' + (job.camera || 'main') + ' view).',
      'Diagnosis: ' + (summary.diagnosis || (result.report && result.report.diagnosis) || 'analysis complete'),
      'Health score: ' + (summary.healthScore != null ? summary.healthScore + '/100' : 'n/a') +
        ' · severity: ' + (summary.severity || 'n/a') +
        ' · urgency: ' + (summary.urgency || 'n/a') +
        ' · confidence: ' + (summary.confidence != null ? summary.confidence : 'n/a'),
      'Model: ' + (result.model || summary.model || 'unknown') + (result.provider ? ' (' + result.provider + ')' : ''),
      'Photo attached to plant: ' + (result.photoAttachedToPlant && result.photoAttachedToPlant.success ? 'yes' : 'no') +
        ' · analysis saved in CannaAI: ' + (result.analysisSavedInCannaAI ? 'yes' : 'no'),
    ];
    if (unstructured) {
      lines.push('NOTE: The vision model replied in a format CannaAI could not parse ("Unstructured AI response"). This is a parser/format event, NOT a plant verdict. Do not treat the 0 score as health. Read the raw reply in the report, tell me what it actually says if possible, and recommend re-running the scan or switching the model.');
    }
    if (result.fullReportPath) {
      lines.push('Full structured report JSON: ' + result.fullReportPath);
      lines.push('Read that full report file and give me the complete breakdown and recommended next steps.');
    } else {
      lines.push('Full report JSON:', JSON.stringify(result.report || summary).slice(0, 14000));
    }
    const sid = host.state && host.state.activeSessionId ? host.state.activeSessionId.get() : null;
    if (!sid) {
      if (mounted()) setScanState((s) => ({ ...s, handoff: 'no-session' }));
      return;
    }
    if (!host.request) {
      if (mounted()) setScanState((s) => ({ ...s, handoff: 'failed:this host cannot submit prompts' }));
      return;
    }
    try {
      await host.request('prompt.submit', {
        session_id: sid,
        text: lines.join('\n'),
        display_kind: 'hidden',
        input_id: 'cannaai-' + job.jobId,
      });
      // Only a confirmed submit is remembered as sent (a failed one stays retryable).
      try { window.localStorage.setItem(SCAN_SENT_KEY, job.jobId); } catch { /* ignore */ }
      if (mounted()) setScanState((s) => ({ ...s, handoff: 'sent' }));
    } catch (err) {
      if (mounted()) setScanState((s) => ({ ...s, handoff: 'failed:' + (err && err.message ? err.message : 'could not reach chat') }));
    }
  }, [mounted]);

  const pollFailures = useRef(0);

  const applyScanStatus = useCallback((res, allowHandoff) => {
    if (!res || typeof res !== 'object' || !res.jobId) return;
    // A missive from a job this pane did not start (stale status, or a scan run
    // through a Hermes tool) must not overwrite the scan we are watching.
    let ownedJob = null;
    try { ownedJob = window.sessionStorage.getItem(SCAN_JOB_KEY); } catch { /* ignore */ }
    const owned = !!ownedJob && res.jobId === ownedJob;
    if (allowHandoff !== false && ownedJob && res.jobId !== ownedJob) return;
    setScanState((s) => ({
      ...s,
      data: res,
      starting: false,
      error: res.status === 'error' ? (res.error || 'Scan failed') : null,
    }));
    // Only a job this pane STARTED is handed to the chat; an observed job's
    // report is never submitted on the grower's behalf.
    if (res.status === 'done' && allowHandoff !== false && owned) void handoffScanReport(res);
    else if (res.status === 'error') setNotice('Scan failed: ' + (res.error || 'unknown error'));
  }, [handoffScanReport]);

  const pollScan = useCallback(async () => {
    try {
      const res = await ctx.rest('/scan/status', { timeoutMs: 15000 });
      if (!mounted()) return res;
      if (!res || typeof res !== 'object' || !res.jobId) {
        // A malformed reply is a failure, not a success: count it so polling
        // can give up instead of looping forever.
        pollFailures.current += 1;
        if (pollFailures.current >= 5) {
          pollFailures.current = 0;
          setScanState((s) => ({ ...s, data: null }));
          setNotice('Lost contact with scan status — check the plugin host, then refresh.');
        }
        return res;
      }
      pollFailures.current = 0;
      let ownedJob = null;
      try { ownedJob = window.sessionStorage.getItem(SCAN_JOB_KEY); } catch { /* ignore */ }
      if (ownedJob && res.jobId !== ownedJob) {
        // The server no longer reports the job we were watching: stop polling
        // instead of showing another job's progress as ours.
        setScanState((s) => ({ ...s, data: null }));
        setNotice('Lost contact with the running scan — the host reports a different job. Refresh to see the latest state.');
        return res;
      }
      applyScanStatus(res, true);
      return res;
    } catch (err) {
      pollFailures.current += 1;
      if (!mounted()) return null;
      setScanState((s) => ({ ...s, error: err && err.message ? err.message : 'Could not read scan status' }));
      if (pollFailures.current >= 5) {
        pollFailures.current = 0;
        setScanState((s) => ({ ...s, data: null }));
        setNotice('Lost contact with scan status — check the plugin host, then refresh.');
      }
      return null;
    }
  }, [applyScanStatus, ctx, mounted]);

  const startScan = useCallback(async (opts) => {
    if (!mounted()) return;
    const args = opts && typeof opts === 'object' ? opts : {};
    setScanState((s) => ({ ...s, starting: true, error: null, handoff: null }));
    setNotice(null);
    try {
      const res = await ctx.rest('/scan', { method: 'POST', body: args, timeoutMs: 20000 });
      if (!mounted()) return;
      if (res && res.alreadyRunning) {
        // A scan someone else started: show it, but do not claim ownership —
        // this pane must not submit its report to the chat as its own.
        setScanState((s) => ({ ...s, starting: false, error: null, data: { success: true, status: 'running', scanning: true, jobId: res.jobId, plantName: '', camera: args.camera || 'main', progress: 'Another scan is already running.' } }));
        setNotice(res.hint || 'A scan is already running — showing its progress. Start a new one when it finishes.');
        void pollScan();
        return;
      }
      if (!res || res.success === false) {
        const msg = errText(res, 'could not start scan');
        setScanState((s) => ({ ...s, starting: false, error: msg }));
        setNotice('Scan failed to start: ' + msg);
        return;
      }
      try { if (res.jobId) window.sessionStorage.setItem(SCAN_JOB_KEY, res.jobId); } catch { /* ignore */ }
      setScanState((s) => ({
        ...s,
        starting: false,
        error: null,
        handoff: null,
        data: { success: true, status: 'running', scanning: true, jobId: res.jobId, plantName: args.plantName || '', camera: args.camera || 'main', startedAt: new Date().toISOString(), progress: 'Starting the Spectron snapshot and vision analysis…' },
      }));
      setNotice('Scan started' + (args.plantName ? ' for ' + args.plantName : '') + ' (' + ((args.camera || 'main') === 'sub' ? 'under-canopy' : 'canopy') + '). This takes 1–6 minutes.');
      void pollScan();
    } catch (err) {
      if (!mounted()) return;
      const msg = err && err.message ? err.message : 'request failed';
      setScanState((s) => ({ ...s, starting: false, error: msg }));
      setNotice('Scan failed to start: ' + msg);
    }
  }, [ctx, mounted, pollScan]);

  // Scan one specific plant straight from its card: the plant bar's dropdown is
  // no longer the only way to name a plant.
  const scanPlantFromCard = useCallback(async (plant) => {
    if (!plant || !plant.name) return;
    beginBusy('scan:' + plant.id);
    try {
      await startScan({ plantName: plant.name, camera: 'main' });
    } finally {
      endBusy();
    }
  }, [startScan]);

  const scanRunning = !!(scanState.data && (scanState.data.status === 'running' || scanState.data.scanning));

  useEffect(() => {
    void (async () => {
      try {
        const res = await ctx.rest('/scan/status', { timeoutMs: 15000 });
        if (!mounted() || !res || typeof res !== 'object' || !res.jobId) return;
        if (res.status === 'done' && res.jobId) {
          let owned = false;
          try { owned = window.sessionStorage.getItem(SCAN_JOB_KEY) === res.jobId; } catch { /* ignore */ }
          setScanState((s) => ({ ...s, data: res, error: res.status === 'error' ? (res.error || null) : null }));
          if (owned) void handoffScanReport(res);
          else {
            try { if (!window.localStorage.getItem(SCAN_SENT_KEY)) window.localStorage.setItem(SCAN_SENT_KEY, res.jobId); } catch { /* ignore */ }
          }
        } else {
          applyScanStatus(res, false);
        }
      } catch { /* scan status is optional */ }
    })();
  }, [applyScanStatus, ctx, handoffScanReport, mounted]);

  useEffect(() => {
    if (!scanRunning) return undefined;
    const timer = setInterval(() => {
      if (Date.now() - socketSeenRef.current < 8000) return; // socket pushes scan state
      void pollScan();
    }, 3000);
    return () => clearInterval(timer);
  }, [pollScan, scanRunning]);

  // Push channel: the plugin's /events WebSocket sends an overview snapshot and
  // scan-state changes as they happen. socketSeenRef (declared with the state
  // hooks above) lets the REST timers skip their tick while the socket delivers,
  // so a quiet socket degrades to the old polling.
  useEffect(() => {
    if (!ctx || typeof ctx.socket !== 'function') return undefined;
    let dispose = null;
    try {
      dispose = ctx.socket('/events', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        socketSeenRef.current = Date.now();
        if (msg.type === 'overview' && msg.data) {
          setState({ data: msg.data, error: null, loading: false });
        } else if (msg.type === 'scan' && msg.data) {
          applyScanStatus(msg.data, false);
        }
      });
    } catch { return undefined; }
    return () => { try { if (dispose) dispose(); } catch { /* ignore */ } };
  }, [ctx, applyScanStatus]);

  useEffect(() => {
    void loadModels(false);
  }, [loadModels]);

  const requestClear = useCallback((scope) => {
    setNotice(null);
    setConfirmClear(scope === 'open' ? 'open' : 'all');
  }, []);

  const clearAlerts = useCallback(async (scope) => {
    setConfirmClear(null);
    setClearing(true);
    setNotice(null);
    try {
      const res = await ctx.rest('/alerts/clear', { method: 'POST', body: { scope }, timeoutMs: 20000 });
      if (!mounted()) return;
      if (res && res.success === false) {
        setNotice('Clear failed: ' + errText(res, 'unknown error'));
      } else {
        const n = res && typeof res.deleted === 'number' ? res.deleted : 0;
        setNotice('Cleared ' + n + ' alert' + (n === 1 ? '' : 's') + '.');
        emitChanged();
      }
      await load(true);
    } catch (err) {
      setNotice('Clear failed: ' + (err && err.message ? err.message : 'request failed'));
    } finally {
      if (mounted()) setClearing(false);
    }
  }, [ctx, load, mounted]);

  const runAction = useCallback(async (path, options, okMessage) => {
    const key = options && options.key ? options.key : null;
    setNotice(null);
    if (key) beginBusy(key);
    try {
      const res = await ctx.rest(path, { method: (options && options.method) || 'POST', body: options && options.body, timeoutMs: 20000 });
      if (!mounted()) return res;
      if (res && res.success === false) {
        setNotice(((options && options.failPrefix) || 'Action failed') + ': ' + errText(res, 'unknown error'));
        return res;
      }
      if (okMessage) setNotice(typeof okMessage === 'function' ? okMessage(res) : okMessage);
      emitChanged();
      await load(true);
      return res;
    } catch (err) {
      setNotice(((options && options.failPrefix) || 'Action failed') + ': ' + (err && err.message ? err.message : 'request failed'));
      return null;
    } finally {
      if (mounted() && key) endBusy();
    }
  }, [ctx, load, mounted]);

  const ackAlert = useCallback((alert) => {
    if (!alert || !alert.id) return;
    void runAction('/alerts/' + encodeURIComponent(alert.id) + '/acknowledge', { key: 'ack:' + alert.id, body: { acknowledged: true }, failPrefix: 'Acknowledge failed' }, 'Alert acknowledged.');
  }, [runAction]);

  const muteType = useCallback((type) => {
    if (!type) return;
    const current = prefs.mutedAlertTypes || [];
    if (current.includes(type)) {
      update({ mutedAlertTypes: current.filter((t) => t !== type) });
      setNotice('Unmuted ' + typeLabel(type) + ' notifications.');
    } else {
      update({ mutedAlertTypes: [...current, type] });
      setNotice('Muted ' + typeLabel(type) + ' notifications. Alerts stay visible; unmute here or in Options.');
    }
  }, [prefs.mutedAlertTypes, update]);

  const completeTask = useCallback((task) => {
    if (!task || !task.id) return;
    void runAction('/tasks/' + encodeURIComponent(task.id) + '/complete', { key: 'task:' + task.id, body: {}, failPrefix: 'Complete task failed' }, 'Task completed.');
  }, [runAction]);

  const addTask = useCallback(async (title) => {
    const res = await runAction('/tasks', { key: 'addtask', body: { title }, failPrefix: 'Add task failed' }, 'Task added.');
    return !!(res && res.success !== false);
  }, [runAction]);

  const logJournal = useCallback(async (payload) => {
    const res = await runAction('/journal', { key: 'journal', body: payload, failPrefix: 'Journal entry failed' }, 'Journal entry saved.');
    return !!(res && res.success !== false);
  }, [runAction]);

  const quickLog = useCallback((plant, type) => {
    if (!plant || !plant.id) return;
    const verb = type === 'watering' ? 'Watered ' : type === 'feeding' ? 'Fed ' : 'Observed ';
    void runAction('/journal', {
      key: 'log:' + plant.id,
      body: { plantId: plant.id, type, description: verb + plant.name },
      failPrefix: 'Journal entry failed',
    }, (type === 'watering' ? 'Watering' : type === 'feeding' ? 'Feeding' : 'Observation') + ' logged for ' + plant.name + '.');
  }, [runAction]);

  const data = state.data;
  const unreachable = data && data.reachable === false;
  const stale = data && (data.stale || unreachable);
  const statusTone = state.error || unreachable ? 'bad' : !data ? 'neutral' : stale ? 'warn' : 'ok';
  const statusLabel = state.error ? 'Gateway error' : !data ? 'Connecting…' : unreachable ? 'CannaAI unreachable' : data.stale ? 'Cached snapshot' : 'CannaAI online';
  const alerts = data && Array.isArray(data.alerts) ? data.alerts : [];
  const mutedTypes = prefs.mutedAlertTypes || [];
  const openCount = alerts.filter((a) => !a.acknowledged).length;
  const totalAlerts = alerts.length;
  const alertTypes = Array.from(new Set([...alerts.map((a) => a.type).filter(Boolean), ...mutedTypes]));

  return jsxs('main', { className: 'h-full overflow-auto p-5 ' + (prefs.compact ? 'space-y-3' : 'space-y-4') + ' text-sm text-(--ui-text-primary)', children: [
    jsxs('div', {
      className: 'rounded-xl border p-4 space-y-3',
      style: { ...accentBorder, background: 'color-mix(in srgb, var(--ui-accent) 6%, var(--ui-bg-card))' },
      children: [
        jsxs('div', { className: 'flex flex-wrap items-center justify-between gap-3', children: [
          jsxs('div', { className: 'flex items-center gap-3 min-w-0', children: [
            jsx('span', {
              className: 'grid h-10 w-10 shrink-0 place-items-center rounded-xl border text-(--ui-accent)',
              style: { ...accentTint, ...accentBorder },
              children: jsx(Glyph, { name: 'leaf', className: 'h-5 w-5' }),
            }),
            jsxs('div', { className: 'min-w-0', children: [
              jsx('h1', { className: 'text-xl font-semibold leading-tight', children: 'CannaAI' }),
              jsxs('p', { className: 'flex flex-wrap items-center gap-2 text-[11.5px] text-(--ui-text-secondary)', children: [
                jsx(StatusDot, { tone: statusTone }),
                jsx('span', { children: statusLabel }),
                data && data.url ? jsx('span', { className: 'text-(--ui-text-tertiary)', children: '· ' + data.url }) : null,
                data && data.fetchedAt ? jsx('span', { className: 'text-(--ui-text-tertiary)', children: '· updated ' + fmtWhen(data.fetchedAt) }) : null,
              ] }),
            ] }),
          ] }),
          jsxs('div', { className: 'flex flex-wrap items-center gap-2', children: [
            jsxs('div', { className: 'flex items-center gap-1 rounded-lg border border-(--ui-stroke-tertiary) p-0.5', role: 'tablist', 'aria-label': 'CannaAI view', children: [
              { id: 'overview', label: 'Overview' },
              { id: 'reports', label: 'Health' },
            ].map((t) => jsx('button', {
              type: 'button',
              key: t.id,
              role: 'tab',
              'aria-selected': tab === t.id,
              'aria-controls': 'cannaai-tabpanel-' + t.id,
              tabIndex: tab === t.id ? 0 : -1,
              onClick: () => setTab(t.id),
              onKeyDown: (event) => {
                const ids = ['overview', 'reports'];
                const idx = ids.indexOf(tab);
                let next = null;
                if (event.key === 'ArrowRight') next = ids[(idx + 1) % ids.length];
                else if (event.key === 'ArrowLeft') next = ids[(idx - 1 + ids.length) % ids.length];
                else if (event.key === 'Home') next = ids[0];
                else if (event.key === 'End') next = ids[ids.length - 1];
                if (!next) return;
                event.preventDefault();
                setTab(next);
                const el = event.currentTarget && event.currentTarget.parentElement
                  ? event.currentTarget.parentElement.querySelectorAll('[role="tab"]')
                  : null;
                if (el) {
                  const target = Array.prototype.find.call(el, (node) => node.getAttribute('aria-selected') === 'true');
                  if (target && target.focus) target.focus();
                }
              },
              className: 'rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ' + (tab === t.id ? 'text-(--ui-accent)' : 'text-(--ui-text-tertiary) hover:text-(--ui-text-primary)'),
              style: tab === t.id ? accentTint : undefined,
              children: t.label,
            })) }),
            jsxs('button', {
              type: 'button',
              disabled: scanRunning || scanState.starting || !data,
              title: 'Take a fresh Spectron photo, run CannaAI analysis, and send the full report to Hermes chat',
              onClick: () => {
                const plants = (data && Array.isArray(data.plants) ? data.plants : []).filter((p) => p.active !== false);
                const plant = prefs.scanPlantName && plants.some((p) => p.name === prefs.scanPlantName)
                  ? prefs.scanPlantName
                  : (plants[0] ? plants[0].name : '');
                void startScan({ plantName: plant, camera: prefs.scanCamera === 'sub' ? 'sub' : 'main' });
              },
              className: 'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold text-(--ui-accent) transition-colors disabled:opacity-50',
              style: accentTint,
              children: [
                jsx(Glyph, { name: 'camera', className: 'h-3.5 w-3.5' }),
                scanRunning ? 'Scanning…' : scanState.starting ? 'Starting…' : 'Scan',
              ],
            }),
            jsxs('button', {
              type: 'button',
              onClick: () => void refreshNow(),
              disabled: refreshing,
              className: 'inline-flex items-center gap-1.5 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1.5 text-[12px] font-medium text-(--ui-text-secondary) transition-colors hover:text-(--ui-text-primary) disabled:opacity-60',
              children: [
                jsx(Glyph, { name: 'refresh', className: 'h-3.5 w-3.5' }),
                refreshing ? 'Refreshing…' : 'Refresh',
              ],
            }),
            totalAlerts ? jsxs('button', {
              type: 'button',
              disabled: clearing || !data,
              onClick: () => requestClear('all'),
              className: 'inline-flex items-center gap-1.5 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1.5 text-[12px] font-medium text-(--ui-text-secondary) transition-colors hover:text-(--ui-text-primary) disabled:opacity-50',
              children: [
                jsx(Glyph, { name: 'trash', className: 'h-3.5 w-3.5' }),
                clearing ? 'Clearing…' : 'Clear alerts' + (openCount ? ' (' + openCount + ')' : ''),
              ],
            }) : null,
            modelState.data ? (() => {
              const md = modelState.data;
              const explicit = (md.current && md.current.visionModel) || '';
              const effId = (md.effectiveVisionModel && md.effectiveVisionModel.model) || '';
              const models = Array.isArray(md.models) ? md.models.filter((m) => {
                const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
                return caps.includes('vision') || caps.includes('image-analysis');
              }) : [];
              const opts = effId && !models.some((m) => m.id === effId) ? [{ id: effId, name: effId }, ...models] : models;
              return jsx('select', {
                value: explicit,
                disabled: modelState.saving,
                title: 'Switch the plant analysis model' + (effId ? ' — current: ' + (effId === '__hermes__' ? 'Hermes (this agent)' : effId) : ''),
                'aria-label': 'Switch plant analysis model',
                onChange: (e) => { void saveModel({ visionModel: e.target.value }); },
                className: 'max-w-[170px] rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2 py-1.5 text-[11.5px] text-(--ui-text-secondary) outline-none focus:border-(--ui-accent) disabled:opacity-50',
                children: [
                  jsx('option', { value: '', children: 'Model: Auto' + (effId ? ' · ' + effId : '') }, 'hdr-auto'),
                  ...opts.map((m) => jsx('option', { value: m.id, children: m.name && m.name !== m.id ? m.name : m.id }, m.id)),
                ],
              });
            })() : null,
            jsxs('button', {
              type: 'button',
              'aria-expanded': optionsOpen,
              onClick: () => setOptionsOpen((v) => !v),
              className: 'inline-flex items-center gap-1.5 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1.5 text-[12px] font-medium transition-colors',
              style: optionsOpen ? { ...accentTint, color: 'var(--ui-accent)' } : { color: 'var(--ui-text-secondary)' },
              children: [
                jsx(Glyph, { name: 'sliders', className: 'h-3.5 w-3.5' }),
                'Options',
                jsx(Glyph, { name: 'chevron', className: 'h-3 w-3 transition-transform ' + (optionsOpen ? 'rotate-90' : '') }),
              ],
            }),
            data && data.webUrl ? jsx(WebAnchor, {
              href: data.webUrl,
              className: 'inline-flex items-center gap-1 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) px-2.5 py-1.5 text-[12px] font-medium text-(--ui-text-secondary) transition-colors hover:text-(--ui-text-primary)',
              children: ['WebUI', jsx(Glyph, { name: 'external', className: 'h-3.5 w-3.5' })],
            }) : null,
          ] }),
        ] }),
        stale ? jsxs('p', {
          className: 'flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px]',
          style: { borderColor: 'color-mix(in srgb, #fbbf24 35%, var(--ui-stroke-tertiary))', color: '#fcd34d', background: 'color-mix(in srgb, #fbbf24 8%, transparent)' },
          role: 'status',
          children: [
            'Showing cached snapshot from ' + (fmtWhen(data.fetchedAt) || 'earlier'),
            data.staleReason ? ' · ' + data.staleReason : '',
            unreachable ? ' · CannaAI did not answer the last refresh'
              + (Array.isArray(data.errorHints) && data.errorHints.length ? ' — ' + data.errorHints[0] : '') : '',
          ],
        }) : null,
      ],
    }),

    optionsOpen ? jsx(OptionsPanel, { prefs, update, reset, alertTypes, modelState, ctx, onLoadModels: () => { void loadModels(false); }, onSaveModel: saveModel }) : null,

    confirmClear ? jsxs('div', {
      className: 'rounded-xl border p-3.5 space-y-2',
      style: { borderColor: 'color-mix(in srgb, #fbbf24 40%, var(--ui-stroke-tertiary))', background: 'color-mix(in srgb, #fbbf24 6%, transparent)' },
      role: 'alertdialog',
      'aria-label': 'Confirm clearing alerts',
      tabIndex: -1,
      onKeyDown: (event) => { if (event.key === 'Escape') { event.preventDefault(); setConfirmClear(null); } },
      children: [
        jsx('p', { className: 'text-[12.5px] font-medium', children: 'Clear ' + (confirmClear === 'open' ? 'open alerts' : 'all alerts') + '?' }),
        jsx('p', { className: 'text-[11.5px] text-(--ui-text-secondary)', children: 'This removes them from CannaAI and cannot be undone.' }),
        jsxs('div', { className: 'flex flex-wrap items-center gap-2', children: [
          jsxs('button', {
            type: 'button',
            disabled: clearing,
            onClick: () => { void clearAlerts(confirmClear); },
            className: 'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium text-red-300 disabled:opacity-50',
            style: { borderColor: 'color-mix(in srgb, #f87171 40%, var(--ui-stroke-tertiary))' },
            children: [jsx(Glyph, { name: 'trash', className: 'h-3.5 w-3.5' }), clearing ? 'Clearing…' : 'Yes, clear ' + (confirmClear === 'open' ? 'open' : 'all')],
          }),
          jsx('button', {
            type: 'button',
            disabled: clearing,
            onClick: () => setConfirmClear(null),
            className: 'rounded-lg border border-(--ui-stroke-tertiary) px-2.5 py-1.5 text-[11.5px] font-medium text-(--ui-text-secondary) hover:text-(--ui-text-primary) disabled:opacity-50',
            children: 'Cancel',
          }),
        ] }),
      ],
    }) : null,

    state.error && data
      ? jsxs('div', {
          className: 'flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-[11.5px]',
          style: { borderColor: 'color-mix(in srgb, #fbbf24 40%, var(--ui-stroke-tertiary))', background: 'color-mix(in srgb, #fbbf24 6%, transparent)' },
          role: 'status',
          children: [
            jsx('span', { className: 'text-(--ui-text-secondary) break-words', children: 'Last refresh failed: ' + state.error }),
            jsx(Button, { type: 'button', variant: 'outline', size: 'sm', onClick: () => void load(false), children: 'Retry' }),
          ],
        })
      : null,

    state.error && !data
      ? jsxs('div', { className: 'rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-4 space-y-2', children: [
          jsx('p', { className: 'font-medium', children: 'Could not reach the CannaAI sidebar service' }),
          jsx('p', { className: 'text-xs text-(--ui-text-secondary) break-words', children: state.error }),
          jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: /404|not found/i.test(String(state.error || ''))
            ? 'Hermes has not mounted this plugin\'s dashboard routes yet — restart Hermes Desktop so the new backend route is loaded.'
            : 'The plugin backend did not answer. If CannaAI itself is down or slow this clears on Retry; if it says 404 the dashboard route is not mounted yet and Hermes Desktop needs a restart.' }),
          jsx(Button, { type: 'button', variant: 'outline', size: 'sm', onClick: () => void load(false), children: 'Retry' }),
        ] })
      : null,

    !data && !state.error
      ? jsxs('div', { className: 'space-y-3', 'aria-busy': 'true', children: [
          jsx('div', { className: 'h-20 rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) animate-pulse' }),
          jsx('div', { className: 'h-40 rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) animate-pulse' }),
          jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: 'Loading CannaAI snapshot…' }),
        ] })
      : null,

    data && tab === 'reports'
      ? jsx('div', { id: 'cannaai-tabpanel-reports', role: 'tabpanel', 'aria-label': 'Health', children: jsx(HealthReportsTab, { data, webUrl: data.webUrl, prefs, update, scanState, onStartScan: startScan }) })
      : null,

    data && tab === 'overview'
      ? jsx('div', { id: 'cannaai-tabpanel-overview', role: 'tabpanel', 'aria-label': 'Overview', children: jsx(Overview, {
          data,
          prefs,
          webUrl: data.webUrl,
          clearing,
          busy,
          notice,
          onClear: requestClear,
          onAck: ackAlert,
          onMute: muteType,
          onCompleteTask: completeTask,
          onAddTask: addTask,
          onLogJournal: logJournal,
          onQuickLog: quickLog,
          onOpenPhoto: setPhoto,
          onScanPlant: scanPlantFromCard,
          focusTick,
        }) })
      : null,

    photo
      ? jsx(Lightbox, {
          photo,
          onClose: () => setPhoto(null),
          // Grid of the latest Hermes scan pack, if any: overlays tile boundaries.
          pack: (scanState && scanState.data
            && ((scanState.data.result && scanState.data.result.analysisPack) || scanState.data.analysisPack)) || null,
        })
      : null,
  ] });
}

// ------------------------------------------------------------ plugin entry

export default {
  id: ID,
  name: 'CannaAI',
  defaultEnabled: true,
  register(ctx) {
    let disposed = false;
    // One stable closure for the plugin's lifetime: callbacks depend on it, and
    // a per-render arrow would change identity on every host re-render, which
    // re-fires the load/subscribe/poll effects and restarts both intervals.
    const mounted = () => !disposed;
    OPEN_EXTERNAL = (url) => (ctx && ctx.os && typeof ctx.os.openExternal === 'function'
      ? ctx.os.openExternal(url)
      : Promise.resolve(false));
    function ScopedPage() {
      const connection = ctx.source || 'local';
      return jsx(Page, { ctx, mounted, connection }, connection);
    }
    function ScopedChip() {
      return jsx(StatusChip, { ctx, mounted });
    }
    ctx.onDispose(() => { disposed = true; });

    // Sidebar nav row with a live open-alert badge (label re-registered when
    // the count changes).
    let navDispose = null;
    let lastNavLabel = '';
    const setNavCount = (count) => {
      if (disposed) return;
      const label = count > 0 ? 'CannaAI (' + count + ')' : 'CannaAI';
      if (label === lastNavLabel) return;
      lastNavLabel = label;
      if (navDispose) {
        try { navDispose(); } catch { /* ignore */ }
      }
      navDispose = ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label, codicon: 'dashboard' } });
    };
    setNavCount(0);

    // Always-on monitor: nav badge + new-critical desktop notifications +
    // live refresh when a CannaAI Hermes tool completes.
    let seenCritical = null;
    let tickBusy = false;
    const tick = async () => {
      if (disposed || tickBusy) return;
      tickBusy = true;
      try {
        const data = await ctx.rest('/overview', { timeoutMs: 15000 });
        if (disposed || !data || !Array.isArray(data.alerts)) return;
        const prefs = loadPrefs();
        const muted = prefs.mutedAlertTypes || [];
        const open = data.alerts.filter((a) => !a.acknowledged);
        setNavCount(open.length);
        const criticals = open.filter((a) => isCriticalSeverity(a.severity) && a.id);
        if (seenCritical === null) {
          seenCritical = new Set(criticals.map((a) => a.id));
        } else {
          const fresh = criticals.filter((a) => !seenCritical.has(a.id));
          fresh.forEach((a) => {
            seenCritical.add(a.id);
            if (prefs.notifyCritical && !isMuted(a, muted)) {
              host.notify({ kind: 'error', message: 'CannaAI critical alert: ' + a.message });
            }
          });
        }
      } catch { /* monitor is best-effort */ } finally {
        tickBusy = false;
      }
    };
    void tick();
    const tickTimer = setInterval(() => { void tick(); }, 30000);
    const offChanged = subscribeChanged(() => { void tick(); });
    const offTool = ctx.onEvent('tool.complete', (event) => {
      const name = String((event && event.payload && event.payload.name) || (event && event.name) || '');
      if (name.startsWith('cannaai')) {
        void tick();
        emitChanged();
      }
    });
    ctx.onDispose(() => {
      clearInterval(tickTimer);
      offChanged();
      if (typeof offTool === 'function') offTool();
      if (navDispose) {
        try { navDispose(); } catch { /* ignore */ }
      }
    });

    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => jsx(ScopedPage, {}) },
      { id: 'statusbar', area: 'statusBar.right', render: () => jsx(ScopedChip, {}) },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: {
          id: 'cannaai-system.open',
          label: 'Open CannaAI',
          keywords: ['cannaai', 'grow', 'tent', 'plants', 'cannabis', 'alerts', 'sensors'],
          run: () => host.navigate(PATH),
        },
      },
      {
        id: 'clear-open-alerts',
        area: PALETTE_AREA,
        data: {
          id: 'cannaai-system.clear-open-alerts',
          label: 'Clear CannaAI open alerts',
          keywords: ['cannaai', 'alerts', 'clear', 'acknowledge', 'grow'],
          run: async () => {
            try {
              const res = await ctx.rest('/alerts/clear', { method: 'POST', body: { scope: 'open' }, timeoutMs: 20000 });
              if (res && res.success !== false) {
                const n = typeof res.deleted === 'number' ? res.deleted : 0;
                host.notify({ kind: 'success', message: 'Cleared ' + n + ' open CannaAI alert' + (n === 1 ? '' : 's') + '.' });
                emitChanged();
              } else {
                host.notify({ kind: 'error', message: 'Could not clear alerts: ' + errText(res, 'unknown error') });
              }
            } catch (err) {
              host.notify({ kind: 'error', message: 'Could not clear alerts: ' + (err && err.message ? err.message : 'request failed') });
            }
          },
        },
      },
      {
        id: 'log-journal',
        area: PALETTE_AREA,
        data: {
          id: 'cannaai-system.log-journal',
          label: 'Log grow journal entry (CannaAI)',
          keywords: ['cannaai', 'journal', 'log', 'watering', 'feeding', 'grow'],
          run: () => {
            host.navigate(PATH);
            requestUi('journal');
          },
        },
      },
      {
        id: 'refresh',
        area: PALETTE_AREA,
        data: {
          id: 'cannaai-system.refresh',
          label: 'Refresh CannaAI snapshot',
          keywords: ['cannaai', 'refresh', 'reload', 'grow'],
          run: () => {
            emitChanged();
            requestUi('refresh');
            host.notify({ kind: 'info', message: 'Refreshing CannaAI snapshot…' });
          },
        },
      },
    ]);
  },
};
