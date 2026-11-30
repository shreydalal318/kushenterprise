import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { ImportHome } from '@/components/import/import-home';

export const metadata: Metadata = { title: 'Import from Excel' };

export default async function ImportPage() {
  await requirePermission('MANAGE_PRODUCTS', 'MANAGE_STOCK');
  return <ImportHome />;
}
