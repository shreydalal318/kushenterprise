import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AGEING_BUCKETS, tallyDate, type AgeingBucket } from '@kush/core';
import { Muted } from '@/components/sales/common';
import { OpeningBadge, PayBadge } from '@/components/status';
import { Alert, Card, P, Row } from '@/components/ui';
import { rupees } from '@/lib/format';
import { C } from '@/lib/theme';

/**
 * Read-only pieces for supplier bills and payables on the phone. All entering (bills, payments)
 * happens on the website; the app shows the numbers.
 */

/** What we owe a supplier, in plain words (a debit balance means we paid in advance). */
export const owedText = (owed: number) => (owed < 0 ? `${rupees(-owed)} paid in advance` : rupees(owed));

/** "0–30 days: ₹1,200 · 61–90 days: ₹4,000" (only the buckets that have something). */
export const ageText = (ageing: Record<AgeingBucket, number>) =>
  AGEING_BUCKETS.filter((b) => ageing[b] > 0).map((b) => `${b} days: ${rupees(ageing[b])}`).join(' · ');

export function NoAccountsAccess({ what = 'the accounts' }: { what?: string }) {
  return <Alert tone="warn">{`You can’t see ${what}. Ask the owner to give you the “View accounts” permission.`}</Alert>;
}

/** The “this is done on the website” note under read-only screens. */
export const WebsiteNote = ({ children = 'Bills and payments to suppliers are entered on the website.' }: { children?: string }) => (
  <Row style={{ gap: 6 }}><Ionicons name="desktop-outline" size={16} color={C.muted} /><Muted style={{ flex: 1, fontSize: 13 }}>{children}</Muted></Row>
);

export interface BillCardData {
  id: string; billNo: string; number: string; billDate: string; dueDate: string; supplier?: { name: string } | null;
  total: number; due: number; payStatus: string; overdueDays: number; isOpening: boolean; status?: string;
}

/** One supplier bill as a card: who, which bill, when due, what is left; overdue in red. Tap to see it. */
export function BillCard({ b, showSupplier = true }: { b: BillCardData; showSupplier?: boolean }) {
  const late = b.overdueDays > 0;
  const cancelled = b.status === 'CANCELLED';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Bill ${b.billNo}${b.supplier ? ` from ${b.supplier.name}` : ''}`} onPress={() => router.push(`/staff/accounts/purchases/${b.id}`)}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
      <Card style={late ? { borderColor: C.danger } : undefined}>
        <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>
            {showSupplier && b.supplier && <P style={{ fontWeight: '700', color: C.navy }}>{b.supplier.name}</P>}
            <Muted>{`Bill ${b.billNo} · ${tallyDate(b.billDate)}`}</Muted>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={{ fontSize: 17, fontWeight: '700', color: cancelled ? C.muted : late ? C.danger : C.ink, textDecorationLine: cancelled ? 'line-through' : 'none' }}>{rupees(b.due > 0 ? b.due : b.total)}</Text>
            {b.due > 0 && b.due < b.total && <Muted style={{ fontSize: 13 }}>{`of ${rupees(b.total)}`}</Muted>}
          </View>
        </Row>
        <Row style={{ flexWrap: 'wrap' }}>
          <PayBadge status={b.payStatus} />
          {b.isOpening && <OpeningBadge />}
          {b.due > 0 && <Text style={{ fontSize: 15, color: late ? C.danger : C.muted, fontWeight: late ? '700' : '400' }}>{late ? `${b.overdueDays} days overdue` : `Due ${tallyDate(b.dueDate)}`}</Text>}
        </Row>
      </Card>
    </Pressable>
  );
}
