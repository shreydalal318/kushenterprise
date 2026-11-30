import type { Metadata } from 'next';
import { requireStaff } from '@/lib/session';
import { PowerModels } from '@/components/stock/power-grid';

export const metadata: Metadata = { title: 'Power grid' };
export default async function Page() { await requireStaff(); return <PowerModels />; }
