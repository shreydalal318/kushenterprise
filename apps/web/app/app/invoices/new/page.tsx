import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/card';
import { BuilderFromOrder } from '@/components/sales/order-prefill';
import { requirePermission } from '@/lib/session';

export const metadata: Metadata = { title: 'New tax invoice' };

export default async function NewInvoicePage({ searchParams }: { searchParams: Promise<{ order?: string; next?: string }> }) {
  await requirePermission('CREATE_TAX_INVOICE');
  const { order, next } = await searchParams;
  return (
    <>
      <PageHeader title="New tax invoice" />
      <BuilderFromOrder mode="invoice" orderId={order ?? null} thenDispatch={next === 'dispatch'} />
    </>
  );
}
