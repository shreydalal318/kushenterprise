import type { Metadata } from 'next';
import { requireStaff } from '@/lib/session';
import { ReceiptList } from '@/components/stock/receipts';

export const metadata: Metadata = { title: 'Receipts' };

export default async function ReceiptsPage() {
  await requireStaff();
  return <ReceiptList />;
}
