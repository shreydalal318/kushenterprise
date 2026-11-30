import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/card';
import { DocBuilder } from '@/components/sales/doc-builder';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'New order' };
export default async function Page() {
  await requirePermission('CREATE_ORDERS');
  return <><PageHeader title="New order" /><DocBuilder mode="order" /></>;
}
