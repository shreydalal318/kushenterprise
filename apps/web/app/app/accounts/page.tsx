import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { AccountsHome } from '@/components/accounts/books/home';

export const metadata: Metadata = { title: 'Accounts' };
export default async function Page() { await requirePermission('VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS'); return <AccountsHome />; }
