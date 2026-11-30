import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { CashBankBook } from '@/components/accounts/books/books';

export const metadata: Metadata = { title: 'Cash / Bank Book' };
export default async function Page({ searchParams }: { searchParams: Promise<{ kind?: string; from?: string; to?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  const { kind, from, to } = await searchParams;
  return <CashBankBook key={kind ?? ''} kind={kind} from={from} to={to} />;
}
