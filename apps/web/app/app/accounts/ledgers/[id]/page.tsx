import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { LedgerAccount } from '@/components/accounts/books/ledger-account';

export const metadata: Metadata = { title: 'Ledger' };
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  const { from, to } = await searchParams;
  return <LedgerAccount id={(await params).id} from={from} to={to} />;
}
