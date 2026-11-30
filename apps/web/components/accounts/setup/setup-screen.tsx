'use client';
import { useState } from 'react';
import { History, Landmark } from 'lucide-react';
import { Alert, PageHeader } from '@/components/ui/card';
import { LinkButton } from '@/components/ui/link-button';
import { errorMessage } from '@/lib/errors';
import { trpc } from '@/lib/trpc';
import { BooksStartStep, LockStep } from './books-steps';
import { AUDIT, BANK, Step } from './common';
import { ImportStep } from './import-step';
import { MigrationCheck, type MigrationResult } from './migration-check';

/** "Move your books in": the checklist an accountant follows to bring the books over from Tally, Marg or Busy. */
export function SetupScreen() {
  const status = trpc.accountsSetup.status.useQuery();
  const groups = trpc.accountsSetup.groups.useQuery(undefined, { staleTime: Infinity });
  const utils = trpc.useUtils();
  const [checked, setChecked] = useState<MigrationResult | null>(null);
  const refresh = () => { void utils.accountsSetup.status.invalidate(); };
  const s = status.data;

  const step1 = !!s?.booksFrom;
  const step2 = !!s && (!!s.lastImport || s.ledgersWithOpening > 0);
  const step3 = !!checked && checked.compared && checked.totals.differences === 0 && !checked.parties.some((p) => p.status === 'CHECK');
  const step4 = !!s?.lockedUntil;
  const done = [step1, step2, step4].filter(Boolean).length;

  return (
    <>
      <PageHeader
        title="Accounts setup"
        actions={(
          <div className="flex flex-wrap gap-2">
            <LinkButton variant="secondary" href={BANK}><Landmark className="size-4" aria-hidden /> Bank reconciliation</LinkButton>
            <LinkButton variant="secondary" href={AUDIT}><History className="size-4" aria-hidden /> Audit trail</LinkButton>
          </div>
        )}
      />
      {status.error && <div className="mb-4"><Alert>{errorMessage(status.error)}</Alert></div>}
      {!s && !status.error && <p className="text-sm text-muted">Loading…</p>}
      {s && (
        <div className="flex flex-col gap-5">
          <p className="text-sm text-muted">{done} of 3 steps done</p>
          <Step n={1} title="Books start date" state={step1 ? 'done' : 'todo'}>
            <BooksStartStep status={s} onSaved={refresh} />
          </Step>
          <Step n={2} title="Opening balances" state={step2 ? 'done' : 'todo'}>
            <ImportStep status={s} groups={groups.data ?? []} onImported={refresh} />
          </Step>
          <Step n={3} title="Migration check" state={step3 ? 'done' : 'optional'}>
            <MigrationCheck booksFrom={s.booksFrom} onChecked={setChecked} />
          </Step>
          <Step n={4} title="Books lock" state={step4 ? 'done' : 'todo'}>
            <LockStep status={s} onSaved={refresh} />
          </Step>
        </div>
      )}
    </>
  );
}
