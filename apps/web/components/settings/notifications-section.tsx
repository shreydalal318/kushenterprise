'use client';
import { Checkbox } from '@/components/ui/field';
import { trpc } from '@/lib/trpc';
import { SectionForm, useFormState } from './section-form';
import type { Settings } from './types';

const CHANNELS = [
  ['inApp', 'In-app'],
  ['push', 'Push'],
  ['sms', 'SMS'],
  ['whatsapp', 'WhatsApp'],
  ['email', 'Email'],
] as const;

export function NotificationsSection({ s }: { s: Settings }) {
  const utils = trpc.useUtils();
  const f = useFormState(s.notificationConfig);
  const save = trpc.settings.updateNotifications.useMutation({ onSuccess: (d) => { utils.settings.get.setData(undefined, d); f.setDirty(false); } });
  const v = f.values!;
  return (
    <SectionForm title="Notifications"
      onSubmit={() => save.mutate(v)} saving={save.isPending} saved={save.isSuccess} dirty={f.dirty} error={save.error}>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Channels</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {CHANNELS.map(([k, label]) => (
            <Checkbox key={k} label={label} checked={v.channels[k]} onChange={(e) => f.set('channels', { ...v.channels, [k]: e.target.checked })} />
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Events</legend>
        <Checkbox label="Order status to customers" checked={v.orderStatusToCustomer} onChange={(e) => f.set('orderStatusToCustomer', e.target.checked)} />
        <Checkbox label="Low stock alerts" checked={v.lowStockToOwner} onChange={(e) => f.set('lowStockToOwner', e.target.checked)} />
        <Checkbox label="Expiry alerts" checked={v.expiryToOwner} onChange={(e) => f.set('expiryToOwner', e.target.checked)} />
      </fieldset>
    </SectionForm>
  );
}
