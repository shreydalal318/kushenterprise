import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SupplierPaymentsScreen } from '@/components/accounts/purchases/payment-list';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'Supplier payments' };
export default async function Page() { await requirePermission('VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS'); return <Suspense><SupplierPaymentsScreen /></Suspense>; }
