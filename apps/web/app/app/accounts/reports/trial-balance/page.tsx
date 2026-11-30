import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { TrialBalance } from '@/components/accounts/books/final-accounts';

export const metadata: Metadata = { title: 'Trial Balance' };
export default async function Page({ searchParams }: { searchParams: Promise<{ asOf?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  return <TrialBalance asOf={(await searchParams).asOf} />;
}
