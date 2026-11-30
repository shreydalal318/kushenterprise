import type { Metadata } from 'next';
import { PayablesScreen } from '@/components/accounts/purchases/payables';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'Payables' };
export default async function Page() { await requirePermission('VIEW_ACCOUNTS'); return <PayablesScreen />; }
