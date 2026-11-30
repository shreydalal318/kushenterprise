import { useState } from 'react';
import { Check } from '@/components/admin/bits';
import { SaveBar, useForm, WithSettings, type Settings } from '@/components/admin/settings-bits';
import { Alert, Card, H2, Screen } from '@/components/ui';
import { trpc } from '@/lib/trpc';
import { Done } from '@/components/done';

const CHANNELS = [
  ['inApp', 'In-app'],
  ['push', 'Phone notifications'],
  ['sms', 'SMS'],
  ['whatsapp', 'WhatsApp'],
  ['email', 'Email'],
] as const;

export default function NotificationSettings() {
  return <WithSettings title="Notifications">{(s) => <NotificationsForm s={s} />}</WithSettings>;
}

/** Which ways we send messages, and for which events (website: Settings → Notifications). */
function NotificationsForm({ s }: { s: Settings }) {
  const utils = trpc.useUtils();
  const [flash, setFlash] = useState<string | null>(null);
  const f = useForm(s.notificationConfig);
  const save = trpc.settings.updateNotifications.useMutation({ onSuccess: (d) => { utils.settings.get.setData(undefined, d); f.saved(); setFlash('Notification settings saved ✓'); } });
  const v = f.v;
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => { setFlash(null); f.set(k, x); };
  return (
    <Screen footer={<SaveBar error={save.error} saving={save.isPending} dirty={f.dirty} onSave={() => save.mutate(v)} />}>
      <Done message={flash} onShown={() => setFlash(null)} />
      <Card style={{ gap: 0 }}>
        <H2>Channels</H2>
        {CHANNELS.map(([k, label]) => <Check key={k} label={label} value={v.channels[k]} onChange={(x) => set('channels', { ...v.channels, [k]: x })} />)}
      </Card>
      <Card style={{ gap: 0 }}>
        <H2>Events</H2>
        <Check label="Order updates to customers" value={v.orderStatusToCustomer} onChange={(x) => set('orderStatusToCustomer', x)} />
        <Check label="Low stock to owner" value={v.lowStockToOwner} onChange={(x) => set('lowStockToOwner', x)} />
        <Check label="Expiry to owner" value={v.expiryToOwner} onChange={(x) => set('expiryToOwner', x)} />
      </Card>
    </Screen>
  );
}
