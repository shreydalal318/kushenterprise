import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { DayBook } from '@/components/accounts/books/daybook';

export const metadata: Metadata = { title: 'Day Book' };
export default async function Page({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; type?: string; ledgerId?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  const { from, to, type, ledgerId } = await searchParams;
  return <DayBook from={from} to={to} type={type} ledgerId={ledgerId} />;
}
