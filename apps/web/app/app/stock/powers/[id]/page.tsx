import type { Metadata } from 'next';
import { requireStaff } from '@/lib/session';
import { PowerGridView } from '@/components/stock/power-grid';

export const metadata: Metadata = { title: 'Power grid' };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  return <PowerGridView id={(await params).id} />;
}
