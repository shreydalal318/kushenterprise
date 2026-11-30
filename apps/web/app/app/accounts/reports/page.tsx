import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { ReportsIndex } from '@/components/accounts/books/final-accounts';

export const metadata: Metadata = { title: 'Reports' };
export default async function Page() { await requirePermission('VIEW_ACCOUNTS'); return <ReportsIndex />; }
