import type { Metadata } from 'next';
import { SetupScreen } from '@/components/accounts/setup/setup-screen';
import { requireOwner } from '@/lib/session';

export const metadata: Metadata = { title: 'Move books in' };

export default async function Page() {
  await requireOwner();
  return <SetupScreen />;
}
