import { addDays, daysUntil, istDateString } from '@kush/core';
import type { Db } from '@kush/db';
import { notify, orderStaffIds } from '../notify';
import { dayToDate, isoDay } from './num';

/** Orders still to reach the hospital. */
const OPEN = ['PLACED', 'CONFIRMED', 'PACKED', 'DISPATCHED', 'ON_HOLD'] as const;
const WHERE: Record<string, string> = { PLACED: 'not invoiced yet', CONFIRMED: 'not invoiced yet', PACKED: 'invoiced, not sent out yet', DISPATCHED: 'on the way, not delivered yet', ON_HOLD: 'on hold' };
const TODO: Record<string, string> = {
  PLACED: 'Make the invoice and send it out today.', CONFIRMED: 'Make the invoice and send it out today.',
  PACKED: 'Send it out today.', DISPATCHED: 'Make sure it is delivered before the surgery.', ON_HOLD: 'Sort out the hold today.',
};
const when = (days: number) => (days <= 0 ? 'Surgery today' : days === 1 ? 'Surgery tomorrow' : `Surgery in ${days} days`);

const istHour = (d: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(d));

/**
 * Surgery coming up but the order isn't delivered: remind 2 days before, the day before and on the day,
 * once each. The person delivering it is told first, with what to do; the rest of the order team and the
 * owner get the same alert. Quiet at night (before 8 am / after 9 pm IST). Safe to run as often as you like.
 */
export async function runSurgeryReminders(db: Db, opts: { now?: Date; force?: boolean } = {}) {
  const now = opts.now ?? new Date();
  const hour = istHour(now);
  if (!opts.force && (hour < 8 || hour >= 21)) return { checked: 0, reminded: 0, quiet: true };
  const today = istDateString(now);
  const orders = await db.salesOrder.findMany({
    where: { status: { in: [...OPEN] }, surgeryDate: { not: null, gte: dayToDate(today)!, lte: dayToDate(addDays(today, 2))! } },
    include: {
      customer: { select: { name: true } },
      assignedTo: { select: { id: true, name: true } },
      dispatches: { where: { deliveredAt: null, deliveryPersonId: { not: null } }, select: { deliveryPersonId: true, deliveryPersonName: true } },
    },
    orderBy: { surgeryDate: 'asc' },
  });
  if (!orders.length) return { checked: 0, reminded: 0, quiet: false };
  const team = await orderStaffIds(db);
  let reminded = 0;
  for (const o of orders) {
    const days = daysUntil(isoDay(o.surgeryDate)!, today);
    const title = `${when(days)}: ${o.number}`;
    const link = `/app/orders/${o.id}`;
    // Once per order per stage (2 days / tomorrow / today): both versions of the title end the same way.
    const already = await db.notification.findFirst({ where: { link, title: { endsWith: title }, channel: 'IN_APP' }, select: { id: true } });
    if (already) continue;
    const deliverers = new Set([o.assignedTo?.id, ...o.dispatches.map((d) => d.deliveryPersonId)].filter((x): x is string => !!x));
    const who = o.dispatches[0]?.deliveryPersonName ?? o.assignedTo?.name ?? null;
    const where = WHERE[o.status] ?? 'not delivered yet';
    if (deliverers.size) {
      await notify(db, { userIds: [...deliverers], title: `You're delivering — ${title}`, body: `${o.customer.name} · ${where}. ${TODO[o.status] ?? ''}`.trim(), link, channels: ['PUSH'] });
    }
    await notify(db, { userIds: team.filter((id) => !deliverers.has(id)), title, body: `${o.customer.name} · ${where} · ${who ? `delivery by ${who}` : 'nobody assigned to deliver'}`, link, channels: ['PUSH'] });
    reminded++;
  }
  return { checked: orders.length, reminded, quiet: false };
}

let started = false;
/**
 * Start the in-process schedule (the web server calls this once at start-up): a check shortly after start
 * and every 20 minutes. On a host that sleeps when idle, also call /api/jobs/reminders from a scheduler.
 */
export function startSurgeryReminderSchedule(db: Db) {
  if (started) return;
  started = true;
  const run = () => void runSurgeryReminders(db).catch((e) => console.error('[reminders] surgery check failed', e));
  setTimeout(run, 30_000).unref?.();
  setInterval(run, 20 * 60_000).unref?.();
}
