import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { ImportWizard } from '@/components/import/import-wizard';

export const metadata: Metadata = { title: 'Import item master' };

export default async function ImportItemsPage() {
  await requirePermission('MANAGE_PRODUCTS');
  return <ImportWizard kind="items" />;
}
