import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Volume2, Smartphone, Mail, Server } from 'lucide-react';
import SettingToggle from './SettingToggle';
import { SettingsCard, SettingRow } from './SettingsPrimitives';
import { useSettingsStore } from '../store';
import { apiUrl } from '../../../lib/api';

interface Preference {
  id: string;
  type: string;
  emailEnabled: boolean;
  smsEnabled: boolean;
  pushEnabled: boolean;
  webhookEnabled: boolean;
  inAppEnabled: boolean;
  minSeverity?: string | null;
}

const CHANNELS: Array<{ key: keyof Preference; label: string }> = [
  { key: 'emailEnabled', label: 'Email' },
  { key: 'pushEnabled', label: 'Push' },
  { key: 'inAppEnabled', label: 'In-app' },
  { key: 'smsEnabled', label: 'SMS' },
  { key: 'webhookEnabled', label: 'Webhook' },
];

const humanize = (t: string) => t.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const NotificationSettings: React.FC = () => {
  const { settings, updateSettings } = useSettingsStore();
  const notifications = settings?.notifications;
  const updateNotificationSettings = (updates: Partial<NonNullable<typeof notifications>>) => {
    if (notifications) updateSettings({ notifications: { ...notifications, ...updates } });
  };

  const channels = [
    {
      icon: Bell,
      title: 'Enable Notifications',
      description: 'Receive system alerts and updates',
      checked: notifications?.enabled ?? true,
      onChange: (enabled: boolean) => updateNotificationSettings({ enabled }),
    },
    {
      icon: Volume2,
      title: 'Sound Notifications',
      description: 'Play sound for important alerts',
      checked: notifications?.sound ?? false,
      onChange: (sound: boolean) => updateNotificationSettings({ sound }),
    },
    {
      icon: Smartphone,
      title: 'Desktop Notifications',
      description: 'Show desktop notifications',
      checked: notifications?.desktop ?? true,
      onChange: (desktop: boolean) => updateNotificationSettings({ desktop }),
    },
    {
      icon: Mail,
      title: 'Email Notifications',
      description: 'Receive alerts via email',
      checked: notifications?.email ?? false,
      onChange: (email: boolean) => updateNotificationSettings({ email }),
    },
  ];

  const [preferences, setPreferences] = useState<Preference[]>([]);
  const [prefError, setPrefError] = useState<string | null>(null);

  const loadPreferences = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/notifications/preferences'));
      const payload = await res.json().catch(() => ({}));
      const list = Array.isArray(payload.data) ? payload.data : Array.isArray(payload) ? payload : [];
      setPreferences(list);
      setPrefError(null);
    } catch {
      setPrefError('Could not load server notification preferences.');
    }
  }, []);

  useEffect(() => { void loadPreferences(); }, [loadPreferences]);

  const updatePreference = async (pref: Preference, key: keyof Preference, value: boolean) => {
    setPreferences((prev) => prev.map((p) => (p.id === pref.id ? { ...p, [key]: value } : p)));
    const res = await fetch(apiUrl(`/notifications/preferences/${pref.id}`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [key]: value }),
    }).catch(() => null);
    if (!res || !res.ok) {
      setPrefError('A preference change could not be saved to the server.');
      void loadPreferences();
    }
  };

  return (
    <div className="space-y-4">
      <SettingsCard
        icon={Bell}
        title="Notifications"
        subtitle="Configure how and when you receive notifications from CannaAI Pro"
      >
        <div className="space-y-3">
          {channels.map((c) => (
            <SettingRow
              key={c.title}
              icon={c.icon}
              title={c.title}
              description={c.description}
              control={<SettingToggle label={c.title} checked={c.checked} onCheckedChange={c.onChange} />}
            />
          ))}
        </div>
      </SettingsCard>

      <SettingsCard
        icon={Server}
        title="Server notification rules"
        subtitle="Channel rules the backend applies per event type"
      >
        <div className="space-y-4">
          {prefError && <p className="text-sm text-yellow-300">{prefError}</p>}
          {preferences.length === 0 && !prefError && (
            <p className="text-sm text-slate-400">No server preference rules found.</p>
          )}
          {preferences.map((pref) => (
            <div key={pref.id} className="rounded-lg border border-slate-700 p-3">
              <div className="flex items-center justify-between">
                <p className="font-medium text-slate-100">{humanize(pref.type)}</p>
                {pref.minSeverity && <span className="text-xs text-slate-400">min severity: {pref.minSeverity}</span>}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-3">
                {CHANNELS.map(({ key, label }) => (
                  <SettingRow
                    key={key}
                    title={label}
                    description=""
                    control={
                      <SettingToggle
                        label={`${pref.type} ${label}`}
                        checked={Boolean(pref[key])}
                        onCheckedChange={(v) => void updatePreference(pref, key, v)}
                      />
                    }
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </SettingsCard>
    </div>
  );
};

export default NotificationSettings;
