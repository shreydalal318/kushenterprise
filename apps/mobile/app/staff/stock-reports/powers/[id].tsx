import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { formatDate } from '@kush/core';
import { Card, H2, Row, Screen } from '@/components/ui';
import { Check, FailedScreen, Line, LoadingScreen, Note, Title } from '@/components/inventory/common';
import { PowerGrid, powerText, TONE, ToneChip } from '@/components/power-grid';
import { C } from '@/lib/theme';
import { trpc } from '@/lib/trpc';

/** One lens model's powers at a glance, with what to reorder. Read-only: reorder levels are set on the website. */
export default function PowerGridScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = trpc.inventory.productStock.useQuery({ productId: id! });
  const [hideNone, setHideNone] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  if (!q.data) return q.error ? <FailedScreen title="Power grid" error={q.error} busy={q.isFetching} onRetry={() => void q.refetch()} /> : <LoadingScreen title="Power grid" />;
  const { product, variants } = q.data;
  const active = variants.filter((v) => v.isActive);
  const shown = hideNone ? active.filter((v) => v.tone !== 'none') : active;
  const count = (t: keyof typeof TONE) => active.filter((v) => v.tone === t).length;
  const total = active.reduce((t, v) => t + v.qty, 0);
  const short = active.filter((v) => v.tone === 'low' || v.tone === 'out');
  const toOrder = short.filter((v) => v.toOrder > 0);
  const v = active.find((x) => x.id === sel) ?? null;
  return (
    <Screen>
      <Title title="Power grid" />
      <Card>
        <Text style={{ fontSize: 19, fontWeight: '700', color: C.navy }}>{product.name}</Text>
        <Note>{product.code} · {total} {product.unit} in stock</Note>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <ToneChip tone="ok" n={count('ok')} /><ToneChip tone="low" n={count('low')} /><ToneChip tone="out" n={count('out')} /><ToneChip tone="none" n={count('none')} />
        </View>
      </Card>
      {!active.length ? <Card><Note style={{ textAlign: 'center' }}>No powers yet. Add them on the website (Products → this lens).</Note></Card> : (
        <>
          {count('none') > 0 && <Check label={`Hide powers we don’t keep (${count('none')})`} value={hideNone} onChange={setHideNone} />}
          <Card>
            <PowerGrid variants={shown} selected={sel} onSelect={setSel} />
            <Note>Tap a power to see its batches.</Note>
          </Card>
        </>
      )}
      {v && (
        <Card style={{ borderColor: C.teal }}>
          <H2>{v.label ?? powerText(v)}</H2>
          <Line k="In stock" v={`${v.qty} ${product.unit}`} strong />
          <Line k="Reorder at" v={String(v.reorderLevel)} />
          {v.onOrder > 0 && <Line k="On order" v={`${v.onOrder} ${product.unit}`} />}
          <Line k="Status" v={TONE[v.tone].label} />
          {v.batches.map((b) => (
            <View key={`${b.batchId}-${b.location.id}`} style={{ borderTopWidth: 1, borderTopColor: C.line, paddingTop: 6, gap: 2 }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Text style={{ fontWeight: '700', color: C.ink }}>Batch {b.batchNo}</Text>
                <Text style={{ fontWeight: '700', color: C.ink }}>{b.qty}</Text>
              </Row>
              <Note>{b.expiryDate ? `${b.expired ? 'Expired' : 'Expires'} ${formatDate(b.expiryDate)}` : 'No expiry'}{b.serials.length ? ` · ${b.serials.join(', ')}` : ''}</Note>
            </View>
          ))}
          {!v.batches.length && <Note>None in stock.</Note>}
        </Card>
      )}
      {active.length > 0 && (
        <Card>
          <H2>{toOrder.length ? `To reorder: ${toOrder.length} power${toOrder.length === 1 ? '' : 's'}` : short.length ? 'Nothing more to order' : 'Nothing to reorder'}</H2>
          {short.map((x) => (
            <Row key={x.id} style={{ justifyContent: 'space-between' }}>
              <Text style={{ fontWeight: '600', color: C.ink }}>{x.label ?? powerText(x)}</Text>
              <Text style={{ color: x.qty === 0 ? C.danger : C.warn }}>have {x.qty}{x.onOrder ? ` · ${x.onOrder} coming` : ''} · order <Text style={{ fontWeight: '800', color: C.ink }}>{x.toOrder || '—'}</Text></Text>
            </Row>
          ))}
          <Note>{short.length ? 'Brings each power back to twice its reorder level, less what is already on order.' : 'Every power we keep is above its reorder level.'} Reorder levels are set on the website.</Note>
        </Card>
      )}
    </Screen>
  );
}
