import type { Metadata } from 'next';
import { SupplierPayablesScreen } from '@/components/accounts/purchases/payables';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'Supplier account' };
export default async function Page({ params }: { params: Promise<{ supplierId: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  return <SupplierPayablesScreen supplierId={(await params).supplierId} />;
}
