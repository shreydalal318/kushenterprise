import { Stack } from 'expo-router';
import { NotAllowed } from '@/components/admin/bits';
import { TodayTab } from '@/components/admin/report-tabs';
import { Screen } from '@/components/ui';
import { useCan } from '@/lib/auth';

/**
 * The numbers worth having in your pocket: sales today / this week / this month, money owed, orders waiting,
 * stock, most overdue. Charts, sales by product or customer, margins, GST and the Excel / Tally files are on
 * the website, where there is room to read them.
 */
export default function Reports() {
  const can = useCan();
  const title = <Stack.Screen options={{ title: 'Reports' }} />;
  if (!can('VIEW_ANALYTICS')) return <Screen>{title}<NotAllowed what="see reports" /></Screen>;
  return (
    <Screen>
      {title}
      <TodayTab />
    </Screen>
  );
}
