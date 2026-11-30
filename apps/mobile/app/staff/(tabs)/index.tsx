import { OwnerHome } from '@/components/owner-home';
import { StaffHome } from '@/components/staff-home';
import { useAuth } from '@/lib/auth';

/**
 * The first tab is Home for everyone. The owner's shows the whole business (sales, money, stock); every
 * other staff member's starts with what they have to deliver, then today's orders, surgeries and stock.
 */
export default function Home() {
  const { me } = useAuth();
  return me?.role === 'OWNER' ? <OwnerHome /> : <StaffHome />;
}
