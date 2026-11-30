import { router, Stack } from 'expo-router';
import { Screen } from '@/components/ui';
import { NavRow, SectionTitle } from '@/components/inventory/common';
import { useAuth, useCan } from '@/lib/auth';
import { trpc } from '@/lib/trpc';

/** The website's stock pages in one list (apps/web/components/stock/stock-tabs.tsx), with the same permissions. */
export default function StockReports() {
  const { me } = useAuth();
  const can = useCan();
  const store = can('MANAGE_STOCK');
  const owner = me?.role === 'OWNER';
  // Counts so the list says where to look first.
  const low = trpc.inventory.lowStock.useQuery({ includeNeverStocked: false }, { enabled: store });
  const expiring = trpc.inventory.expiring.useQuery(undefined, { enabled: store });
  const expired = expiring.data?.rows.filter((r) => r.bucket === 'Expired').length ?? 0;
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Stock reports' }} />
      <NavRow icon="layers-outline" label="Stock" onPress={() => router.push('/staff/stock')} />
      <NavRow icon="grid-outline" label="Power grid" onPress={() => router.push('/staff/stock-reports/powers')} />
      {store && (
        <>
          <SectionTitle>Alerts</SectionTitle>
          <NavRow icon="trending-down-outline" label="Low stock" count={low.data?.length} tone="warn" onPress={() => router.push('/staff/stock-reports/low')} />
          <NavRow icon="hourglass-outline" label="Expiring" count={expiring.data?.rows.length} tone={expired ? 'danger' : 'warn'} onPress={() => router.push('/staff/stock-reports/expiring')} />
        </>
      )}
      <SectionTitle>Movements</SectionTitle>
      {store && <NavRow icon="download-outline" label="Receive goods" onPress={() => router.push('/staff/receive')} />}
      <NavRow icon="document-text-outline" label="Receipts" onPress={() => router.push('/staff/stock-reports/receipts')} />
      {store && <NavRow icon="create-outline" label="Adjustments" onPress={() => router.push('/staff/stock-reports/adjustments')} />}
      {store && <NavRow icon="return-up-back-outline" label="Returns" onPress={() => router.push('/staff/stock-reports/returns')} />}
      {store && <NavRow icon="time-outline" label="Stock history" onPress={() => router.push('/staff/stock-reports/history')} />}
      {owner && (
        <>
          <SectionTitle>Value</SectionTitle>
          <NavRow icon="cash-outline" label="Stock value" onPress={() => router.push('/staff/stock-reports/value')} />
        </>
      )}
    </Screen>
  );
}
