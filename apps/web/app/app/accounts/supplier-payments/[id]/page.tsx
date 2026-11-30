import type { Metadata } from 'next';
import { SupplierPaymentDetail } from '@/components/accounts/purchases/payment-detail';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'Supplier payment' };
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS');
  return <SupplierPaymentDetail id={(await params).id} saved={(await searchParams).saved === '1'} />;
}
