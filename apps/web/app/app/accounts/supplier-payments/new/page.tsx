import type { Metadata } from 'next';
import { Suspense } from 'react';
import { NewSupplierPayment } from '@/components/accounts/purchases/payment-form';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'New supplier payment' };
export default async function Page() { await requirePermission('MANAGE_ACCOUNTS'); return <Suspense><NewSupplierPayment /></Suspense>; }
