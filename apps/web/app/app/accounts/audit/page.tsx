import type { Metadata } from 'next';
import { AuditTrail } from '@/components/accounts/setup/audit-trail';
import { requireOwner } from '@/lib/session';

export const metadata: Metadata = { title: 'Accounting audit trail' };

export default async function Page() {
  await requireOwner();
  return <AuditTrail />;
}
