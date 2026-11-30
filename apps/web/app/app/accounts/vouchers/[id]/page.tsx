import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { VoucherDetail } from '@/components/accounts/books/voucher-detail';

export const metadata: Metadata = { title: 'Voucher' };
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  return <VoucherDetail id={(await params).id} saved={(await searchParams).saved === '1'} />;
}
