import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PurchaseBillsScreen } from '@/components/accounts/purchases/bill-list';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'Purchase bills' };
export default async function Page() { await requirePermission('VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS'); return <Suspense><PurchaseBillsScreen /></Suspense>; }
