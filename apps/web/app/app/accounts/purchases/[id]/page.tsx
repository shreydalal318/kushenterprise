import type { Metadata } from 'next';
import { PurchaseBillDetail } from '@/components/accounts/purchases/bill-detail';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'Purchase bill' };
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS');
  return <PurchaseBillDetail id={(await params).id} saved={(await searchParams).saved === '1'} />;
}
