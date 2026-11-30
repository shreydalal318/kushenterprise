import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { ImportWizard } from '@/components/import/import-wizard';

export const metadata: Metadata = { title: 'Import opening stock' };

export default async function ImportStockPage() {
  await requirePermission('MANAGE_STOCK');
  return <ImportWizard kind="stock" />;
}
