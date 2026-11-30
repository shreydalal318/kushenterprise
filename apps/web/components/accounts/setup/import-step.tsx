'use client';
import { useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, FileText, RotateCcw } from 'lucide-react';
import { formatDateTime, tallyDate } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc, type RouterOutputs } from '@/lib/trpc';
import { Figure, FilePicker, inr, isZero, money, plural, Segmented, type GroupChoice, type ImportInput, type Preview, type SheetData, type Status, type UploadedFile } from './common';
import { emptyDecisions, ImportPreview, mergePartyChoices, type Decisions, type PartyChoices } from './import-preview';
import { billMapFor, billMapProblem, BillMappingForm, ledgerMapFor, ledgerMapProblem, LedgerMappingForm, type BillMap, type LedgerMap } from './sheet-mapping';

type SourceKey = 'TALLY' | 'MARG' | 'BUSY' | 'TB';
type What = 'XML' | 'LEDGERS' | 'BILLS';
type ImportResult = RouterOutputs['accountsSetup']['runImport'];

const SOURCES: { key: SourceKey; label: string; hint: string; whats: [What, string][] }[] = [
  { key: 'TALLY', label: 'TallyPrime (XML)', hint: 'Masters export: ledgers, groups, openings and bill-wise details', whats: [['XML', 'All masters (XML)'], ['BILLS', 'Pending bills: Outstandings (Excel)']] },
  { key: 'MARG', label: 'Marg ERP (Excel)', hint: 'Party / ledger list and outstanding reports', whats: [['LEDGERS', 'Ledgers / parties with opening balances'], ['BILLS', 'Pending bills (bill-wise outstanding)']] },
  { key: 'BUSY', label: 'Busy or other (Excel/CSV)', hint: 'Account list and outstanding bills', whats: [['LEDGERS', 'Ledgers / parties with opening balances'], ['BILLS', 'Pending bills (bill-wise outstanding)']] },
  { key: 'TB', label: 'Trial Balance (Excel)', hint: 'Ledger-wise, with opening balances', whats: [['LEDGERS', 'Trial Balance with opening balances']] },
];

const K = ({ children }: { children: ReactNode }) => <kbd className="rounded border border-line bg-white px-1 py-px font-mono text-[11px] text-ink">{children}</kbd>;

/** How to get the file out of the old software, in the menu names the accountant sees there. */
function Instructions({ source, what, booksFrom }: { source: SourceKey; what: What; booksFrom: string | null }) {
  const start = booksFrom ? tallyDate(booksFrom) : 'your books start date';
  const outstandings = <>Display More Reports → Statements of Accounts → Outstandings → Receivables (and then Payables) → Export (<K>Alt+E</K>) → Excel. Upload each file and say whether it is receivable or payable.</>;
  let body: ReactNode;
  if (source === 'TALLY' && what === 'XML') {
    body = (
      <>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Open the company in TallyPrime. Gateway of Tally → Export (<K>Alt+E</K>) → Masters.</li>
          <li>Type of masters: <span className="font-medium">All Masters</span> (or Accounts Masters).</li>
          <li>Format: <span className="font-medium">XML (Data Interchange)</span>. Export, then upload the .xml file here.</li>
        </ol>
        <p className="mt-2 text-warn">
          If the Tally company has more than one year of data, the masters carry the openings of its <span className="font-semibold">first</span> year. Then also load the Trial Balance
          (choose “Trial Balance (Excel)” above: as on {start}, ledger-wise, with opening balances) and the pending bills (“Pending bills” here): {outstandings}
        </p>
      </>
    );
  } else if (source === 'TALLY') {
    body = <p>{outstandings} Load the masters (or the Trial Balance) first, then the bills.</p>;
  } else if (source === 'MARG') {
    body = (
      <ul className="list-disc space-y-1 pl-5">
        {what === 'LEDGERS'
          ? <li>Export the party list / ledger list <span className="font-medium">with opening balances</span> to Excel.</li>
          : <li>Export the outstanding reports (bill-wise receivable and payable) to Excel. Upload each one and say whether it is receivable or payable.</li>}
        <li>If you also post to Tally from Marg, you can use the TallyPrime path instead.</li>
        <li>Old .xls files: if the upload refuses one, open it in Excel and Save As .xlsx or CSV.</li>
      </ul>
    );
  } else if (source === 'BUSY') {
    body = (
      <ul className="list-disc space-y-1 pl-5">
        {what === 'LEDGERS'
          ? <li>Masters → Account list with opening balances → Export to Excel.</li>
          : <li>The outstanding bills report → Excel. Upload receivables and payables separately.</li>}
        <li>Any other software: an Excel or CSV sheet with a name column and the opening balance (Debit / Credit, or one amount with Dr / Cr) works.</li>
      </ul>
    );
  } else {
    body = (
      <>
        <p>In TallyPrime: Display More Reports → Trial Balance →</p>
        <ol className="mt-1 list-decimal space-y-1 pl-5">
          <li><K>Alt+F2</K>: set the period to start on {start}.</li>
          <li><K>F5</K>: Ledger-wise.</li>
          <li><K>F12</K>: Show Opening Balances: Yes.</li>
          <li><K>Alt+E</K> Export → Excel. In the next step choose the <span className="font-medium">Opening Debit / Opening Credit</span> columns.</li>
        </ol>
      </>
    );
  }
  return <div className="rounded-lg bg-canvas px-4 py-3 text-sm text-ink"><p className="mb-1 font-semibold text-navy">How to get the file</p>{body}</div>;
}

/** Step 2: ledgers and opening balances (and pending bills) from Tally, Marg, Busy or a trial balance. */
export function ImportStep({ status, groups, onImported }: { status: Status | undefined; groups: GroupChoice[]; onImported: () => void }) {
  const [source, setSource] = useState<SourceKey>('TALLY');
  const [what, setWhat] = useState<What>('XML');
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [sheet, setSheet] = useState<SheetData | null>(null);
  const [ledgerMap, setLedgerMap] = useState<LedgerMap | null>(null);
  const [billMap, setBillMap] = useState<BillMap | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [decisions, setDecisions] = useState<Decisions>(emptyDecisions);
  const [choices, setChoices] = useState<PartyChoices>({});
  const [result, setResult] = useState<{ fileName: string; r: ImportResult } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const readSheet = trpc.accountsSetup.readSheet.useMutation();
  const previewM = trpc.accountsSetup.previewImport.useMutation();
  const runM = trpc.accountsSetup.runImport.useMutation();
  const seq = useRef(0);
  /** Unknown groups whose guess was already filled in once (clearing a guess doesn't bring it back). */
  const suggested = useRef(new Set<string>());
  const apiSource: ImportInput['source'] = what === 'XML' ? 'TALLY_XML' : what === 'LEDGERS' ? 'SHEET_LEDGERS' : 'SHEET_BILLS';
  const src = SOURCES.find((s) => s.key === source)!;

  function resetFlow() {
    seq.current++;
    suggested.current = new Set();
    setFile(null); setSheet(null); setLedgerMap(null); setBillMap(null); setPreview(null);
    setDecisions(emptyDecisions()); setChoices({}); setFileError(null);
    readSheet.reset(); previewM.reset(); runM.reset();
  }

  const buildInput = (d: Decisions, f: UploadedFile, lm: LedgerMap | null, bm: BillMap | null): ImportInput => ({
    source: apiSource, file: f, ledgerMapping: apiSource === 'SHEET_LEDGERS' ? lm : null, billMapping: apiSource === 'SHEET_BILLS' ? bm : null, decisions: d,
  });

  /** Ask the API what the import would do; only the latest answer counts. */
  async function runPreview(d: Decisions, at: { f: UploadedFile; lm: LedgerMap | null; bm: BillMap | null }) {
    const my = ++seq.current;
    try {
      const p = await previewM.mutateAsync(buildInput(d, at.f, at.lm, at.bm));
      if (my !== seq.current) return;
      setChoices((c) => mergePartyChoices(c, p));
      setPreview(p);
      // Groups the file names that we could guess: fill the guess in (the select shows it) and look again.
      const guessed = p.unknownGroups.filter((u) => !u.chosen && u.suggestion && !(u.name in d.groupMap) && !suggested.current.has(u.name));
      for (const u of p.unknownGroups) suggested.current.add(u.name);
      if (guessed.length) {
        const next = { ...d, groupMap: { ...d.groupMap, ...Object.fromEntries(guessed.map((u) => [u.name, u.suggestion as string])) } };
        setDecisions(next);
        void runPreview(next, at);
      }
    } catch {
      /* shown from previewM.error */
    }
  }

  const changeDecisions = (d: Decisions) => {
    setDecisions(d);
    if (file) void runPreview(d, { f: file, lm: ledgerMap, bm: billMap });
  };

  function onFile(f: UploadedFile) {
    resetFlow();
    setResult(null);
    setFile(f);
    if (what === 'XML') {
      void runPreview(emptyDecisions(), { f, lm: null, bm: null });
      return;
    }
    readSheet.mutate({ file: f }, {
      onSuccess: (data) => {
        setSheet(data);
        if (what === 'LEDGERS') setLedgerMap(ledgerMapFor(data, null, 'ledgers'));
        else setBillMap(billMapFor(data, null));
      },
    });
  }

  const mapProblem = what === 'LEDGERS' ? (ledgerMap ? ledgerMapProblem(ledgerMap) : null) : what === 'BILLS' ? (billMap ? billMapProblem(billMap) : null) : null;
  const stage: 'pick' | 'map' | 'preview' = preview ? 'preview' : sheet ? 'map' : 'pick';
  const t = preview?.totals;
  const busyPreview = previewM.isPending;
  const canImport = !!preview && !preview.errors.length && !busyPreview && !!file;

  return (
    <div className="flex flex-col gap-5">
      {status && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Figure label="Ledgers with an opening balance" value={status.ledgersWithOpening} sub={`${plural(status.ledgers, 'ledger')} in all · ${plural(status.partiesWithOpening, 'party', 'parties')} with an opening`} />
          <Figure label="Opening bills: customers" value={status.openingBills.invoices} sub={inr(status.openingBills.invoiceTotal)} />
          <Figure label="Opening bills: suppliers" value={status.openingBills.supplierBills} sub={inr(status.openingBills.supplierBillTotal)} />
          <Figure label="Difference in opening balances" value={money(status.openingDifference)} tone={isZero(status.openingDifference) ? 'ok' : 'warn'}
            sub={`Ledgers ${money(status.openingTotal)} + opening stock ${inr(status.openingStock)}`} />
        </div>
      )}
      {status?.lastImport && (
        <p className="text-sm text-muted">Last import {formatDateTime(status.lastImport.at)}{status.lastImport.by ? ` by ${status.lastImport.by}` : ''}: {status.lastImport.summary}</p>
      )}
      {status && !status.booksFrom && <Alert tone="warn">Set the books start date first (step 1): the opening balances are as on that date.</Alert>}
      {status?.openingsLocked && <Alert tone="warn">The books are locked up to {tallyDate(status.lockedUntil)}, which includes the opening balances. Remove the lock in step 4 before importing.</Alert>}

      <div>
        <p className="mb-2 text-sm font-semibold text-navy">Where are your books now?</p>
        <div role="radiogroup" aria-label="Where are your books now" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {SOURCES.map((s) => (
            <button key={s.key} type="button" role="radio" aria-checked={source === s.key}
              onClick={() => { if (s.key === source) return; resetFlow(); setSource(s.key); setWhat(s.whats[0]![0]); }}
              className={cn('rounded-lg border px-3 py-2 text-left', source === s.key ? 'border-teal bg-aqua-50 ring-1 ring-teal' : 'border-line bg-white hover:bg-aqua-50')}>
              <span className="block text-sm font-semibold text-ink">{s.label}</span>
              <span className="block text-xs text-muted">{s.hint}</span>
            </button>
          ))}
        </div>
      </div>
      {src.whats.length > 1 && (
        <div>
          <p className="mb-2 text-sm font-semibold text-navy">What is in the file?</p>
          <Segmented label="What is in the file" value={what} options={src.whats} onChange={(w) => { if (w === what) return; resetFlow(); setWhat(w); }} />
        </div>
      )}
      <Instructions source={source} what={what} booksFrom={status?.booksFrom ?? null} />

      <div className="flex flex-wrap items-center gap-3">
        <FilePicker
          accept={what === 'XML' ? '.xml,text/xml,application/xml' : '.xlsx,.xls,.csv'}
          label={file ? 'Choose another file' : what === 'XML' ? 'Upload the XML file' : 'Upload the Excel / CSV file'}
          variant={file ? 'secondary' : 'primary'}
          busy={readSheet.isPending || (busyPreview && !preview)}
          onFile={onFile} onError={setFileError}
        />
        {file && <span className="flex items-center gap-1.5 text-sm text-ink"><FileText className="size-4 text-muted" aria-hidden />{file.fileName}</span>}
        {file && <Button variant="ghost" size="sm" onClick={resetFlow}><RotateCcw className="size-4" aria-hidden /> Start over</Button>}
      </div>
      {fileError && <Alert>{fileError}</Alert>}
      {readSheet.error && <Alert>{errorMessage(readSheet.error)}</Alert>}
      {stage === 'pick' && previewM.error && <Alert>{errorMessage(previewM.error)}</Alert>}

      {stage === 'map' && sheet && (
        <div className="flex flex-col gap-4 rounded-lg border border-line px-4 py-4">
          {what === 'LEDGERS' && ledgerMap && <LedgerMappingForm data={sheet} value={ledgerMap} onChange={setLedgerMap} mode="ledgers" groups={groups} />}
          {what === 'BILLS' && billMap && <BillMappingForm data={sheet} value={billMap} onChange={setBillMap} />}
          {mapProblem && <p className="text-sm text-warn">{mapProblem}</p>}
          {previewM.error && <Alert>{errorMessage(previewM.error)}</Alert>}
          <div>
            <Button loading={busyPreview} disabled={!!mapProblem || !file}
              onClick={() => file && void runPreview(decisions, { f: file, lm: ledgerMap, bm: billMap })}>
              See what will be imported
            </Button>
            <span className="ml-3 text-xs text-muted">Nothing is saved yet.</span>
          </div>
        </div>
      )}

      {stage === 'preview' && preview && file && (
        <div className="flex flex-col gap-4 rounded-lg border border-line px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-navy">Preview: {preview.fileName}</h3>
            {sheet && <Button variant="secondary" size="sm" onClick={() => { seq.current++; setPreview(null); previewM.reset(); }}><ArrowLeft className="size-4" aria-hidden /> Change the columns</Button>}
          </div>
          {previewM.error && <Alert>{errorMessage(previewM.error)}</Alert>}
          <ImportPreview preview={preview} decisions={decisions} onDecisions={changeDecisions} groups={groups} partyChoices={choices} updating={busyPreview} />
          <div className="flex flex-col gap-2 border-t border-line pt-4">
            {t && (
              <p className="text-sm text-ink">
                This will create {plural(t.create, 'ledger')} and update {t.update}, add {plural(t.customersNew, 'customer')} and {plural(t.suppliersNew, 'supplier')}
                {t.bills ? `, and bring in ${plural(t.bills, 'opening bill')}` : ''}. Importing the same file again changes nothing.
              </p>
            )}
            {runM.error && <Alert>{errorMessage(runM.error)}</Alert>}
            <div className="flex flex-wrap items-center gap-3">
              <Button loading={runM.isPending} disabled={!canImport}
                onClick={() => {
                  const fileName = file.fileName;
                  runM.mutate(buildInput(decisions, file, ledgerMap, billMap), {
                    onSuccess: (r) => { resetFlow(); setResult({ fileName, r }); onImported(); },
                  });
                }}>
                Import
              </Button>
              {preview.errors.length > 0 && <span className="text-sm text-danger">Fix the problems listed at the top of the preview first.</span>}
            </div>
          </div>
        </div>
      )}

      {result && <ImportDone fileName={result.fileName} r={result.r} />}
    </div>
  );
}

function ImportDone({ fileName, r }: { fileName: string; r: ImportResult }) {
  return (
    <Alert tone="ok">
      <p className="font-semibold">Imported {fileName}.</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        <li>Ledgers: {r.ledgersCreated} created, {r.ledgersUpdated} updated, {r.ledgersUnchanged} unchanged.</li>
        <li>New customers: {r.customersCreated}. New suppliers: {r.suppliersCreated}.</li>
        <li>Opening bills: {r.billsCreated} added, {r.billsUpdated} updated, {r.billsRemoved} removed{r.billsKept ? `, ${r.billsKept} kept (already received / paid against)` : ''}.</li>
        <li>{r.booksDifference === 0 ? 'The opening trial balance agrees: no difference in opening balances.' : <>Difference in opening balances (ledger openings + opening stock): {money(r.booksDifference)}. The migration check in step 3 shows where it comes from.</>}</li>
      </ul>
      <p className="mt-1">Next: load the pending bills if you have them, then run the migration check (step 3).</p>
    </Alert>
  );
}
