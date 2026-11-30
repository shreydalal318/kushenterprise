import { Pressable, ScrollView, Text, View } from 'react-native';
import { formatPower, powerGrid, type PowerTone } from '@kush/core';
import { C, R } from '@/lib/theme';
import type { RouterOutputs } from '@/lib/trpc';

export type Power = RouterOutputs['inventory']['productStock']['variants'][number];

/** Same colours and words as the website's power grid. */
export const TONE: Record<PowerTone, { bg: string; border: string; fg: string; label: string }> = {
  ok: { bg: C.ok50, border: '#b7e4cb', fg: C.ok, label: 'Enough' },
  low: { bg: C.warn50, border: '#f5d3a8', fg: C.warn, label: 'Low: reorder' },
  out: { bg: C.danger50, border: '#f4c1bc', fg: C.danger, label: 'None left' },
  none: { bg: C.canvas, border: C.line, fg: C.muted, label: 'Not kept' },
};
export const powerText = (v: Power) => (v.powerSph != null ? formatPower(v.powerSph, false) : v.label ?? 'Standard');

/** Every power of one lens model: coloured tiles, or a sphere × cylinder table for toric lenses. */
export function PowerGrid({ variants, selected, onSelect }: { variants: Power[]; selected: string | null; onSelect: (id: string | null) => void }) {
  const grid = powerGrid(variants);
  const pick = (id: string) => onSelect(selected === id ? null : id);
  if (grid.columns.length === 1) {
    return (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {grid.rows.map((r) => {
          const v = r.cells[0];
          if (!v) return null;
          const t = TONE[v.tone];
          return (
            <Pressable key={v.id} onPress={() => pick(v.id)} accessibilityRole="button" accessibilityState={{ selected: selected === v.id }} accessibilityLabel={`${v.label ?? powerText(v)}: ${v.qty} in stock, ${t.label}`}
              style={{ width: '23.5%', paddingVertical: 8, paddingHorizontal: 2, alignItems: 'center', borderRadius: R.sm, borderWidth: selected === v.id ? 2 : 1, borderColor: selected === v.id ? C.teal : t.border, backgroundColor: t.bg }}>
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: C.ink }} numberOfLines={1}>{powerText(v)}</Text>
              <Text style={{ fontSize: 22, fontWeight: '800', color: t.fg }}>{v.qty}</Text>
              {v.expiredQty > 0 ? <Text style={{ fontSize: 11, fontWeight: '700', color: C.danger }}>{v.expiredQty} expired</Text>
                : v.expiringQty > 0 ? <Text style={{ fontSize: 11, fontWeight: '700', color: C.warn }}>{v.expiringQty} expiring</Text>
                : <Text style={{ fontSize: 11, color: C.muted }}>{v.tone === 'none' ? 'not kept' : `reorder ${v.reorderLevel}`}</Text>}
            </Pressable>
          );
        })}
      </View>
    );
  }
  const cell = { width: 58, height: 40, margin: 2, borderRadius: R.sm, alignItems: 'center' as const, justifyContent: 'center' as const };
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator>
      <View>
        <View style={{ flexDirection: 'row' }}>
          <View style={{ width: 66 }} />
          {grid.columns.map((c) => <Text key={c.key} style={{ width: 62, textAlign: 'center', fontSize: 11.5, fontWeight: '600', color: C.muted }}>{c.label}</Text>)}
        </View>
        {grid.rows.map((r) => (
          <View key={r.label} style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ width: 66, fontWeight: '700', color: C.ink, fontSize: 13 }}>{r.power != null ? formatPower(r.power, false) : r.label}</Text>
            {r.cells.map((v, i) => v ? (
              <Pressable key={grid.columns[i]!.key} onPress={() => pick(v.id)} accessibilityRole="button" accessibilityLabel={`${v.label ?? powerText(v)}: ${v.qty} in stock, ${TONE[v.tone].label}`}
                style={{ ...cell, borderWidth: selected === v.id ? 2 : 1, borderColor: selected === v.id ? C.teal : TONE[v.tone].border, backgroundColor: TONE[v.tone].bg }}>
                <Text style={{ fontSize: 16, fontWeight: '800', color: TONE[v.tone].fg }}>{v.qty}{v.expiringQty > 0 ? <Text style={{ fontSize: 10, color: C.warn }}> ●</Text> : null}</Text>
              </Pressable>
            ) : <View key={grid.columns[i]!.key} style={cell}><Text style={{ color: C.line }}>·</Text></View>)}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

export function ToneChip({ tone, n }: { tone: PowerTone; n: number }) {
  const t = TONE[tone];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 1, borderColor: t.border, backgroundColor: t.bg }}>
      <Text style={{ fontWeight: '800', color: t.fg }}>{n}</Text><Text style={{ color: t.fg, fontSize: 13 }}>{t.label}</Text>
    </View>
  );
}
