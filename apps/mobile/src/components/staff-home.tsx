import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { formatDate, istDateString } from '@kush/core';
import { Grid, Stat } from '@/components/admin/bits';
import { DeliveryCard } from '@/components/deliveries';
import { Done } from '@/components/done';
import { StaffStatusBadge, SurgeryChip } from '@/components/status';
import { Alert, Button, Card, H2, Loading, P, Small } from '@/components/ui';
import { useAuth, useCan } from '@/lib/auth';
import { errorText } from '@/lib/format';
import { C } from '@/lib/theme';
import { trpc } from '@/lib/trpc';

type Icon = keyof typeof Ionicons.glyphMap;
const greeting = () => { const h = Number(new Date().toLocaleString('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' })); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

/** One line with a count; tapping it opens the list behind the number. */
function Line({ icon, label, value, warn, onPress }: { icon: Icon; label: string; value: string | number; warn?: boolean; onPress?: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} disabled={!onPress} onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, opacity: pressed ? 0.6 : 1 })}>
      <Ionicons name={icon} size={20} color={warn ? C.warn : C.teal700} />
      <Text style={{ flex: 1, fontSize: 16, color: C.ink }}>{label}</Text>
      <Text style={{ fontSize: 18, fontWeight: '700', color: warn ? C.warn : C.navy }}>{value}</Text>
      {!!onPress && <Ionicons name="chevron-forward" size={16} color={C.muted} />}
    </Pressable>
  );
}

/**
 * Every staff member's first screen. What I have to deliver comes first: orders out with me (address,
 * call, Mark delivered) and orders given to me that haven't gone out yet. Then, for those who see orders,
 * today's orders, what is waiting, surgeries coming up; and stock for everyone.
 */
export function StaffHome() {
  const { me } = useAuth();
  const can = useCan();
  const seesOrders = can('VIEW_ORDERS');
  const store = can('MANAGE_STOCK');
  const home = trpc.analytics.home.useQuery(undefined, { refetchInterval: 2 * 60_000 });
  const out = trpc.deliveries.mine.useQuery(undefined, { refetchInterval: 60_000 });
  const [pulling, setPulling] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const refresh = () => { setPulling(true); void Promise.all([home.refetch(), out.refetch()]).finally(() => setPulling(false)); };

  const s = home.data?.staff;
  const outIds = new Set((out.data ?? []).map((d) => d.orderId));
  const coming = (s?.myOrders ?? []).filter((o) => !outIds.has(o.id));
  const toDeliver = (out.data?.length ?? 0) + coming.length;
  const error = home.error ?? out.error;
  const o = s?.orders;
  const toOrders = () => router.push('/staff/orders');

  return (
    <View style={{ flex: 1, backgroundColor: C.canvas }}>
      <Done message={done} onShown={() => setDone(null)} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} />}>
        <View>
          <Text style={{ fontSize: 22, fontWeight: '700', color: C.navy }}>{`${greeting()}${me?.name ? `, ${me.name.split(' ')[0]}` : ''}`}</Text>
          <Small>{formatDate(istDateString())}</Small>
        </View>
        {!!error && <Alert>{errorText(error)}</Alert>}
        {!!error && <Button variant="secondary" title="Try again" onPress={refresh} />}

        {/* What I have to deliver: always on top. */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="bicycle" size={22} color={C.teal700} />
          <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '700', color: C.navy, flex: 1 }}>My deliveries</Text>
          {toDeliver > 0 && <View style={{ minWidth: 26, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: C.teal700 }}><Text style={{ color: C.white, fontWeight: '700', textAlign: 'center' }}>{toDeliver}</Text></View>}
        </View>
        {!out.data || !s ? (!error && <Loading />) : toDeliver === 0 ? (
          <Card style={{ alignItems: 'center', paddingVertical: 20 }}>
            <Ionicons name="checkmark-circle-outline" size={32} color={C.teal700} />
            <P style={{ fontWeight: '700' }}>Nothing to deliver</P>
          </Card>
        ) : (
          <>
            {out.data.length > 0 && <Small style={{ fontWeight: '700', color: C.ink }}>Out for delivery ({out.data.length})</Small>}
            {out.data.map((d) => <DeliveryCard key={d.dispatchId} d={d} onDelivered={setDone} />)}
            {coming.length > 0 && (
              <Card style={{ gap: 0 }}>
                <H2>Assigned to me ({coming.length})</H2>
                {coming.map((x) => (
                  <Pressable key={x.id} accessibilityRole="button" accessibilityLabel={`Order ${x.number}, ${x.customer}`} disabled={!seesOrders} onPress={() => router.push(`/staff/order/${x.id}`)}
                    style={({ pressed }) => ({ gap: 4, paddingVertical: 10, borderTopWidth: 1, borderTopColor: C.line, opacity: pressed ? 0.6 : 1 })}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                      <P style={{ flex: 1, fontWeight: '700' }} numberOfLines={1}>{x.customer}</P>
                      <StaffStatusBadge status={x.status} />
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <SurgeryChip date={x.surgeryDate} />
                      <Small>{x.number} · {x.units} item{x.units === 1 ? '' : 's'}</Small>
                    </View>
                  </Pressable>
                ))}
              </Card>
            )}
          </>
        )}

        {seesOrders && !!o && !!s && (
          <>
            <Grid>
              <Stat label="Orders today" value={String(o.today)} onPress={toOrders} />
              <Stat label="To invoice" value={String(s.toInvoice)} onPress={toOrders} />
              <Stat label="To dispatch" value={String(s.toDispatch)} onPress={toOrders} />
              <Stat label="On the way" value={String(o.onTheWay)} onPress={() => router.push('/staff/deliveries')} />
            </Grid>
            {(o.notAssigned > 0 || o.onHold > 0) && (
              <Card style={{ gap: 0 }}>
                {o.notAssigned > 0 && <Line icon="person-add-outline" label="Not assigned" value={o.notAssigned} warn onPress={toOrders} />}
                {o.onHold > 0 && <Line icon="pause-circle-outline" label="On hold" value={o.onHold} onPress={toOrders} />}
              </Card>
            )}
            {o.surgerySoon.length > 0 && (
              <Card style={{ gap: 0 }}>
                <H2>Surgery soon</H2>
                {o.surgerySoon.slice(0, 5).map((x) => (
                  <Pressable key={x.id} accessibilityRole="button" accessibilityLabel={`Order ${x.number}, ${x.customer}`} onPress={() => router.push(`/staff/order/${x.id}`)}
                    style={({ pressed }) => ({ gap: 4, paddingVertical: 10, borderTopWidth: 1, borderTopColor: C.line, opacity: pressed ? 0.6 : 1 })}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                      <P style={{ flex: 1, fontWeight: '700' }} numberOfLines={1}>{x.customer}</P>
                      <StaffStatusBadge status={x.status} />
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <SurgeryChip date={x.surgeryDate} />
                      <Small>{x.number}{x.assignedTo ? ` · ${x.assignedTo}` : ' · not assigned'}</Small>
                    </View>
                  </Pressable>
                ))}
                {o.surgerySoon.length > 5 && <Line icon="list-outline" label="See all in Orders" value={o.surgerySoon.length} onPress={toOrders} />}
              </Card>
            )}
          </>
        )}

        {!!s && (
          <Card style={{ gap: 0 }}>
            <H2>Stock</H2>
            <Line icon="trending-down-outline" label="Low stock" value={s.lowCount} warn={s.lowCount > 0} onPress={() => router.push(store ? '/staff/stock-reports/low' : '/staff/stock')} />
            <Line icon="close-circle-outline" label="Out of stock" value={s.outCount} warn={s.outCount > 0} onPress={() => router.push(store ? '/staff/stock-reports/low' : '/staff/stock')} />
            <Line icon="time-outline" label="Expiring soon" value={s.expiringUnits} onPress={store ? () => router.push('/staff/stock-reports/expiring') : undefined} />
            <Line icon="grid-outline" label="Power grid" value="" onPress={() => router.push('/staff/stock-reports/powers')} />
            {s.expiredUnits > 0 && <Alert tone="danger">{`${s.expiredUnits} expired`}</Alert>}
          </Card>
        )}
      </ScrollView>
    </View>
  );
}
