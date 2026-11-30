import type { Metadata } from 'next';
import { SetupScreen } from '@/components/accounts/setup/setup-screen';
import { requireOwner } from '@/lib/session';

export const metadata: Metadata = { title: 'Accounts setup' };

export default async function Page() {
  await requireOwner();
  return <SetupScreen />;
}
