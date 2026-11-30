import { router } from 'expo-router';
import { Action, type Icon } from '@/components/admin/bits';
import { OwnerOnly } from '@/components/admin/settings-bits';
import { Card, Screen } from '@/components/ui';

/** The same sections as the website's Settings, in the same order. */
const SECTIONS: { to: string; title: string; icon: Icon }[] = [
  { to: 'company', title: 'Company', icon: 'business-outline' },
  { to: 'bank', title: 'Bank & UPI', icon: 'card-outline' },
  { to: 'numbering', title: 'Numbering', icon: 'list-outline' },
  { to: 'documents', title: 'Terms', icon: 'document-text-outline' },
  { to: 'masters', title: 'GST & units', icon: 'calculator-outline' },
  { to: 'categories', title: 'Categories', icon: 'folder-outline' },
  { to: 'inventory', title: 'Stock alerts', icon: 'layers-outline' },
  { to: 'notifications', title: 'Notifications', icon: 'notifications-outline' },
  { to: 'integrations', title: 'Tally & e-filing', icon: 'swap-horizontal-outline' },
];

/** Settings (owner only): company profile, numbering and the defaults used on invoices, POs and the apps. */
export default function SettingsHome() {
  return (
    <OwnerOnly title="Settings">
      <Screen>
        <Card style={{ paddingVertical: 4, gap: 0 }}>
          {SECTIONS.map((s) => <Action key={s.to} icon={s.icon} title={s.title} onPress={() => router.push(`/staff/settings/${s.to}` as never)} />)}
        </Card>
      </Screen>
    </OwnerOnly>
  );
}
