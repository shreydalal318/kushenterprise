import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { ChartOfAccounts } from '@/components/accounts/books/chart';

export const metadata: Metadata = { title: 'Chart of accounts' };
export default async function Page() { await requirePermission('VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS'); return <ChartOfAccounts />; }
