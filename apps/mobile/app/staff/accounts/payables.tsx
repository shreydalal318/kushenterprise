import { useState } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AGEING_BUCKETS, PAYMENT_MODE_LABEL, tallyDate, type PaymentMode } from '@kush/core';
import { ageText, BillCard, NoAccountsAccess, owedText, WebsiteNote } from '@/components/accounts/purchases/common';
import { Amount, EmptyCard, Failed, ListShell, Muted, SearchBox } from '@/components/sales/common';
import { Card, H2, Loading, P, Row, Screen } from '@/components/ui';
import { useCan } from '@/lib/auth';
import { rupees } from '@/lib/format';
import { C } from '@/lib/theme';
import { trpc } from '@/lib/trpc';

/**
 * "Who we owe": every supplier we owe money to, overdue first and in red, with how old the bills are.
 * Tap a supplier for its pending bills (opening bills from Tally included) and recent payments.
 * Read-only: bills and payments are entered on the website.
 */
export default function WhoWeOwe() {
  const { supplierId } = useLocalSearchParams<{ supplierId?: string }>();
  const can = useCan();
  if (!can('VIEW_ACCOUNTS')) return <Screen><Stack.Screen options={{ title: 'Who we owe' }} /><NoAccountsAccess what="what we owe suppliers" /></Screen>;
  return supplierId ? <SupplierOwed supplierId={supplierId} /> : <OwedList />;
}

function OwedList() {
  const q = trpc.accounts.payables.summary.useQuery();
  const [search, setSearch] = useState('');
  const [pulling, setPulling] = useState(false);
  const term = search.trim().toLowerCase();
  const rows = (q.data?.rows ?? []).filter((r) => !term || `${r.name} ${r.code}`.toLowerCase().includes(term));
  const t = q.data?.totals;
  const title = <Stack.Screen options={{ title: 'Who we owe' }} />;
  return (
    <ListShell top={<SearchBox value={search} onChange={setSearch} placeholder="Search supplier" />}>
      {title}
      {q.error && !q.data ? <Failed padded error={q.error} busy={q.isFetching} onRetry={() => void q.refetch()} /> : !q.data ? <Loading /> : (
        <FlatList data={rows} keyExtractor={(r) => r.supplierId} contentContainerStyle={{ padding: 12, paddingTop: 4, gap: 10 }} keyboardShouldPersistTaps="handled"
          refreshing={pulling} onRefresh={() => { setPulling(true); void q.refetch().finally(() => setPulling(false)); }}
          ListHeaderComponent={t ? (
            <Card>
              <Amount k="We owe suppliers" v={rupees(t.outstanding)} strong />
              {t.overdue > 0 && <Amount k="Overdue (past the due date)" v={rupees(t.overdue)} tone="danger" />}
              {t.onAccount > 0 && <Amount k="Paid in advance (on account)" v={rupees(t.onAccount)} />}
              {!!ageText(t.ageing) && <Muted>{ageText(t.ageing)}</Muted>}
              <WebsiteNote />
            </Card>
          ) : undefined}
          ListEmptyComponent={<EmptyCard icon={term ? 'search-outline' : 'checkmark-done-circle-outline'} title={term ? `No supplier matches “${search.trim()}”` : 'We owe nothing'} hint={term ? undefined : 'Every supplier bill is paid.'} />}
          renderItem={({ item: r }) => (
            <Pressable accessibilityRole="button" accessibilityLabel={`${r.name}, ${owedText(r.outstanding)}`} onPress={() => router.push(`/staff/accounts/payables?supplierId=${r.supplierId}`)} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
              <Card style={r.overdue > 0 ? { borderColor: C.danger } : undefined}>
                <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <View style={{ flex: 1 }}><P style={{ fontWeight: '700', color: C.navy }}>{r.name}</P><Muted>{`${r.bills} bill(s) pending · ${r.paymentTermsDays} days’ credit`}</Muted></View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={{ fontSize: 17, fontWeight: '700', color: r.outstanding < 0 ? C.ok : C.ink }}>{r.outstanding < 0 ? rupees(-r.outstanding) : rupees(r.outstanding)}</Text>
                    {r.outstanding < 0 && <Muted style={{ fontSize: 13 }}>paid in advance</Muted>}
                  </View>
                  <Ionicons name="chevron-forward" size={20} color={C.muted} style={{ alignSelf: 'center' }} />
                </Row>
                {r.overdue > 0 && <Text style={{ fontSize: 15, color: C.danger, fontWeight: '700' }}>{`${rupees(r.overdue)} overdue (up to ${r.maxOverdueDays} days)`}</Text>}
                {!!ageText(r.ageing) && <Muted>{ageText(r.ageing)}</Muted>}
                {r.onAccount > 0 && <Muted>{`${rupees(r.onAccount)} paid in advance, not yet set against a bill`}</Muted>}
              </Card>
            </Pressable>
          )} />
      )}
    </ListShell>
  );
}

function SupplierOwed({ supplierId }: { supplierId: string }) {
  const q = trpc.accounts.payables.supplier.useQuery({ supplierId });
  const payments = trpc.accounts.supplierPayments.list.useQuery({ supplierId, limit: 10 });
  const [pulling, setPulling] = useState(false);
  const refresh = () => { setPulling(true); void Promise.all([q.refetch(), payments.refetch()]).finally(() => setPulling(false)); };
  if (!q.data) return q.error
    ? <Screen><Stack.Screen options={{ title: 'Supplier' }} /><Failed error={q.error} busy={q.isFetching} onRetry={() => void q.refetch()} /></Screen>
    : <><Stack.Screen options={{ title: 'Supplier' }} /><Loading /></>;
  const d = q.data;
  return (
    <ListShell>
      <Stack.Screen options={{ title: d.supplier.name }} />
      <FlatList data={d.pendingBills} keyExtractor={(b) => b.id} contentContainerStyle={{ padding: 12, gap: 10 }} refreshing={pulling} onRefresh={refresh}
        ListHeaderComponent={
          <View style={{ gap: 10 }}>
            <Card>
              <Amount k="We owe" v={owedText(d.outstanding)} strong tone={d.outstanding < 0 ? 'ok' : undefined} />
              {d.overdue > 0 && <Amount k="Overdue" v={rupees(d.overdue)} tone="danger" />}
              {d.onAccount > 0 && <Amount k="Paid in advance (on account)" v={rupees(d.onAccount)} />}
              {AGEING_BUCKETS.some((b) => d.ageing[b] > 0) && <Muted>{ageText(d.ageing)}</Muted>}
              <Muted>{`${d.supplier.paymentTermsDays} days’ credit${d.supplier.mobile ? ` · ${d.supplier.mobile}` : ''}`}</Muted>
            </Card>
            <H2>{d.pendingBills.length ? `Pending bills (${d.pendingBills.length})` : 'Pending bills'}</H2>
          </View>
        }
        ListEmptyComponent={<EmptyCard icon="checkmark-done-circle-outline" title="No pending bills" hint="Every bill from this supplier is paid." />}
        renderItem={({ item: b }) => <BillCard showSupplier={false} b={{ ...b, total: b.opening, due: b.pending }} />}
        ListFooterComponent={
          <View style={{ gap: 10, marginTop: 6 }}>
            {d.unapplied.length > 0 && (
              <Card>
                <H2>Paid in advance</H2>
                {d.unapplied.map((p) => <Amount key={p.id} k={`${p.number} · ${tallyDate(p.date)}`} v={rupees(p.left)} />)}
                <Muted>Not yet set against a bill.</Muted>
              </Card>
            )}
            <H2>Recent payments</H2>
            {payments.error && !payments.data ? <Failed error={payments.error} busy={payments.isFetching} onRetry={() => void payments.refetch()} />
              : !payments.data ? <Loading />
                : payments.data.length === 0 ? <EmptyCard icon="wallet-outline" title="No payments yet" />
                  : payments.data.map((p) => (
                    <Card key={p.id}>
                      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <View style={{ flex: 1 }}><P style={{ fontWeight: '700' }}>{tallyDate(p.date)}</P><Muted>{`${PAYMENT_MODE_LABEL[p.mode as PaymentMode] ?? p.mode}${p.reference ? ` · ${p.reference}` : ''} · from ${p.paidFrom.name}`}</Muted></View>
                        <Text style={{ fontSize: 17, fontWeight: '700', color: C.ink }}>{rupees(p.amount)}</Text>
                      </Row>
                      {p.bills.length > 0 && <Muted>{`For bill ${p.bills.map((b) => b.billNo).join(', ')}`}</Muted>}
                      {p.onAccount > 0 && <Text style={{ fontSize: 15, color: C.warn, fontWeight: '600' }}>{`${rupees(p.onAccount)} kept on account`}</Text>}
                    </Card>
                  ))}
            <WebsiteNote />
          </View>
        } />
    </ListShell>
  );
}
