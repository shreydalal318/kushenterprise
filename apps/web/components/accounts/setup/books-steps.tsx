'use client';
import { useState } from 'react';
import { Lock, LockOpen } from 'lucide-react';
import { addDays, financialYear, tallyDate } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc } from '@/lib/trpc';
import { dateInput, type Status } from './common';

const quickBtn = (on: boolean) => cn('h-9 rounded-lg border px-3 text-sm', on ? 'border-teal bg-aqua-100 font-semibold text-navy' : 'border-line bg-white text-muted hover:text-ink');

/** Step 1: the day the opening balances are as on. */
export function BooksStartStep({ status, onSaved }: { status: Status; onSaved: () => void }) {
  const fy = Number(financialYear(status.today).slice(0, 4));
  const [date, setDate] = useState(status.booksFrom ?? `${fy}-04-01`);
  const [saved, setSaved] = useState<string | null>(null);
  const m = trpc.accountsSetup.setBooksFrom.useMutation({ onSuccess: (r) => { setSaved(r.booksFrom); onSaved(); } });
  const quick: [string, string][] = [[`1 April ${fy}`, `${fy}-04-01`], [`1 April ${fy - 1}`, `${fy - 1}-04-01`]];
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-3 sm:grid-cols-2">
        <div><dt className="text-xs text-muted">The books start on</dt><dd className="text-lg font-semibold text-navy">{status.booksFrom ? tallyDate(status.booksFrom) : 'Not set yet'}</dd></div>
        <div><dt className="text-xs text-muted">First entry in the books</dt><dd className="text-lg font-semibold text-navy">{status.firstVoucherDate ? tallyDate(status.firstVoucherDate) : 'No entries yet'}</dd></div>
      </dl>
      <p className="text-sm text-muted">
        Opening balances are as on this date: usually 1 April of the year you start using this system. It can always move earlier; it can’t move after the first entry already in the books, or into a locked period.
      </p>
      {status.openingsLocked && <Alert tone="warn">The books are locked up to {tallyDate(status.lockedUntil)}, which includes the books start. Remove the lock in step 4 to change it.</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        {quick.map(([label, d]) => <button key={d} type="button" className={quickBtn(date === d)} onClick={() => { setDate(d); setSaved(null); m.reset(); }}>{label}</button>)}
        <label className="flex items-center gap-2 text-sm text-muted">Date
          <input type="date" className={dateInput} value={date} onChange={(e) => { setDate(e.target.value); setSaved(null); m.reset(); }} aria-label="Books start date" />
        </label>
        <Button loading={m.isPending} disabled={!date || date === status.booksFrom || status.openingsLocked} onClick={() => m.mutate({ date })}>
          {status.booksFrom ? 'Change the start date' : 'Set the start date'}
        </Button>
      </div>
      {m.error && <Alert>{errorMessage(m.error)}</Alert>}
      {saved && !m.error && <Alert tone="ok">Saved. The books start on {tallyDate(saved)}; opening balances are as on that date.</Alert>}
    </div>
  );
}

/** Step 4: lock the books up to a date (after filing GST for a month), or remove the lock. */
export function LockStep({ status, onSaved }: { status: Status; onSaved: () => void }) {
  const lastMonthEnd = addDays(`${status.today.slice(0, 8)}01`, -1);
  const [date, setDate] = useState(status.lockedUntil ?? lastMonthEnd);
  const [confirm, setConfirm] = useState<'lock' | 'unlock' | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const m = trpc.accountsSetup.setLock.useMutation({
    onSuccess: (r) => { setConfirm(null); setDone(r.lockedUntil ? `The books are locked up to ${tallyDate(r.lockedUntil)}.` : 'The lock is removed. Every date is open for entries again.'); onSaved(); },
  });
  const coversOpenings = !!status.booksFrom && date >= status.booksFrom;
  const invalid = !date || date > status.today;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 text-lg font-semibold text-navy">
        {status.lockedUntil ? <><Lock className="size-5" aria-hidden /> Locked up to {tallyDate(status.lockedUntil)}</> : <><LockOpen className="size-5 text-muted" aria-hidden /> Not locked</>}
      </div>
      <p className="text-sm text-muted">
        After filing GST for a month, lock up to its last day: nothing dated on or before it can be entered, changed or cancelled until you unlock.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={quickBtn(date === lastMonthEnd)} onClick={() => { setDate(lastMonthEnd); setDone(null); }}>End of last month ({tallyDate(lastMonthEnd)})</button>
        <label className="flex items-center gap-2 text-sm text-muted">Lock up to
          <input type="date" className={dateInput} value={date} max={status.today} onChange={(e) => { setDate(e.target.value); setDone(null); }} aria-label="Lock the books up to" aria-invalid={invalid} />
        </label>
        <Button disabled={invalid || date === status.lockedUntil} onClick={() => { m.reset(); setConfirm('lock'); }}><Lock className="size-4" aria-hidden /> Lock the books</Button>
        {status.lockedUntil && <Button variant="danger" onClick={() => { m.reset(); setConfirm('unlock'); }}><LockOpen className="size-4" aria-hidden /> Remove the lock</Button>}
      </div>
      {date > status.today && <p className="text-sm text-danger">The books can’t be locked beyond today.</p>}
      {coversOpenings && !invalid && <p className="text-sm text-warn">This date is on or after the books start ({tallyDate(status.booksFrom)}): the opening balances get locked too, so no more imports until you unlock.</p>}
      {done && <Alert tone="ok">{done}</Alert>}

      <Dialog
        open={confirm !== null} onClose={() => setConfirm(null)} size="sm"
        title={confirm === 'unlock' ? 'Remove the lock?' : `Lock the books up to ${tallyDate(date)}?`}
        description={confirm === 'unlock'
          ? `Entries dated up to ${tallyDate(status.lockedUntil)} can be entered, changed and cancelled again.`
          : `Nothing dated on or before ${tallyDate(date)} can be entered, changed or cancelled until you unlock.`}
        footer={<>
          <Button variant="secondary" onClick={() => setConfirm(null)}>Back</Button>
          {confirm === 'unlock'
            ? <Button variant="danger" loading={m.isPending} onClick={() => m.mutate({ date: null })}>Remove the lock</Button>
            : <Button loading={m.isPending} onClick={() => m.mutate({ date })}>Lock up to {tallyDate(date)}</Button>}
        </>}
      >
        {confirm === 'lock' && status.lockedUntil && date < status.lockedUntil && <p className="text-sm text-warn">This moves the lock back from {tallyDate(status.lockedUntil)}: the days after {tallyDate(date)} open again.</p>}
        {confirm === 'lock' && coversOpenings && <p className="text-sm text-warn">The opening balances get locked too.</p>}
        {m.error ? <div className="mt-2"><Alert>{errorMessage(m.error)}</Alert></div> : !(confirm === 'lock' && (coversOpenings || (status.lockedUntil && date < status.lockedUntil))) && <p className="text-sm text-muted">You can change this later.</p>}
      </Dialog>
    </div>
  );
}
