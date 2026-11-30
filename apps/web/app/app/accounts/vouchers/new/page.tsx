import type { Metadata } from 'next';
import { MANUAL_VOUCHER_TYPES, type ManualVoucherType } from '@kush/core';
import { requirePermission } from '@/lib/session';
import { VoucherEntry } from '@/components/accounts/books/voucher-entry';

export const metadata: Metadata = { title: 'New voucher' };
export default async function Page({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  await requirePermission('MANAGE_ACCOUNTS');
  const t = (await searchParams).type?.toUpperCase() ?? 'PAYMENT';
  const type: ManualVoucherType = (MANUAL_VOUCHER_TYPES as readonly string[]).includes(t) ? (t as ManualVoucherType) : 'PAYMENT';
  return <VoucherEntry key={type} type={type} />;
}
