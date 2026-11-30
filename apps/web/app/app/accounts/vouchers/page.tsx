import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { VouchersHome } from '@/components/accounts/books/voucher-detail';

export const metadata: Metadata = { title: 'Vouchers' };
export default async function Page() { await requirePermission('VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS'); return <VouchersHome />; }
