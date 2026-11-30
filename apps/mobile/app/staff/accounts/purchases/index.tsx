import { useState } from 'react';
import { FlatList, ScrollView } from 'react-native';
import { Stack } from 'expo-router';
import { BillCard, NoAccountsAccess, WebsiteNote } from '@/components/accounts/purchases/common';
import { EmptyCard, Failed, ListShell, Muted, SearchBox, useDebounced } from '@/components/sales/common';
import { Chip, Loading, Row, Screen } from '@/components/ui';
import { useCan } from '@/lib/auth';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';

const FILTERS = [['DUE', 'To pay'], ['OVERDUE', 'Overdue'], ['PAID', 'Paid'], ['ALL', 'All']] as const;
type Filter = (typeof FILTERS)[number][0];

/** "Bills from suppliers": what each bill was, when it is due and what is left to pay. Read-only. */
export default function SupplierBills() {
  const can = useCan();
  const allowed = can('VIEW_ACCOUNTS') || can('MANAGE_ACCOUNTS');
  const [filter, setFilter] = useState<Filter>('DUE');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const [pulling, setPulling] = useState(false);
  const list = trpc.accounts.purchaseBills.list.useQuery({ payment: filter === 'ALL' ? undefined : filter, q: q || undefined }, { enabled: allowed });
  const title = <Stack.Screen options={{ title: 'Bills from suppliers' }} />;
  if (!allowed) return <Screen>{title}<NoAccountsAccess what="supplier bills" /></Screen>;
  const rows = list.data ?? [];
  const toPay = rows.reduce((t, b) => t + b.due, 0);
  return (
    <ListShell top={<>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}><Row>{FILTERS.map(([k, l]) => <Chip key={k} role="tab" label={l} selected={filter === k} onPress={() => setFilter(k)} />)}</Row></ScrollView>
      <SearchBox value={search} onChange={setSearch} placeholder="Search supplier or bill no." />
    </>}>
      {title}
      {list.error && !list.data ? <Failed padded error={list.error} busy={list.isFetching} onRetry={() => void list.refetch()} /> : !list.data ? <Loading /> : (
        <FlatList data={rows} keyExtractor={(b) => b.id} contentContainerStyle={{ padding: 12, paddingTop: 4, gap: 10 }} keyboardShouldPersistTaps="handled"
          refreshing={pulling} onRefresh={() => { setPulling(true); void list.refetch().finally(() => setPulling(false)); }}
          ListHeaderComponent={rows.length > 0 && toPay > 0 ? <Muted>{`${rows.length} bill(s) · ${rupees(toPay)} still to pay`}</Muted> : undefined}
          ListEmptyComponent={<EmptyCard icon={q ? 'search-outline' : 'receipt-outline'} title={q ? `Nothing matches “${q}”` : filter === 'DUE' ? 'Nothing to pay' : 'No bills here'} hint={!q && filter === 'DUE' ? 'Every supplier bill is paid.' : undefined} />}
          ListFooterComponent={<WebsiteNote />}
          renderItem={({ item }) => <BillCard b={item} />} />
      )}
    </ListShell>
  );
}
