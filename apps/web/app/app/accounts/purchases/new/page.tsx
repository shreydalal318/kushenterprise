import type { Metadata } from 'next';
import { Suspense } from 'react';
import { NewPurchaseBill } from '@/components/accounts/purchases/bill-form';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'New purchase bill' };
export default async function Page() { await requirePermission('MANAGE_ACCOUNTS'); return <Suspense><NewPurchaseBill /></Suspense>; }
