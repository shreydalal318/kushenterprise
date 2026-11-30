import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { GroupSummary } from '@/components/accounts/books/final-accounts';

export const metadata: Metadata = { title: 'Group Summary' };
export default async function Page({ searchParams }: { searchParams: Promise<{ group?: string; from?: string; to?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  const { group, from, to } = await searchParams;
  return <GroupSummary key={group ?? ''} group={group} from={from} to={to} />;
}
