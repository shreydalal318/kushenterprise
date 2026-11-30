import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { formatDate } from '@kush/core';
import { NotAllowed, Section, usePull, Waiting } from '@/components/admin/bits';
import { BigNumber, money, MoneyLine, versus } from '@/components/accounts/books/parts';
import { Button, Card, Screen } from '@/components/ui';
import { previewHref } from '@/lib/documents';
import { useCan } from '@/lib/auth';
import { C } from '@/lib/theme';
import { trpc } from '@/lib/trpc';

/**
 * Accounts on the phone: the numbers at your fingertips, read-only, on one screen. Cash, bank, what customers
 * owe, what we owe suppliers, and this month's sales, purchases, expenses and profit against last month, with
 * the Profit & Loss and Balance Sheet as PDFs. Everything else (vouchers, ledgers, full reports) is on the website.
 */
export default function AccountsHub() {
  const can = useCan();
  const q = trpc.books.overview.useQuery(undefined, { enabled: can('VIEW_ACCOUNTS') });
  const pull = usePull(() => q.refetch());
  const title = <Stack.Screen options={{ title: 'Accounts' }} />;
  if (!can('VIEW_ACCOUNTS')) return <Screen>{title}<NotAllowed what="see the accounts" /></Screen>;
  const d = q.data;
  if (!d) return <Screen>{title}<Waiting q={q} /></Screen>;
  const m = d.month;
  const p = d.prevMonth;
  const line = (label: string, now: number, before: number, upIsGood: boolean, strong = false) => {
    const v = versus(now, before, upIsGood);
    return <MoneyLine label={label} amount={money(now)} strong={strong} tone={strong && now < 0 ? C.danger : undefined} sub={v.text} subTone={v.tone} />;
  };
  const profit = versus(m.netProfit, p.netProfit);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: C.canvas }} contentContainerStyle={{ padding: 16, gap: 12 }} refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}>
      {title}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        <BigNumber icon="cash-outline" label="Cash in hand" value={money(d.cashTotal)} />
        <BigNumber icon="business-outline" label="Bank" value={money(d.bankTotal)} sub={d.bank.length > 1 ? `${d.bank.length} accounts` : undefined} />
        <BigNumber icon="arrow-down-circle-outline" label="Receivables" value={money(d.receivables)} />
        <BigNumber icon="arrow-up-circle-outline" label="Payables" value={money(d.payables)} />
      </View>

      <Section>{`This month (${formatDate(m.from)} to ${formatDate(m.to)})`}</Section>
      <Card style={{ gap: 4 }}>
        <Text style={{ fontSize: 15, color: C.muted }}>{m.netProfit >= 0 ? 'Net profit' : 'Net loss'}</Text>
        <Text style={{ fontSize: 32, fontWeight: '800', color: m.netProfit < 0 ? C.danger : C.navy }} numberOfLines={1} adjustsFontSizeToFit>{money(Math.abs(m.netProfit))}</Text>
        <Text style={{ fontSize: 15, fontWeight: '600', color: profit.tone }}>{profit.text}</Text>
        <View style={{ height: 1, backgroundColor: C.line, marginVertical: 6 }} />
        {line('Sales (before GST)', m.sales, p.sales, true)}
        {line('Purchases', m.purchases, p.purchases, false)}
        {line('Expenses', m.expenses, p.expenses, false)}
        {line('Gross profit', m.grossProfit, p.grossProfit, true, true)}
        {line('Net profit', m.netProfit, p.netProfit, true, true)}
      </Card>

      <Button title="View P&L (PDF)" icon={<Ionicons name="document-text-outline" size={20} color={C.white} />}
        onPress={() => router.push(previewHref('pl', '-', `${formatDate(m.from)} to ${formatDate(m.to)}`, `from=${m.from}&to=${m.to}`))} />
      <Button variant="secondary" title="View Balance Sheet (PDF)" icon={<Ionicons name="document-outline" size={20} color={C.ink} />}
        onPress={() => router.push(previewHref('bs', '-', formatDate(d.today), `asOf=${d.today}`))} />
    </ScrollView>
  );
}
