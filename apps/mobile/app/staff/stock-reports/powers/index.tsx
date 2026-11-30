import { useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/components/ui';
import { EmptyCard, Failed, LoadingScreen, Note, SearchBox, TapCard, Title } from '@/components/inventory/common';
import { C } from '@/lib/theme';
import { trpc } from '@/lib/trpc';

/** Lens models with how many powers are empty or low; tap one for its power grid (web: Stock → Power grid). */
export default function PowerModels() {
  const q = trpc.inventory.overview.useQuery(undefined);
  const [search, setSearch] = useState('');
  if (!q.data) return q.error ? <Screen><Title title="Power grid" /><Failed error={q.error} busy={q.isFetching} onRetry={() => void q.refetch()} /></Screen> : <LoadingScreen title="Power grid" />;
  const term = search.trim().toLowerCase();
  const lenses = q.data.filter((r) => r.isLens && (!term || `${r.name} ${r.code}`.toLowerCase().includes(term)));
  return (
    <Screen>
      <Title title="Power grid" />
      <Note>Each lens model with its powers. Red = none left, orange = low.</Note>
      <SearchBox value={search} onChange={setSearch} placeholder="Search lens model" />
      {!lenses.length && <EmptyCard icon="eye-outline" title={term ? `No lens model matches “${search.trim()}”` : 'No lenses yet'} hint={term ? undefined : 'Lens products added on the website show up here.'} />}
      {lenses.map((r) => (
        <TapCard key={r.productId} label={`${r.name}: ${r.qty} in stock, ${r.outCount} powers none left, ${r.lowCount} low`} onPress={() => router.push(`/staff/stock-reports/powers/${r.productId}`)}>
          <Text style={{ fontSize: 16, fontWeight: '700', color: C.ink }} numberOfLines={2}>{r.name}</Text>
          <Note>{r.code} · {r.qty} in stock · {r.variantsInStock} of {r.variantCount} powers</Note>
          {(r.outCount > 0 || r.lowCount > 0 || r.expiringCount > 0) && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              {r.outCount > 0 && <Text style={{ color: C.danger, fontWeight: '700' }}>{r.outCount} none left</Text>}
              {r.lowCount > 0 && <Text style={{ color: C.warn, fontWeight: '700' }}>{r.lowCount} low</Text>}
              {r.expiringCount > 0 && <Text style={{ color: C.warn }}>{r.expiringCount} expiring soon</Text>}
            </View>
          )}
        </TapCard>
      ))}
    </Screen>
  );
}
