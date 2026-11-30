import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { useCan } from '@/lib/auth';
import { C } from '@/lib/theme';
import { trpc } from '@/lib/trpc';
import { ACCOUNTS_HUB, BigNumber, money, versus } from './parts';

/**
 * The books at a glance for the owner's Home screen (read-only): cash + bank, what customers owe, what we owe
 * suppliers, and this month's net profit. Every number opens the Accounts hub. Shows nothing to users who
 * can't see the accounts.
 */
export function AccountsHighlights() {
  const can = useCan();
  const allowed = can('VIEW_ACCOUNTS');
  const q = trpc.books.overview.useQuery(undefined, { enabled: allowed, staleTime: 60_000 });
  if (!allowed) return null;
  const d = q.data;
  const open = () => router.push(ACCOUNTS_HUB);
  const wait = q.error ? '—' : '…';
  const profit = d ? versus(d.month.netProfit, d.prevMonth.netProfit) : null;
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '700', color: C.muted }}>Accounts</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        <BigNumber icon="wallet-outline" label="Cash + bank" value={d ? money(d.cashTotal + d.bankTotal) : wait} sub={d ? `Cash ${money(d.cashTotal)}` : undefined} onPress={open} />
        <BigNumber icon="trending-up-outline" label="Profit this month" value={d ? money(d.month.netProfit) : wait} tone={d && d.month.netProfit < 0 ? C.danger : undefined} sub={profit?.text} subTone={profit?.tone} onPress={open} />
        <BigNumber icon="arrow-down-circle-outline" label="Customers owe us" value={d ? money(d.receivables) : wait} onPress={open} />
        <BigNumber icon="arrow-up-circle-outline" label="We owe suppliers" value={d ? money(d.payables) : wait} onPress={open} />
      </View>
    </View>
  );
}
