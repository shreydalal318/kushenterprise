import type { Metadata } from 'next';
import { BankReconciliation } from '@/components/accounts/setup/bank-reco';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'Bank reconciliation' };

export default async function Page() {
  await requirePermission('MANAGE_ACCOUNTS');
  return <BankReconciliation />;
}
