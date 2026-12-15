import React, { useEffect, useState } from 'react';
import { Palette, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
export type SidebarAccent = 'emerald' | 'lime' | 'cyan' | 'amber' | 'violet';

export interface SidebarPrefs {
  accent: SidebarAccent;
  compactNav: boolean;
  showBadges: boolean;
  showFooterDetails: boolean;
  showClock: boolean;
  showQuickActions: boolean;
}

export const DEFAULT_SIDEBAR_PREFS: SidebarPrefs = {
  accent: 'emerald',
  compactNav: false,
  showBadges: true,
  showFooterDetails: true,
  showClock: true,
  showQuickActions: true,
};

const STORAGE_KEY = 'cannaai-sidebar-prefs';

export const SIDEBAR_ACCENTS: Array<{ id: SidebarAccent; label: string; swatch: string }> = [
  { id: 'emerald', label: 'Emerald', swatch: '#34d399' },
  { id: 'lime', label: 'Lime', swatch: '#a3e635' },
  { id: 'cyan', label: 'Cyan', swatch: '#22d3ee' },
  { id: 'amber', label: 'Amber', swatch: '#fbbf24' },
  { id: 'violet', label: 'Violet', swatch: '#a78bfa' },
];

function readStoredPrefs(): SidebarPrefs {
  if (typeof window === 'undefined') return DEFAULT_SIDEBAR_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SIDEBAR_PREFS;
    const parsed = JSON.parse(raw) as Partial<SidebarPrefs>;
    return {
      ...DEFAULT_SIDEBAR_PREFS,
      ...parsed,
      accent: SIDEBAR_ACCENTS.some((a) => a.id === parsed.accent)
        ? (parsed.accent as SidebarAccent)
        : DEFAULT_SIDEBAR_PREFS.accent,
    };
  } catch {
    return DEFAULT_SIDEBAR_PREFS;
  }
}

export function useSidebarPrefs() {
  const [prefs, setPrefs] = useState<SidebarPrefs>(readStoredPrefs);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Storage can be unavailable in private mode; prefs still work in-session.
    }
  }, [prefs]);

  const update = <K extends keyof SidebarPrefs>(key: K, value: SidebarPrefs[K]) =>
    setPrefs((prev) => ({ ...prev, [key]: value }));

  const reset = () => setPrefs(DEFAULT_SIDEBAR_PREFS);

  return { prefs, update, reset };
}

interface SidebarOptionsProps {
  prefs: SidebarPrefs;
  onUpdate: <K extends keyof SidebarPrefs>(key: K, value: SidebarPrefs[K]) => void;
  onReset: () => void;
  onClose: () => void;
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="flex w-full items-start justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-white/[0.05]"
    >
      <span className="min-w-0">
        <span className="block text-[12px] font-semibold text-white/85">{label}</span>
        <span className="block text-[10.5px] leading-snug text-white/40">{description}</span>
      </span>
      <span
        className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full border transition-colors ${
          checked
            ? 'border-[hsl(var(--primary)/0.6)] bg-[hsl(var(--primary)/0.35)]'
            : 'border-white/10 bg-white/[0.06]'
        }`}
      >
        <span
          className={`absolute top-0.5 h-3.5 w-3.5 rounded-full transition-all ${
            checked ? 'left-[18px] bg-[hsl(var(--primary))]' : 'left-0.5 bg-white/50'
          }`}
        />
      </span>
    </button>
  );
}

export function SidebarOptions({ prefs, onUpdate, onReset, onClose }: SidebarOptionsProps) {
  return (
    <div className="glass max-h-[360px] overflow-y-auto rounded-2xl p-3" data-testid="sidebar-options">
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-3.5 w-3.5 text-[hsl(var(--primary))]" />
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-white/70">Sidebar options</p>
        </div>
        <button
          type="button"
          aria-label="Close sidebar options"
          onClick={onClose}
          className="rounded-lg p-1 text-white/40 hover:bg-white/[0.06] hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mb-3">
        <p className="mb-1.5 flex items-center gap-1.5 px-2.5 text-[10px] font-bold uppercase tracking-[0.18em] text-emerald-200/40">
          <Palette className="h-3 w-3" /> Accent
        </p>
        <div className="flex items-center gap-2 px-2.5">
          {SIDEBAR_ACCENTS.map((accent) => {
            const selected = prefs.accent === accent.id;
            return (
              <button
                key={accent.id}
                type="button"
                aria-label={`Accent ${accent.label}`}
                aria-pressed={selected}
                title={accent.label}
                onClick={() => onUpdate('accent', accent.id)}
                className={`grid h-7 w-7 place-items-center rounded-full border transition-transform ${
                  selected ? 'scale-110 border-white/70' : 'border-white/10 hover:scale-105'
                }`}
                style={{ backgroundColor: `${accent.swatch}33` }}
              >
                <span className="h-3 w-3 rounded-full" style={{ backgroundColor: accent.swatch }} />
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-0.5">
        <ToggleRow
          label="Compact navigation"
          description="Tighter spacing in the sidebar links"
          checked={prefs.compactNav}
          onChange={(value) => onUpdate('compactNav', value)}
        />
        <ToggleRow
          label="Quick actions"
          description="Shortcut buttons above the status card"
          checked={prefs.showQuickActions}
          onChange={(value) => onUpdate('showQuickActions', value)}
        />
        <ToggleRow
          label="Live clock"
          description="Local time and date in the sidebar"
          checked={prefs.showClock}
          onChange={(value) => onUpdate('showClock', value)}
        />
        <ToggleRow
          label="Status details"
          description="Subtitle text under the online indicator"
          checked={prefs.showFooterDetails}
          onChange={(value) => onUpdate('showFooterDetails', value)}
        />
        <ToggleRow
          label="AI badges"
          description="Show the AI pill on Plant Analysis"
          checked={prefs.showBadges}
          onChange={(value) => onUpdate('showBadges', value)}
        />
      </div>

      <button
        type="button"
        onClick={onReset}
        className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 px-2 py-1.5 text-[11px] font-semibold text-white/50 transition-colors hover:bg-white/[0.06] hover:text-white"
      >
        <RotateCcw className="h-3 w-3" /> Reset to defaults
      </button>
    </div>
  );
}

export function SidebarClock() {  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const date = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

  return (
    <div className="glass flex items-center justify-between rounded-2xl px-3.5 py-2.5" data-testid="sidebar-clock">
      <div>
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-emerald-200/40">Local time</p>
        <p className="text-[15px] font-semibold tabular-nums text-white/90">{time}</p>
      </div>
      <p className="text-[11px] font-medium text-white/45">{date}</p>
    </div>
  );
}
