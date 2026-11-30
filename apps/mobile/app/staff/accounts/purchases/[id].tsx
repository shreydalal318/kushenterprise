import { Text, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { PAYMENT_MODE_LABEL, tallyDate, type PaymentMode } from '@kush/core';
import { NoAccountsAccess, WebsiteNote } from '@/components/accounts/purchases/common';
import { Amount, Failed, Muted } from '@/components/sales/common';
import { OpeningBadge, PayBadge } from '@/components/status';
import { Alert, Card, Divider, H2, LinkButton, Loading, P, Row, Screen } from '@/components/ui';
import { useCan } from '@/lib/auth';
import { rupees } from '@/lib/format';
import { C } from '@/lib/theme';
import { trpc } from '@/lib/trpc';

/** One supplier bill, read-only: what was bought, the GST, what has been paid and what is left. */
export default function SupplierBill() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const can = useCan();
  const allowed = can('VIEW_ACCOUNTS') || can('MANAGE_ACCOUNTS');
  const q = trpc.accounts.purchaseBills.get.useQuery({ id: id! }, { enabled: allowed });
  const title = <Stack.Screen options={{ title: 'Supplier bill' }} />;
  if (!allowed) return <Screen>{title}<NoAccountsAccess what="supplier bills" /></Screen>;
  if (!q.data) return q.error ? <Screen>{title}<Failed error={q.error} busy={q.isFetching} onRetry={() => void q.refetch()} /></Screen> : <>{title}<Loading /></>;
  const b = q.data;
  const cancelled = b.status === 'CANCELLED';
  const inter = b.taxType === 'INTER_STATE';
  const late = b.overdueDays > 0;
  return (
    <Screen>
      {title}
      <Card>
        <P style={{ fontWeight: '700', color: C.navy, fontSize: 17 }}>{b.supplier.name}</P>
        <Muted>{`Bill ${b.billNo} · ${tallyDate(b.billDate)}`}</Muted>
        <Muted>{`Purchase voucher ${b.number}${b.grn ? ` · goods received ${b.grn.number}` : ''}`}</Muted>
        <Row style={{ flexWrap: 'wrap' }}>{cancelled ? <PayBadge status="CANCELLED" /> : <PayBadge status={b.payStatus} />}{b.isOpening && <OpeningBadge />}</Row>
      </Card>
      {cancelled && <Alert>{`Cancelled: ${b.cancelReason ?? ''}`}</Alert>}

      <Card style={late && !cancelled ? { borderColor: C.danger } : undefined}>
        <Amount k="Bill amount" v={rupees(b.grandTotal)} />
        <Amount k="Paid" v={rupees(b.amountPaid)} />
        <Amount k="Left to pay" v={rupees(b.due)} strong tone={late ? 'danger' : undefined} />
        {!cancelled && b.due > 0 && <Text style={{ fontSize: 15, color: late ? C.danger : C.muted, fontWeight: late ? '700' : '400' }}>{late ? `Due ${tallyDate(b.dueDate)}: ${b.overdueDays} days overdue` : `Due ${tallyDate(b.dueDate)}`}</Text>}
      </Card>

      {b.isOpening ? <Alert tone="info">Brought over from Tally as part of the opening balance, so there are no items here.</Alert> : (
        <Card>
          <H2>What was bought</H2>
          {b.lines.map((l) => (
            <View key={l.id} style={{ gap: 2 }}>
              <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <P style={{ flex: 1 }}>{l.description}</P>
                <P style={{ fontWeight: '600' }}>{rupees(l.amount)}</P>
              </Row>
              <Muted style={{ fontSize: 13 }}>{`${l.qty != null ? `${l.qty} ${l.unit ?? ''} × ${rupees(l.rate)}` : rupees(l.rate)}${l.discPct ? ` less ${l.discPct}%` : ''} · GST ${l.gstRate}%${l.ledger ? ` · ${l.ledger.name}` : ''}`}</Muted>
            </View>
          ))}
          <Divider />
          <Amount k="Before GST" v={rupees(b.taxableTotal)} />
          {inter ? <Amount k="IGST" v={rupees(b.igstTotal)} /> : <><Amount k="CGST" v={rupees(b.cgstTotal)} /><Amount k="SGST" v={rupees(b.sgstTotal)} /></>}
          {b.roundOff !== 0 && <Amount k="Round off" v={rupees(b.roundOff)} />}
          <Amount k="Total" v={rupees(b.grandTotal)} strong />
        </Card>
      )}

      <Card>
        <H2>Payments</H2>
        {b.payments.length === 0 ? <Muted>Nothing paid against this bill yet.</Muted> : b.payments.map((p) => (
          <Amount key={p.id} k={`${tallyDate(p.date)} · ${PAYMENT_MODE_LABEL[p.mode as PaymentMode] ?? p.mode}${p.reference ? ` ${p.reference}` : ''}`} v={rupees(p.amount)} />
        ))}
      </Card>
      {can('VIEW_ACCOUNTS') && <LinkButton title={`Everything we owe ${b.supplier.name}`} onPress={() => router.push(`/staff/accounts/payables?supplierId=${b.supplier.id}`)} />}
      <WebsiteNote />
    </Screen>
  );
}
