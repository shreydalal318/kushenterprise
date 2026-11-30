import { addDays, istDateString } from '@kush/core';
import { prisma } from '@kush/db';
import { beforeAll, describe, expect, it } from 'vitest';
import { runSurgeryReminders } from '../src/services/reminders';
import { callerFor, makeUser, randomMobile, tag } from './helpers';

const today = istDateString();
let owner: Awaited<ReturnType<typeof makeUser>>;
let rider: Awaited<ReturnType<typeof makeUser>>; // delivery person: no order permissions
let clerk: Awaited<ReturnType<typeof makeUser>>; // order team
let cust: string;
let gel: string;
const api = async (u = owner) => (await callerFor(u.id)).api;
const titles = async (userId: string, orderId: string) =>
  (await prisma.notification.findMany({ where: { userId, link: `/app/orders/${orderId}`, channel: 'IN_APP' }, select: { title: true, body: true } }));

beforeAll(async () => {
  await prisma.state.upsert({ where: { code: '24' }, create: { code: '24', name: 'Gujarat', shortCode: 'GJ' }, update: {} });
  owner = await makeUser('OWNER');
  rider = await makeUser('EMPLOYEE', { mobile: randomMobile() });
  clerk = await makeUser('EMPLOYEE', { permissions: ['VIEW_ORDERS', 'CREATE_ORDERS'] });
  const a = await api();
  const categoryId = (await a.settings.createCategory({ name: `Rem ${tag()}` })).id;
  const p = await a.products.create({ code: `RM${tag()}`.toUpperCase(), name: 'Reminder Gel', categoryId, hsnCode: '30049099', gstRate: 12, unit: 'pcs', defaultRate: 400, mrp: 600, purchaseCost: 200 });
  gel = (await a.products.get({ id: p.id })).variants[0]!.id;
  cust = (await a.customers.create({ type: 'HOSPITAL', name: `Surgery Eye ${tag()}`, stateCode: '24', mobile: randomMobile(), paymentTermsDays: 30, billingAddress: { line1: 'Alkapuri', city: 'Vadodara', pincode: '390005', stateCode: '24' } })).id;
});

describe('surgery reminders', () => {
  it('tells the delivery person first and the order team, once per stage, only for orders not delivered', async () => {
    const a = await api();
    const soon = await a.orders.create({ customerId: cust, assignedToId: rider.id, surgeryDate: addDays(today, 1), lines: [{ variantId: gel, qty: 1 }] });
    const later = await a.orders.create({ customerId: cust, assignedToId: rider.id, surgeryDate: addDays(today, 5), lines: [{ variantId: gel, qty: 1 }] });
    const done = await a.orders.create({ customerId: cust, surgeryDate: today, lines: [{ variantId: gel, qty: 1 }] });
    await prisma.salesOrder.update({ where: { id: done.id }, data: { status: 'DELIVERED' } });

    await runSurgeryReminders(prisma, { force: true });

    const forRider = await titles(rider.id, soon.id);
    expect(forRider.map((n) => n.title)).toContain(`You're delivering — Surgery tomorrow: ${soon.number}`);
    expect(forRider.find((n) => n.title.startsWith("You're delivering"))!.body).toContain('Make the invoice and send it out today');
    expect(forRider.some((n) => n.title === `Surgery tomorrow: ${soon.number}`)).toBe(false); // not twice
    for (const u of [owner, clerk]) {
      const t = await titles(u.id, soon.id);
      const n = t.find((x) => x.title === `Surgery tomorrow: ${soon.number}`);
      expect(n?.body).toContain('not invoiced yet');
      expect(n?.body).toContain(`delivery by ${rider.name}`);
    }
    // A phone push is queued too.
    expect(await prisma.notification.count({ where: { userId: rider.id, channel: 'PUSH', title: `You're delivering — Surgery tomorrow: ${soon.number}` } })).toBe(1);

    // Far away, or already delivered: nothing.
    expect(await prisma.notification.count({ where: { link: `/app/orders/${later.id}`, title: { contains: 'Surgery' } } })).toBe(0);
    expect(await prisma.notification.count({ where: { link: `/app/orders/${done.id}`, title: { contains: 'Surgery' } } })).toBe(0);

    // Running again sends nothing new.
    const before = await prisma.notification.count({ where: { link: `/app/orders/${soon.id}`, title: { contains: 'Surgery' } } });
    await runSurgeryReminders(prisma, { force: true });
    expect(await prisma.notification.count({ where: { link: `/app/orders/${soon.id}`, title: { contains: 'Surgery' } } })).toBe(before);
  });

  it('says when nobody is assigned to deliver, and stays quiet at night', async () => {
    const a = await api();
    const o = await a.orders.create({ customerId: cust, surgeryDate: today, lines: [{ variantId: gel, qty: 1 }] });
    // 11 pm in India: no reminders.
    const night = await runSurgeryReminders(prisma, { now: new Date(`${today}T17:30:00.000Z`) });
    expect(night.quiet).toBe(true);
    expect(await prisma.notification.count({ where: { link: `/app/orders/${o.id}`, title: { contains: 'Surgery' } } })).toBe(0);
    await runSurgeryReminders(prisma, { force: true });
    const n = (await titles(clerk.id, o.id)).find((x) => x.title === `Surgery today: ${o.number}`);
    expect(n?.body).toContain('nobody assigned to deliver');
  });
});
