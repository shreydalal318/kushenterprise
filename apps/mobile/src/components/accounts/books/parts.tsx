import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatINR } from '@kush/core';
import { Card } from '@/components/ui';
import { C } from '@/lib/theme';

/** The Accounts hub (the app's only accounts screen: numbers at a glance; the books themselves are on the website). */
export const ACCOUNTS_HUB = '/staff/accounts';

export const money = (n: number) => `${n < 0 ? '-' : ''}₹${formatINR(Math.abs(n))}`;

/** "Up ₹1,200.00 vs last month" (the same days of last month), green when it is good news. */
export function versus(now: number, before: number, upIsGood = true) {
  const d = Math.round((now - before) * 100) / 100;
  if (d === 0) return { text: 'Same as last month', tone: C.muted };
  return { text: `${d > 0 ? 'Up' : 'Down'} ${money(Math.abs(d))} vs last month`, tone: d > 0 === upIsGood ? C.ok : C.danger };
}

/** One big number with a label; tappable when it leads somewhere. Two sit side by side. */
export function BigNumber({ label, value, sub, subTone, tone, onPress, icon }: { label: string; value: string; sub?: string; subTone?: string; tone?: string; onPress?: () => void; icon?: keyof typeof Ionicons.glyphMap }) {
  const body = (pressed: boolean) => (
    <Card style={[{ gap: 2, minHeight: 92 }, pressed ? { backgroundColor: C.aqua50 } : null]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {icon && <Ionicons name={icon} size={16} color={C.muted} />}
        <Text style={{ flex: 1, fontSize: 15, color: C.muted }}>{label}</Text>
        {onPress && <Ionicons name="chevron-forward" size={16} color={C.muted} />}
      </View>
      <Text style={{ fontSize: 24, fontWeight: '800', color: tone ?? C.navy }} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      {sub ? <Text style={{ fontSize: 14, color: subTone ?? C.muted }}>{sub}</Text> : null}
    </Card>
  );
  return (
    <View style={{ flexGrow: 1, flexBasis: '45%' }}>
      {onPress ? <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} onPress={onPress}>{({ pressed }) => body(pressed)}</Pressable> : body(false)}
    </View>
  );
}

/** "Label ......... ₹ amount" on one line, with a short line under it ("Up ₹500 vs last month"). */
export function MoneyLine({ label, amount, strong, tone, sub, subTone }: { label: string; amount: string; strong?: boolean; tone?: string; sub?: string; subTone?: string }) {
  return (
    <View accessible accessibilityLabel={`${label} ${amount}${sub ? `, ${sub}` : ''}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 16, color: C.ink, fontWeight: strong ? '700' : '500' }}>{label}</Text>
        {sub ? <Text style={{ fontSize: 13, color: subTone ?? C.muted }}>{sub}</Text> : null}
      </View>
      <Text style={{ fontSize: strong ? 18 : 16, color: tone ?? C.ink, fontWeight: strong ? '800' : '600', fontVariant: ['tabular-nums'] }}>{amount}</Text>
    </View>
  );
}
