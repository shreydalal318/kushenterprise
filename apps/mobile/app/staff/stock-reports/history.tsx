import { router, Stack } from 'expo-router';
import { Card, H2, Screen } from '@/components/ui';
import { NoAccess } from '@/components/inventory/common';
import { VariantSearch } from '@/components/inventory/variant-search';
import { useCan } from '@/lib/auth';

/** Find the power or size whose stock history you want to see. */
export default function History() {
  const can = useCan();
  if (!can('MANAGE_STOCK')) return <NoAccess title="Stock history">You can’t see stock history.</NoAccess>;
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Stock history' }} />
      <Card>
        <H2>Item</H2>
        <VariantSearch action="History" onPick={(v) => router.push(`/staff/stock-reports/ledger/${v.variantId}`)} />
      </Card>
    </Screen>
  );
}
