'use client';
import { useMemo, useState } from 'react';
import { FileText, Search } from 'lucide-react';
import { tallyDate } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/card';
import { EmptyRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc, type RouterOutputs } from '@/lib/trpc';
import { FilePicker, inr, isZero, money, plural, Segmented, sel, type SheetData, type UploadedFile } from './common';
import { ledgerMapFor, ledgerMapProblem, LedgerMappingForm, type LedgerMap } from './sheet-mapping';

export type MigrationResult = RouterOutputs['accountsSetup']['checkMigration'];
type Row = MigrationResult['rows'][number];
type PartyRow = MigrationResult['parties'][number];

const ROW_STATUS: Record<Row['status'], [string, 'ok' | 'danger' | 'warn']> = {
  OK: ['Agrees', 'ok'], DIFFERENT: ['Different', 'danger'], NOT_IN_BOOKS: ['Not in this app', 'warn'], NOT_IN_TALLY: ['Not in Tally', 'warn'],
};
const PARTY_STATUS: Record<PartyRow['status'], [string, 'ok' | 'danger' | 'warn' | 'neutral', string]> = {
  CHECK: ['Check', 'danger', 'The bills are more than the opening, or on the other side'],
  ON_ACCOUNT: ['On account', 'warn', 'Part of the opening is not against any bill (an advance or unadjusted amount)'],
  NO_BILLS: ['No bills', 'neutral', 'An opening balance with no pending bills'],
  OK: ['Adds up', 'ok', 'The bills add up to the opening'],
};
const PAGE = 200;

/** Step 3: our opening trial balance against Tally's, ledger by ledger, and each party's opening against its bills. */
export function MigrationCheck({ booksFrom, onChecked }: { booksFrom: string | null; onChecked: (r: MigrationResult) => void }) {
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [sheet, setSheet] = useState<SheetData | null>(null);
  const [map, setMap] = useState<LedgerMap | null>(null);
  const [result, setResult] = useState<MigrationResult | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const readSheet = trpc.accountsSetup.readSheet.useMutation();
  const check = trpc.accountsSetup.checkMigration.useMutation({ onSuccess: (r) => { setResult(r); onChecked(r); } });

  function onFile(f: UploadedFile) {
    setFileError(null); setSheet(null); setMap(null); setResult(null); readSheet.reset(); check.reset();
    setFile(f);
    if (/\.xml$/i.test(f.fileName)) { check.mutate({ file: f, format: 'XML' }); return; }
    readSheet.mutate({ file: f }, { onSuccess: (data) => { setSheet(data); setMap(ledgerMapFor(data, null, 'tb')); } });
  }
  const problem = map ? ledgerMapProblem(map) : null;
  const start = booksFrom ? tallyDate(booksFrom) : 'your books start date';

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-lg bg-canvas px-4 py-3 text-sm">
        <p className="mb-1 font-semibold text-navy">Tally’s Trial Balance as on {start}</p>
        <p>Display More Reports → Trial Balance → <span className="font-medium">Alt+F2</span> period starting {start} → <span className="font-medium">F5</span> Ledger-wise → <span className="font-medium">F12</span> Show Opening Balances: Yes → <span className="font-medium">Alt+E</span> Export → Excel (or XML). For Excel, choose the Opening Debit / Opening Credit columns.</p>
        <p className="mt-1 text-muted">No file? Check the parties only: each customer’s and supplier’s opening against its opening bills.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <FilePicker accept=".xlsx,.xls,.csv,.xml" label={file ? 'Choose another file' : 'Upload Tally’s Trial Balance'} busy={readSheet.isPending || (check.isPending && !!file && !sheet)} onFile={onFile} onError={setFileError} />
        <Button variant="secondary" loading={check.isPending && !file} onClick={() => { setFile(null); setSheet(null); setMap(null); readSheet.reset(); check.mutate({}); }}>Check the parties only</Button>
        {file && <span className="flex items-center gap-1.5 text-sm"><FileText className="size-4 text-muted" aria-hidden />{file.fileName}</span>}
      </div>
      {fileError && <Alert>{fileError}</Alert>}
      {readSheet.error && <Alert>{errorMessage(readSheet.error)}</Alert>}
      {sheet && map && file && (
        <div className="flex flex-col gap-4 rounded-lg border border-line px-4 py-4">
          <LedgerMappingForm data={sheet} value={map} onChange={setMap} mode="tb" />
          {problem && <p className="text-sm text-warn">{problem}</p>}
          <div><Button loading={check.isPending} disabled={!!problem} onClick={() => check.mutate({ file, format: 'SHEET', mapping: map })}>Compare with this app</Button></div>
        </div>
      )}
      {check.error && <Alert>{errorMessage(check.error)}</Alert>}
      {result && <CheckResult r={result} />}
    </div>
  );
}

function CheckResult({ r }: { r: MigrationResult }) {
  const tally = r.totals.tally;
  const checkParties = r.parties.filter((p) => p.status === 'CHECK').length;
  return (
    <div className="flex flex-col gap-4">
      {r.summary
        ? <Alert tone={r.totals.differences === 0 ? 'ok' : 'warn'}>{r.summary}</Alert>
        : <Alert tone="info">Party checks only. Upload Tally’s Trial Balance to compare ledger by ledger.</Alert>}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-line">
          <h3 className="border-b border-line px-4 py-2 text-sm font-semibold text-navy">Opening trial balance as on {tallyDate(r.booksFrom)}</h3>
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-muted"><tr><th className="px-4 py-2 font-medium" /><th className="px-4 py-2 text-right font-medium">Debit</th><th className="px-4 py-2 text-right font-medium">Credit</th></tr></thead>
            <tbody>
              <tr className="border-t border-line"><td className="px-4 py-2">This app</td><td className="num px-4 py-2">{inr(r.totals.ours.debit)}</td><td className="num px-4 py-2">{inr(r.totals.ours.credit)}</td></tr>
              {tally && <tr className="border-t border-line"><td className="px-4 py-2">Tally</td><td className="num px-4 py-2">{inr(tally.debit)}</td><td className="num px-4 py-2">{inr(tally.credit)}</td></tr>}
              <tr className="border-t border-line">
                <td className="px-4 py-2">Difference in opening balances (this app)</td>
                <td colSpan={2} className={cn('num px-4 py-2 font-semibold', isZero(r.totals.openingDifference) ? 'text-ok' : 'text-warn')}>{money(r.totals.openingDifference)}</td>
              </tr>
            </tbody>
          </table>
        </section>
        <section className="rounded-lg border border-line">
          <h3 className="border-b border-line px-4 py-2 text-sm font-semibold text-navy">Opening stock (as on {tallyDate(r.openingDay)})</h3>
          <dl className="grid grid-cols-3 gap-2 px-4 py-3 text-sm">
            <div><dt className="text-xs text-muted">This app</dt><dd className="tabular-nums font-semibold">{inr(r.stock.ours)}</dd></div>
            <div><dt className="text-xs text-muted">Tally</dt><dd className="tabular-nums font-semibold">{r.stock.tally == null ? '—' : inr(r.stock.tally)}</dd></div>
            <div><dt className="text-xs text-muted">Difference</dt><dd className={cn('tabular-nums font-semibold', r.stock.difference != null && !isZero(r.stock.difference) && 'text-danger')}>{r.stock.difference == null ? '—' : money(r.stock.difference)}</dd></div>
          </dl>
          <p className="px-4 pb-3 text-xs text-muted">The opening stock comes from Stock. If it differs from Tally’s Stock Summary, correct the opening stock there.</p>
        </section>
      </div>
      {r.groupRowsSkipped > 0 && <Alert tone="warn">{plural(r.groupRowsSkipped, 'group total row')} skipped. Export the Trial Balance ledger-wise (F5) to compare every ledger.</Alert>}
      {r.compared && <LedgerRows rows={r.rows} />}
      <PartyRows parties={r.parties} checkCount={checkParties} />
    </div>
  );
}

function LedgerRows({ rows }: { rows: Row[] }) {
  const [diffOnly, setDiffOnly] = useState<'DIFF' | 'ALL'>('DIFF');
  const [term, setTerm] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const q = term.trim().toLowerCase();
  const shown = useMemo(() => rows.filter((r) => (diffOnly === 'ALL' || r.status !== 'OK') && (!q || `${r.name} ${r.ledgerName ?? ''}`.toLowerCase().includes(q))), [rows, diffOnly, q]);
  const diffCount = rows.filter((r) => r.status !== 'OK').length;
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="mr-2 text-sm font-semibold text-navy">Ledger by ledger</h3>
        <Segmented label="Show" value={diffOnly} onChange={(v) => { setDiffOnly(v); setLimit(PAGE); }} options={[['DIFF', `Differences (${diffCount})`], ['ALL', `All (${rows.length})`]]} />
        <label className="relative"><span className="sr-only">Search ledgers</span><Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Ledger name" className={cn(sel, 'w-56 pl-8')} /></label>
      </div>
      <div className="overflow-hidden rounded-lg border border-line">
        <Table minWidth={860}>
          <THead><tr><Th>Ledger (Tally)</Th><Th>In this app</Th><Th className="text-right">Tally</Th><Th className="text-right">This app</Th><Th className="text-right">Difference</Th><Th>Status</Th></tr></THead>
          <tbody>
            {shown.length === 0 && <EmptyRow cols={6}>{diffOnly === 'DIFF' && !q ? 'No differences: every ledger agrees with Tally.' : 'No ledger matches.'}</EmptyRow>}
            {shown.slice(0, limit).map((r, i) => (
              <Tr key={`${r.name}-${i}`}>
                <Td className="font-medium">{r.tally == null ? <span className="text-muted">—</span> : r.name}</Td>
                <Td>{r.ledgerName ?? <span className="text-muted">—</span>}{r.group && <span className="block text-xs text-muted">{r.group}</span>}</Td>
                <Td className="num whitespace-nowrap">{r.tally == null ? '—' : money(r.tally)}</Td>
                <Td className="num whitespace-nowrap">{r.ours == null ? '—' : money(r.ours)}</Td>
                <Td className={cn('num whitespace-nowrap', !isZero(r.difference) && 'font-semibold text-danger')}>{isZero(r.difference) ? '—' : money(r.difference)}</Td>
                <Td><Badge tone={ROW_STATUS[r.status][1]}>{ROW_STATUS[r.status][0]}</Badge></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
      <p className="mt-1 text-xs text-muted">Difference = Tally − this app (Dr positive). “Not in this app”: a Tally ledger with a balance that has no ledger here. “Not in Tally”: a ledger here with an opening that Tally doesn’t have.</p>
      {shown.length > limit && <div className="mt-2 text-center"><button type="button" className="text-sm font-semibold text-teal-700 hover:underline" onClick={() => setLimit(limit + PAGE)}>Show more</button></div>}
    </section>
  );
}

function PartyRows({ parties, checkCount }: { parties: PartyRow[]; checkCount: number }) {
  const [which, setWhich] = useState<'LOOK' | 'ALL'>('LOOK');
  const [limit, setLimit] = useState(PAGE);
  const shown = which === 'ALL' ? parties : parties.filter((p) => p.status !== 'OK');
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="mr-2 text-sm font-semibold text-navy">Parties: opening against bills</h3>
        <Segmented label="Show parties" value={which} onChange={(v) => { setWhich(v); setLimit(PAGE); }} options={[['LOOK', `Need a look (${parties.filter((p) => p.status !== 'OK').length})`], ['ALL', `All (${parties.length})`]]} />
        {checkCount > 0 && <span className="text-sm text-danger">{plural(checkCount, 'party', 'parties')} to check</span>}
      </div>
      <div className="overflow-hidden rounded-lg border border-line">
        <Table minWidth={820}>
          <THead><tr><Th>Party</Th><Th className="text-right">Opening</Th><Th className="text-right">Opening bills</Th><Th className="text-right">On account</Th><Th>Status</Th></tr></THead>
          <tbody>
            {shown.length === 0 && <EmptyRow cols={5}>{parties.length ? 'Every party’s bills add up to its opening.' : 'No customer or supplier has an opening balance or opening bills yet.'}</EmptyRow>}
            {shown.slice(0, limit).map((p) => (
              <Tr key={p.ledgerId}>
                <Td><span className="font-medium">{p.name}</span><span className="block text-xs text-muted">{[p.code, p.kind === 'CUSTOMER' ? 'Customer' : 'Supplier'].filter(Boolean).join(' · ')}</span></Td>
                <Td className="num whitespace-nowrap">{money(p.opening)}</Td>
                <Td className="num whitespace-nowrap">{p.billCount ? <>{money(p.bills)}<span className="block text-xs text-muted">{plural(p.billCount, 'bill')}</span></> : '—'}</Td>
                <Td className={cn('num whitespace-nowrap', !isZero(p.onAccount) && 'text-warn')}>{isZero(p.onAccount) ? '—' : money(p.onAccount)}</Td>
                <Td><span title={PARTY_STATUS[p.status][2]}><Badge tone={PARTY_STATUS[p.status][1]}>{PARTY_STATUS[p.status][0]}</Badge></span></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
      <p className="mt-1 text-xs text-muted">Check: the bills are more than the opening, or on the other side. On account: part of the opening is not against a bill (an advance or unadjusted amount). No bills: an opening with no pending bills.</p>
      {shown.length > limit && <div className="mt-2 text-center"><button type="button" className="text-sm font-semibold text-teal-700 hover:underline" onClick={() => setLimit(limit + PAGE)}>Show more</button></div>}
    </section>
  );
}
