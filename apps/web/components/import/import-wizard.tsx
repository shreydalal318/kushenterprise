'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, CheckCircle2, FileSpreadsheet, Upload } from 'lucide-react';
import { formatDate, istDateString } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/field';
import { Dialog } from '@/components/ui/dialog';
import { LinkButton } from '@/components/ui/link-button';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { rupees } from '@/lib/format';
import { trpc, type RouterOutputs } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { ColumnsStep, type Mapping, type Options, type Parsed, type StockSettings } from './columns-step';
import { ExportHelp } from './export-help';
import { ItemsPreviewView, StockPreviewView, type ItemsPreview, type StockPreview } from './preview-step';
import { carryFile, MAX_FILE_BYTES, readFileBase64, takeCarriedFile, type ImportKind, type PickedFile } from './shared';
import { TemplateButton } from './template-button';

type Step = 1 | 2 | 3 | 4;
type ItemsResult = RouterOutputs['imports']['importItems'];
type StockResult = RouterOutputs['imports']['importStock'];

const TITLES: Record<ImportKind, { title: string; description: string }> = {
  items: { title: 'Import item master', description: 'Products, lens powers, HSN, GST, units and rates from Marg, Busy, Tally or any Excel / CSV file. Existing items are updated, never duplicated.' },
  stock: { title: 'Import opening stock', description: 'Batch-wise stock on hand (batch, expiry, quantity, cost, lens serials) as on your opening date. It goes in exactly like stock received by hand.' },
};

function Steps({ step }: { step: Step }) {
  const labels = ['Upload', 'Match columns', 'Check & import'];
  return (
    <ol className="mb-6 flex flex-wrap items-center gap-2 text-sm" aria-label="Steps">
      {labels.map((l, i) => {
        const n = (i + 1) as Step;
        const state = step > n ? 'done' : step === n ? 'now' : 'next';
        return (
          <li key={l} className="flex items-center gap-2" aria-current={state === 'now' ? 'step' : undefined}>
            <span className={cn('flex size-6 items-center justify-center rounded-full text-xs font-semibold', state === 'now' ? 'bg-teal-700 text-white' : state === 'done' ? 'bg-aqua-100 text-teal-800' : 'bg-canvas text-muted')}>{n}</span>
            <span className={cn(state === 'now' ? 'font-semibold text-navy' : 'text-muted')}>{l}</span>
            {i < labels.length - 1 && <span className="mx-1 h-px w-8 bg-line" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}

/** Upload → match columns → check & import, for the item master or batch-wise opening stock. */
export function ImportWizard({ kind }: { kind: ImportKind }) {
  const router = useRouter();
  const { can } = useMe();
  const utils = trpc.useUtils();
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>(1);
  const [file, setFile] = useState<PickedFile | null>(null);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<Mapping>({});
  const [source, setSource] = useState<Parsed['source']>({});
  const [options, setOptions] = useState<Options>({});
  const [stock, setStock] = useState<StockSettings>({ asOn: istDateString(), locationId: '', createMissing: false });
  const [itemsPreview, setItemsPreview] = useState<ItemsPreview | null>(null);
  const [stockPreview, setStockPreview] = useState<StockPreview | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [skipErrors, setSkipErrors] = useState(false);
  const [result, setResult] = useState<{ items?: ItemsResult; stock?: StockResult } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const parse = trpc.imports.parse.useMutation();
  const guess = trpc.imports.guess.useMutation();
  const previewItems = trpc.imports.previewItems.useMutation();
  const previewStock = trpc.imports.previewStock.useMutation();
  const importItems = trpc.imports.importItems.useMutation();
  const importStock = trpc.imports.importStock.useMutation();
  const locations = trpc.inventory.locations.useQuery(undefined, { enabled: kind === 'stock' });
  const recent = trpc.imports.recent.useQuery({ kind });

  async function load(f: PickedFile, sheet?: string) {
    setError(null);
    try {
      const p = await parse.mutateAsync({ kind, fileName: f.name, fileBase64: f.base64, sheet: sheet ?? null });
      setFile(f);
      setParsed(p);
      setHeaderRow(p.headerRow);
      setMapping(p.mapping);
      setSource(p.source);
      setItemsPreview(null);
      setStockPreview(null);
      setStep(2);
    } catch (e) { setError(errorMessage(e)); }
  }

  // Coming from the item import with the same workbook: open its Opening Stock sheet straight away.
  useEffect(() => {
    const f = takeCarriedFile();
    if (f) void load(f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function pick(f: File | undefined) {
    if (!f) return;
    if (f.size > MAX_FILE_BYTES) { setError('The file must be under 5 MB. Split it into parts, or save it as CSV.'); return; }
    try { await load(await readFileBase64(f)); } catch (e) { setError(errorMessage(e) ?? 'Could not read the file'); }
  }

  async function changeHeaderRow(i: number) {
    if (!parsed) return;
    setHeaderRow(i);
    try {
      const g = await guess.mutateAsync({ kind, headers: parsed.rows[i] ?? [] });
      setMapping(g.mapping);
      setSource(g.source);
    } catch (e) { setError(errorMessage(e)); }
  }

  const grid = () => ({
    headers: parsed!.rows[headerRow] ?? [],
    rows: parsed!.rows.slice(headerRow + 1),
    firstRowNo: headerRow + 2,
    mapping,
    fileName: file?.name ?? null,
    options,
  });

  async function check() {
    setError(null);
    try {
      if (kind === 'items') setItemsPreview(await previewItems.mutateAsync(grid()));
      else setStockPreview(await previewStock.mutateAsync({ grid: grid(), asOn: stock.asOn, locationId: stock.locationId || null, createMissing: stock.createMissing }));
      setSkipErrors(false);
      setStep(3);
      window.scrollTo({ top: 0 });
    } catch (e) { setError(errorMessage(e)); }
  }

  async function runImport() {
    setError(null);
    try {
      if (kind === 'items') {
        const r = await importItems.mutateAsync({ ...grid(), skipErrors });
        setResult({ items: r });
        void Promise.all([utils.products.invalidate(), utils.brands.invalidate(), utils.settings.categories.invalidate(), utils.imports.recent.invalidate()]);
      } else {
        const r = await importStock.mutateAsync({ grid: grid(), asOn: stock.asOn, locationId: stock.locationId || null, createMissing: stock.createMissing, skipErrors });
        setResult({ stock: r });
        void Promise.all([utils.inventory.invalidate(), utils.products.invalidate(), utils.imports.recent.invalidate()]);
      }
      setConfirm(false);
      setStep(4);
      window.scrollTo({ top: 0 });
    } catch (e) { setError(errorMessage(e)); setConfirm(false); }
  }

  function restart() {
    setStep(1); setFile(null); setParsed(null); setItemsPreview(null); setStockPreview(null); setResult(null); setError(null);
  }

  const totals = kind === 'items' ? itemsPreview?.totals : stockPreview?.totals;
  const errorRows = totals?.errorRows ?? 0;
  const canImport = kind === 'items' ? !!itemsPreview?.canImport : !!stockPreview?.canImport;
  const importing = importItems.isPending || importStock.isPending;
  const stockSheet = parsed?.sheets.find((s) => /stock/i.test(s.name) && s.name !== parsed.sheet);
  const t = TITLES[kind];

  return (
    <div>
      <PageHeader title={t.title} description={t.description}
        actions={<Link href="/app/stock/import" className="inline-flex items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> All imports</Link>} />
      {step < 4 && <Steps step={step} />}
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      {step === 1 && (
        <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
          <Card>
            <CardBody>
              <div
                onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => { e.preventDefault(); setDragging(false); void pick(e.dataTransfer.files[0]); }}
                className={cn('flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-12 text-center', dragging ? 'border-teal bg-aqua-50' : 'border-line')}>
                <FileSpreadsheet className="size-10 text-teal-700" aria-hidden />
                <div>
                  <p className="font-semibold text-navy">Drop the Excel or CSV file here</p>
                  <p className="mt-1 text-sm text-muted">.xlsx, .csv or a tab-separated text file, up to 5 MB. Nothing is saved until you confirm on step 3.</p>
                </div>
                <input ref={input} type="file" accept=".xlsx,.xlsm,.xls,.csv,.txt,.tsv,.xml,.htm,.html" className="sr-only" aria-label="Choose the file to import"
                  onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
                <Button loading={parse.isPending} onClick={() => input.current?.click()}><Upload className="size-4" aria-hidden /> Choose file</Button>
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-muted">
                <span>Typing it fresh? Start from the template:</span>
                <TemplateButton kind={kind} />
              </div>
            </CardBody>
          </Card>
          <div className="flex flex-col gap-4">
            <Card>
              <CardHeader title="Exporting from your old software" description="Export to Excel, then upload the file here." />
              <CardBody><ExportHelp kind={kind} /></CardBody>
            </Card>
            {kind === 'stock' && <Alert tone="info">Import the item master first, so every row finds its item. Lens rows need the power (a number like 21.5 is fine; missing powers are added to the lens). Serial-tracked lenses need one serial number per unit. Rows with no quantity or 0 are left out.</Alert>}
            {recent.data && recent.data.length > 0 && (
              <Card>
                <CardHeader title="Recent imports" />
                <ul className="divide-y divide-line text-sm">
                  {recent.data.slice(0, 5).map((r) => (
                    <li key={r.id} className="px-5 py-2">
                      {r.grnId ? <Link href={`/app/stock/receipts/${r.grnId}`} className="text-teal-700 hover:underline">{r.summary}</Link> : <span>{r.summary}</span>}
                      <span className="block text-xs text-muted">{formatDate(r.at)} · {r.by}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        </div>
      )}

      {step === 2 && parsed && (
        <>
          <p className="mb-4 text-sm text-muted">File: <strong className="text-ink">{file?.name}</strong>{parsed.sheets.length > 1 && <> · sheet <strong className="text-ink">{parsed.sheet}</strong></>}</p>
          <ColumnsStep kind={kind} parsed={parsed} headerRow={headerRow} mapping={mapping} source={source} options={options} stock={stock}
            locations={locations.data ?? []} canCreateItems={can('MANAGE_PRODUCTS')} busy={parse.isPending}
            onSheet={(s) => file && void load(file, s)} onHeaderRow={(i) => void changeHeaderRow(i)} onMapping={setMapping} onOptions={setOptions} onStock={setStock} />
          <div className="mt-5 flex flex-wrap justify-between gap-2">
            <Button variant="secondary" onClick={restart}>Choose another file</Button>
            <Button loading={previewItems.isPending || previewStock.isPending} onClick={() => void check()}>Check the file</Button>
          </div>
        </>
      )}

      {step === 3 && (
        <>
          {kind === 'items' && itemsPreview && <ItemsPreviewView p={itemsPreview} />}
          {kind === 'stock' && stockPreview && <StockPreviewView p={stockPreview} />}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
            <Button variant="secondary" onClick={() => setStep(2)}>Back to columns</Button>
            <div className="flex flex-wrap items-center gap-3">
              {errorRows > 0 && <span className="text-sm text-danger">{errorRows} row(s) have problems: fix the file and upload it again, or leave them out.</span>}
              <Button disabled={!canImport} onClick={() => setConfirm(true)}>Import…</Button>
            </div>
          </div>
          <Dialog open={confirm} onClose={() => setConfirm(false)} title={kind === 'items' ? 'Import these items?' : 'Import this opening stock?'}
            description="Everything is saved in one go; if anything fails, nothing is saved."
            footer={<>
              <Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
              <Button loading={importing} disabled={errorRows > 0 && !skipErrors} onClick={() => void runImport()}>Import now</Button>
            </>}>
            <div className="flex flex-col gap-3 text-sm">
              {kind === 'items' && itemsPreview && (
                <ul className="list-disc pl-5">
                  <li>{itemsPreview.totals.productsNew} new item(s), {itemsPreview.totals.variantsNew} new lens power(s)</li>
                  <li>{itemsPreview.totals.productsUpdated} item(s) updated (only the columns in the file)</li>
                  {itemsPreview.newCategories.length > 0 && <li>New categories: {itemsPreview.newCategories.join(', ')}</li>}
                  {itemsPreview.newBrands.length > 0 && <li>New brands: {itemsPreview.newBrands.join(', ')}</li>}
                </ul>
              )}
              {kind === 'stock' && stockPreview && (
                <ul className="list-disc pl-5">
                  <li>Opening stock as on <strong>{formatDate(stock.asOn)}</strong>: {stockPreview.totals.lines} line(s), {stockPreview.totals.units.toLocaleString('en-IN')} unit(s){stockPreview.totals.value != null && <>, value at cost <strong>{rupees(stockPreview.totals.value)}</strong></>}</li>
                  {stockPreview.totals.newItems > 0 && <li>{stockPreview.totals.newItems} new item(s) created first</li>}
                  {stockPreview.replaces && <li>Replaces {stockPreview.replaces.grns.map((g) => `${g.number} (${g.units} units)`).join(', ')} for these items</li>}
                </ul>
              )}
              {errorRows > 0 && (
                <Checkbox checked={skipErrors} onChange={(e) => setSkipErrors(e.target.checked)}
                  label={`Leave out the ${errorRows} row(s) with problems and import the rest`} description="You can import those rows later from a corrected file." />
              )}
            </div>
          </Dialog>
        </>
      )}

      {step === 4 && result && (
        <Card>
          <CardBody className="flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-ok" aria-hidden />
              <div>
                <h2 className="text-lg font-semibold text-navy">Import finished</h2>
                {result.items && (
                  <p className="text-sm text-muted">
                    {result.items.created} new item(s), {result.items.updated} updated, {result.items.unchanged} unchanged, {result.items.variantsCreated} new lens power(s)
                    {result.items.categoriesCreated ? `, ${result.items.categoriesCreated} new categor${result.items.categoriesCreated === 1 ? 'y' : 'ies'}` : ''}
                    {result.items.brandsCreated ? `, ${result.items.brandsCreated} new brand(s)` : ''}{result.items.skippedRows ? `; ${result.items.skippedRows} row(s) left out` : ''}.
                  </p>
                )}
                {result.stock && (
                  <p className="text-sm text-muted">
                    {result.stock.lines} line(s), {result.stock.units.toLocaleString('en-IN')} unit(s){result.stock.value != null ? `, ${rupees(result.stock.value)} at cost` : ''} as on {formatDate(stock.asOn)}
                    {result.stock.itemsCreated ? `; ${result.stock.itemsCreated} new item(s)` : ''}{result.stock.replaced.length ? `; replaced ${result.stock.replaced.join(', ')}` : ''}{result.stock.skippedRows ? `; ${result.stock.skippedRows} row(s) left out` : ''}.
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {result.items && <LinkButton href="/app/products" variant="secondary">See products</LinkButton>}
              {result.stock?.grns.map((g) => <LinkButton key={g.id} href={`/app/stock/receipts/${g.id}`} variant="secondary">Open {g.number}{result.stock!.grns.length > 1 ? ` (${g.location})` : ''}</LinkButton>)}
              {result.stock && <LinkButton href="/app/stock" variant="secondary">Stock overview</LinkButton>}
              {result.items && can('MANAGE_STOCK') && file && (
                <Button onClick={() => { carryFile(stockSheet ? file : null); router.push('/app/stock/import/stock'); }}>
                  {stockSheet ? `Next: opening stock from the "${stockSheet.name}" sheet` : 'Next: import opening stock'}
                </Button>
              )}
              <Button variant="ghost" onClick={restart}>Import another file</Button>
            </div>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
