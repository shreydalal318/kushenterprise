'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ClipboardCopy, Search } from 'lucide-react';
import { formatDate, formatPower, powerGrid, type PowerTone } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { TextField } from '@/components/ui/field';
import { LinkButton } from '@/components/ui/link-button';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc, type RouterOutputs } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { AdjustDialog } from './adjust-dialog';
import { StockTabs } from './stock-tabs';

type Stock = RouterOutputs['inventory']['productStock'];
type Power = Stock['variants'][number];

const TONE: Record<PowerTone, { cell: string; label: string }> = {
  ok: { cell: 'border-ok/25 bg-ok-50 text-ok', label: 'Enough' },
  low: { cell: 'border-warn/30 bg-warn-50 text-warn', label: 'Low: reorder' },
  out: { cell: 'border-danger/30 bg-danger-50 text-danger', label: 'None left' },
  none: { cell: 'border-line bg-canvas text-muted', label: 'Not kept' },
};
const powerText = (v: Power) => (v.powerSph != null ? formatPower(v.powerSph, false) : v.label ?? 'Standard');
const levelNumber = (s: string) => (s.trim() === '' ? null : Math.max(0, Math.floor(Number(s))));

/** Every lens model with how many of its powers are low or empty. */
export function PowerModels() {
  const [search, setSearch] = useState('');
  const q = trpc.inventory.overview.useQuery(undefined);
  const term = search.trim().toLowerCase();
  const rows = (q.data ?? []).filter((r) => r.isLens && (!term || `${r.name} ${r.code}`.toLowerCase().includes(term)));
  return (
    <>
      <PageHeader title="Stock" />
      <StockTabs />
      <Card className="overflow-hidden">
        <CardHeader title="Power grid" description="Each lens model with its powers. Open one to see every power at a glance: green = enough, orange = low, red = none left."
          actions={(
            <label className="relative">
              <span className="sr-only">Search lens models</span>
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted" aria-hidden />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search lens model" className="h-9 w-64 rounded-lg border border-line pl-8 pr-3 text-sm focus:border-teal focus:outline-none focus:ring-2 focus:ring-teal/25" />
            </label>
          )} />
        <Table minWidth={760}>
          <THead><tr><Th>Lens model</Th><Th className="text-right">In stock</Th><Th className="text-right">Powers in stock</Th><Th className="text-right">None left</Th><Th className="text-right">Low</Th><Th className="text-right">Expiring soon</Th></tr></THead>
          <tbody>
            {!q.data && <LoadingRow cols={6} error={q.error} />}
            {q.data && rows.length === 0 && <EmptyRow cols={6}>{term ? `No lens model matches “${search.trim()}”.` : 'No lenses yet. Add a lens product with its powers first.'}</EmptyRow>}
            {rows.map((r) => (
              <Tr key={r.productId} className="hover:bg-aqua-50/60">
                <Td><Link href={`/app/stock/powers/${r.productId}`} className="font-medium text-navy hover:underline">{r.name}</Link><div className="text-xs text-muted">{r.code}</div></Td>
                <Td className="num font-semibold">{r.qty}</Td>
                <Td className="num text-muted">{r.variantsInStock} of {r.variantCount}</Td>
                <Td className={cn('num', r.outCount ? 'font-semibold text-danger' : 'text-muted')}>{r.outCount || '—'}</Td>
                <Td className={cn('num', r.lowCount ? 'font-semibold text-warn' : 'text-muted')}>{r.lowCount || '—'}</Td>
                <Td className={cn('num', r.expiringCount ? 'font-semibold text-warn' : 'text-muted')}>{r.expiringCount || '—'}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </>
  );
}

/** One lens model: every power as a coloured tile (toric: sphere × cylinder table), what to reorder, and the levels. */
export function PowerGridView({ id }: { id: string }) {
  const { can } = useMe();
  const q = trpc.inventory.productStock.useQuery({ productId: id });
  const [hideNone, setHideNone] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [levels, setLevels] = useState(false);
  const [adjust, setAdjust] = useState<{ variantId: string; batchId?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  if (q.error) return <Alert>{errorMessage(q.error)}</Alert>;
  if (!q.data) return <p className="text-sm text-muted">Loading…</p>;
  const { product, variants } = q.data;
  const active = variants.filter((v) => v.isActive);
  const grid = powerGrid(hideNone ? active.filter((v) => v.tone !== 'none') : active);
  const count = (t: PowerTone) => active.filter((v) => v.tone === t).length;
  const total = active.reduce((t, v) => t + v.qty, 0);
  const expiring = active.filter((v) => v.expiringQty > 0).length;
  const expired = active.filter((v) => v.expiredQty > 0).length;
  const short = active.filter((v) => v.tone === 'low' || v.tone === 'out');
  const toOrder = short.filter((v) => v.toOrder > 0);
  const selected = active.find((v) => v.id === sel) ?? null;
  const editLevels = can('MANAGE_PRODUCTS');
  const store = can('MANAGE_STOCK');

  async function copyList() {
    const lines = [`${product.name} (${product.code})`, ...toOrder.map((v) => `${v.label ?? powerText(v)}: ${v.toOrder}`), `Total: ${toOrder.reduce((t, v) => t + v.toOrder, 0)} ${product.unit}`];
    try { await navigator.clipboard.writeText(lines.join('\n')); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked: nothing to do */ }
  }

  return (
    <div className="flex flex-col gap-5">
      <Link href="/app/stock/powers" className="flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Power grid</Link>
      <PageHeader title={product.name}
        description={<>{product.code} · <strong className="text-ink">{total} {product.unit}</strong> in stock · reorder level for each power: <strong className="text-ink">{product.reorderLevel}</strong> unless set on the power</>}
        actions={(
          <div className="flex flex-wrap items-center gap-3">
            <Link href={`/app/stock/product/${product.id}`} className="text-sm text-teal-700 hover:underline">Batches &amp; serials →</Link>
            {editLevels && <Button variant="secondary" onClick={() => setLevels(true)}>Set reorder levels</Button>}
          </div>
        )} />

      {!product.isLens && <Alert tone="info">This product isn’t a lens, so it has no powers. Its sizes are shown instead.</Alert>}
      {active.length === 0 ? (
        <Card><CardBody><p className="text-sm text-muted">No powers yet. Add the powers on the product page (Products → this lens → Powers).</p></CardBody></Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3 text-sm">
            <Legend tone="ok" n={count('ok')} /><Legend tone="low" n={count('low')} /><Legend tone="out" n={count('out')} /><Legend tone="none" n={count('none')} />
            {expiring > 0 && <Badge tone="warn">{expiring} power{expiring === 1 ? '' : 's'} expiring soon</Badge>}
            {expired > 0 && <Badge tone="danger">{expired} with expired stock</Badge>}
            <label className="ml-auto flex items-center gap-2 text-muted"><input type="checkbox" className="accent-teal-700" checked={hideNone} onChange={(e) => setHideNone(e.target.checked)} /> Hide powers we don’t keep</label>
          </div>
          <CardBody>
            {grid.rows.length === 0 ? <p className="text-sm text-muted">Every power is hidden: untick “Hide powers we don’t keep”.</p>
              : grid.columns.length === 1 ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2">
                  {grid.rows.map((r) => r.cells[0] && <Tile key={r.cells[0].id} v={r.cells[0]} selected={sel === r.cells[0].id} onClick={() => setSel(sel === r.cells[0]!.id ? null : r.cells[0]!.id)} />)}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="text-sm">
                    <thead><tr><th className="sticky left-0 bg-white px-2 py-1.5 text-left text-xs font-medium uppercase tracking-wide text-muted">Power</th>{grid.columns.map((c) => <th key={c.key} className="px-1 py-1.5 text-center text-xs font-medium text-muted">{c.label}</th>)}</tr></thead>
                    <tbody>
                      {grid.rows.map((r) => (
                        <tr key={r.label}>
                          <th scope="row" className="sticky left-0 bg-white px-2 py-1 text-left font-semibold tabular-nums text-ink">{r.power != null ? formatPower(r.power, false) : r.label}</th>
                          {r.cells.map((v, i) => (
                            <td key={grid.columns[i]!.key} className="p-0.5">
                              {v ? (
                                <button type="button" onClick={() => setSel(sel === v.id ? null : v.id)} aria-pressed={sel === v.id} aria-label={`${v.label ?? powerText(v)}: ${v.qty} in stock, ${TONE[v.tone].label}`}
                                  className={cn('h-9 w-16 rounded-md border text-base font-bold tabular-nums hover:ring-2 hover:ring-teal/30', TONE[v.tone].cell, sel === v.id && 'ring-2 ring-teal')}>
                                  {v.qty}{v.expiringQty > 0 && <span className="ml-0.5 align-top text-[10px] text-warn">●</span>}
                                </button>
                              ) : <span className="block h-9 w-16 text-center leading-9 text-line">·</span>}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            <p className="mt-3 text-xs text-muted">Tap a power to see its batches. Orange = at or below its reorder level, red = none left of a power we keep, grey = a power we don’t keep (never stocked, or reorder level 0).</p>
          </CardBody>
        </Card>
      )}

      {selected && <PowerDetail key={selected.id} product={product} v={selected} canEdit={editLevels} store={store} onAdjust={(batchId) => setAdjust({ variantId: selected.id, batchId })} onClose={() => setSel(null)} />}

      {active.length > 0 && (
        <Card className="overflow-hidden">
          <CardHeader title={toOrder.length ? `To reorder: ${toOrder.length} power${toOrder.length === 1 ? '' : 's'}` : short.length ? 'Nothing more to order' : 'Nothing to reorder'}
            description={toOrder.length ? 'Brings each power back to twice its reorder level, less what is already on order. Copy the list to send to the supplier on WhatsApp, or make a purchase order.' : short.length ? 'The low powers below are already on order from the supplier.' : 'Every power we keep is above its reorder level.'}
            actions={toOrder.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={() => void copyList()}><ClipboardCopy className="size-4" aria-hidden /> {copied ? 'Copied ✓' : 'Copy list'}</Button>
                {can('CREATE_PURCHASE_ORDERS') && <LinkButton href={`/app/purchase-orders/new?suggest=1&product=${product.id}`}>Create purchase order</LinkButton>}
              </div>
            )} />
          {short.length > 0 && (
            <Table minWidth={560}>
              <THead><tr><Th>Power</Th><Th className="text-right">In stock</Th><Th className="text-right">Reorder at</Th><Th className="text-right">On order</Th><Th className="text-right">Order</Th></tr></THead>
              <tbody>
                {short.map((v) => (
                  <Tr key={v.id}>
                    <Td className="font-medium tabular-nums">{v.label ?? powerText(v)}</Td>
                    <Td className={cn('num font-semibold', v.qty === 0 ? 'text-danger' : 'text-warn')}>{v.qty}</Td>
                    <Td className="num text-muted">{v.reorderLevel}</Td>
                    <Td className="num text-muted">{v.onOrder || '—'}</Td>
                    <Td className="num font-semibold">{v.toOrder || '—'}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}

      {levels && <LevelsDialog product={product} powers={active.map((v) => v.powerSph).filter((p): p is number => p != null)} onClose={() => setLevels(false)} />}
      {adjust && <AdjustDialog productId={product.id} variant={variants.find((v) => v.id === adjust.variantId)!} batchId={adjust.batchId} trackSerial={product.trackSerial} trackBatch={product.trackBatch} trackExpiry={product.trackExpiry} productName={product.name} onClose={() => setAdjust(null)} />}
    </div>
  );
}

function Legend({ tone, n }: { tone: PowerTone; n: number }) {
  return <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium', TONE[tone].cell)}><span className="font-bold tabular-nums">{n}</span> {TONE[tone].label}</span>;
}

function Tile({ v, selected, onClick }: { v: Power; selected: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={selected} aria-label={`${v.label ?? powerText(v)}: ${v.qty} in stock, ${TONE[v.tone].label}`}
      className={cn('flex flex-col items-center rounded-lg border px-1 py-2 text-center hover:ring-2 hover:ring-teal/30', TONE[v.tone].cell, selected && 'ring-2 ring-teal')}>
      <span className="text-xs font-semibold tabular-nums text-ink">{powerText(v)}</span>
      <span className="text-2xl font-bold leading-tight tabular-nums">{v.qty}</span>
      <span className="text-[11px] text-muted">{v.tone === 'none' ? 'not kept' : `reorder at ${v.reorderLevel}`}</span>
      {v.expiredQty > 0 ? <span className="text-[11px] font-semibold text-danger">{v.expiredQty} expired</span>
        : v.expiringQty > 0 ? <span className="text-[11px] font-semibold text-warn">{v.expiringQty} expiring</span> : null}
    </button>
  );
}

function PowerDetail({ product, v, canEdit, store, onAdjust, onClose }: {
  product: Stock['product']; v: Power; canEdit: boolean; store: boolean; onAdjust: (batchId?: string) => void; onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const [level, setLevel] = useState(v.ownReorderLevel == null ? '' : String(v.ownReorderLevel));
  const save = trpc.products.setPowerLevels.useMutation({ onSuccess: () => utils.inventory.invalidate() });
  const next = levelNumber(level);
  const dirty = next !== v.ownReorderLevel;
  return (
    <Card className="overflow-hidden">
      <CardHeader title={`${v.label ?? powerText(v)}: ${v.qty} ${product.unit} in stock`}
        description={<>{TONE[v.tone].label} · reorder at {v.reorderLevel}{v.ownReorderLevel == null ? ' (the product’s level)' : ''}{v.onOrder ? ` · ${v.onOrder} on order` : ''}{v.nearestExpiry ? ` · first expiry ${formatDate(v.nearestExpiry)}` : ''}</>}
        actions={(
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {store && <Link className="text-teal-700 hover:underline" href={`/app/stock/ledger/${v.id}`}>Stock history</Link>}
            {store && <button className="text-teal-700 hover:underline" onClick={() => onAdjust()}>Adjust</button>}
            <button className="text-muted hover:text-ink" onClick={onClose}>Close</button>
          </div>
        )} />
      {canEdit && (
        <div className="flex flex-wrap items-end gap-3 border-b border-line px-5 py-3">
          <TextField label="Reorder level for this power" type="number" min={0} inputMode="numeric" value={level} onChange={(e) => setLevel(e.target.value.replace(/\D/g, ''))} placeholder={`${product.reorderLevel} (product’s)`} wrapperClassName="w-56" hint="Blank = the product’s level. 0 = we don’t keep it." />
          <Button size="md" loading={save.isPending} disabled={!dirty} onClick={() => save.mutate({ productId: product.id, variantIds: [v.id], level: next })}>Save</Button>
          {save.error && <Alert>{errorMessage(save.error)}</Alert>}
        </div>
      )}
      <Table minWidth={560}>
        <THead><tr><Th>Batch</Th><Th>Expiry</Th><Th className="text-right">Qty</Th><Th>Serial numbers</Th>{store && <Th />}</tr></THead>
        <tbody>
          {v.batches.length === 0 && <EmptyRow cols={store ? 5 : 4}>None in stock.</EmptyRow>}
          {v.batches.map((b, i) => (
            <Tr key={`${b.batchId}-${b.location.id}`}>
              <Td><span className="font-mono">{b.batchNo}</span> {i === 0 && <Badge tone="teal" className="ml-1">Pick first</Badge>}<div className="text-xs text-muted">{b.location.name}</div></Td>
              <Td className={cn(b.expired && 'font-semibold text-danger')}>{b.expiryDate ? formatDate(b.expiryDate) : '—'}{b.expired ? ' (expired)' : ''}</Td>
              <Td className="num font-semibold">{b.qty}</Td>
              <Td className="font-mono text-xs text-muted">{b.serials.join(', ') || '—'}</Td>
              {store && <Td className="text-right"><button className="text-sm text-teal-700 hover:underline" onClick={() => onAdjust(b.batchId)}>Adjust</button></Td>}
            </Tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

/** "2 for every power, then 6 for +19.00 to +23.00": one level for a range of powers. */
function LevelsDialog({ product, powers, onClose }: { product: Stock['product']; powers: number[]; onClose: () => void }) {
  const utils = trpc.useUtils();
  const lo = powers.length ? Math.min(...powers) : null;
  const hi = powers.length ? Math.max(...powers) : null;
  const [from, setFrom] = useState(lo == null ? '' : String(lo));
  const [to, setTo] = useState(hi == null ? '' : String(hi));
  const [level, setLevel] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const save = trpc.products.setPowerLevels.useMutation({ onSuccess: async (r) => { await utils.inventory.invalidate(); setDone(`Saved for ${r.updated} power${r.updated === 1 ? '' : 's'} ✓`); } });
  const f = from.trim() === '' ? null : Number(from);
  const t = to.trim() === '' ? null : Number(to);
  const bad = (f != null && !Number.isFinite(f)) || (t != null && !Number.isFinite(t)) || (f != null && t != null && t < f);
  const inRange = powers.filter((p) => (f == null || p >= f) && (t == null || p <= t)).length;
  return (
    <Dialog open onClose={onClose} title="Set reorder levels" description={product.name} size="sm"
      footer={<><Button variant="secondary" onClick={onClose}>{done ? 'Close' : 'Cancel'}</Button><Button loading={save.isPending} disabled={bad || !inRange} onClick={() => { setDone(null); save.mutate({ productId: product.id, from: f, to: t, level: levelNumber(level) }); }}>Save for {inRange} power{inRange === 1 ? '' : 's'}</Button></>}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">When a power falls to its reorder level it turns orange and goes on the reorder list. Tip: set 2 for every power, then a higher number (say 6) for the powers you sell most, like +19.00 to +23.00.</p>
        <div className="grid grid-cols-2 gap-3">
          <TextField label="From power" type="number" step="0.25" value={from} onChange={(e) => setFrom(e.target.value)} hint="e.g. -10 or 19" />
          <TextField label="To power" type="number" step="0.25" value={to} onChange={(e) => setTo(e.target.value)} hint="e.g. 23 or 34" />
        </div>
        <TextField label="Reorder level" type="number" min={0} inputMode="numeric" value={level} onChange={(e) => setLevel(e.target.value.replace(/\D/g, ''))} placeholder={`${product.reorderLevel} (product’s)`} hint="Blank = use the product’s level. 0 = we don’t keep these powers." />
        {bad && <Alert tone="warn">“To power” must be the same as or higher than “From power”.</Alert>}
        {save.error && <Alert>{errorMessage(save.error)}</Alert>}
        {done && <Alert tone="ok">{done}</Alert>}
      </div>
    </Dialog>
  );
}
