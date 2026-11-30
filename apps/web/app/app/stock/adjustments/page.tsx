import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { AdjustmentsList } from '@/components/stock/reports';

export const metadata: Metadata = { title: 'Adjustments' };
export default async function Page() { await requirePermission('MANAGE_STOCK'); return <AdjustmentsList />; }
