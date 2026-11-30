import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Bell } from '@/components/bell';
import { useAuth, useCan } from '@/lib/auth';
import { trpc } from '@/lib/trpc';
import { C } from '@/lib/theme';

/**
 * Home (everyone: the owner's business view, or my deliveries first for staff), Orders (anyone who can see
 * orders), Stock, More. The first tab is always "index", so the app opens on Home.
 */
export default function StaffTabs() {
  const { me } = useAuth();
  const can = useCan();
  const seesOrders = can('VIEW_ORDERS');
  const owner = me?.role === 'OWNER';
  // The Home badge: orders out with me to deliver right now.
  const mine = trpc.deliveries.mine.useQuery(undefined, { enabled: !!me && !owner, refetchInterval: 120_000 });
  const unread = trpc.notifications.unreadCount.useQuery(undefined, { refetchInterval: 120_000 });
  const icon = (name: keyof typeof Ionicons.glyphMap) => ({ color, size }: { color: unknown; size: number }) => <Ionicons name={name} color={color as string} size={size} />;
  return (
    // The bell sits at the top of every tab, so a new order is seen wherever you are.
    <Tabs screenOptions={{ tabBarActiveTintColor: C.teal700, tabBarLabelStyle: { fontSize: 12, fontWeight: '600' }, headerTintColor: C.navy, headerTitleStyle: { fontWeight: '700' }, sceneStyle: { backgroundColor: C.canvas }, headerRight: () => <Bell /> }}>
      <Tabs.Screen name="index" options={{ title: 'Home', tabBarIcon: icon('home-outline'), tabBarBadge: (!owner && mine.data?.length) || undefined }} />
      <Tabs.Screen name="orders" options={seesOrders ? { title: 'Orders', tabBarIcon: icon('cube-outline') } : { href: null, title: 'Orders' }} />
      <Tabs.Screen name="stock" options={{ title: 'Stock', tabBarIcon: icon('layers-outline') }} />
      <Tabs.Screen name="more" options={{ title: 'More', tabBarIcon: icon('menu-outline'), tabBarBadge: unread.data || undefined }} />
    </Tabs>
  );
}
