import { TRPCError } from '@trpc/server';
import { canMoveTo, CUSTOMER_ORDER_STATUS_LABEL, ORDER_STATUS_LABEL, orderStep, type DispatchMethod, type OrderStatus } from '@kush/core';
import type { Tx } from '@kush/db';
import { logActivity } from '../activity';
import { dayToDate } from '../num';
import { nextDocNumber } from '../numbering';
import { resolveCustomerPrices } from '../pricing';
import { loadVariant } from '../stock';
import { customerForDocument } from './common';
import { notify, notifyCustomer, orderStaffIds } from '../../notify';
import { getSettings, settingsView } from '../settings';

export interface OrderInput {
  customerId: string;
  forDoctorId?: string | null;
  shippingAddressId?: string | null;
  customerNote?: string | null;
  patientName?: string | null;
  surgeryDate?: string | null;
  assignedToId?: string | null;
  source: 'PORTAL' | 'MOBILE_APP' | 'STAFF';
  clientRequestId?: string | null;
  lines: { variantId: string; qty: number }[];
}

/** Create an order at the customer's prices (rates are locked on the order lines). */
export async function createOrder(tx: Tx, input: OrderInput, actor: { id: string }, ip?: string | null) {
  if (input.clientRequestId) {
    const dup = await tx.salesOrder.findUnique({ where: { clientRequestId: input.clientRequestId }, select: { id: true, number: true } });
    if (dup) return { ...dup, duplicate: true };
  }
  if (!input.lines.length) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Add at least one item' });
  const doc = await customerForDocument(tx, input.customerId, input);
  const variants = await Promise.all(input.lines.map((l) => loadVariant(tx, l.variantId)));
  for (const v of variants) if (!v.isActive || !v.product.isActive) throw new TRPCError({ code: 'BAD_REQUEST', message: `${v.product.name} ${v.label ?? ''} is not available` });
  const prices = await resolveCustomerPrices(tx, input.customerId, [...new Set(variants.map((v) => v.productId))]);
  const today = new Date().toISOString().slice(0, 10);
  const number = await nextDocNumber(tx, 'SALES_ORDER', today);
  // Whoever enters the order chooses who handles it; orders customers place themselves start unassigned.
  const assignedToId = input.source === 'STAFF' ? input.assignedToId ?? null : null;
  if (assignedToId) await assertHandler(tx, assignedToId);
  const o = await tx.salesOrder.create({
    data: {
      number, customerId: doc.customer.id, forDoctorId: doc.doctor?.id ?? null, status: 'PLACED', source: input.source,
      shippingAddressId: doc.shippingAddressId, shippingSnapshot: doc.consignee, customerNote: input.customerNote ?? null,
      patientName: input.patientName ?? null, surgeryDate: dayToDate(input.surgeryDate ?? null), placedById: actor.id, assignedToId,
      clientRequestId: input.clientRequestId ?? null,
      lines: { create: input.lines.map((l, i) => ({ variantId: l.variantId, qty: l.qty, rate: prices.get(variants[i]!.productId)!.rate })) },
      events: { create: [{ status: 'PLACED', byUserId: actor.id, note: input.source === 'STAFF' ? 'Entered by staff' : 'Placed by customer' }] },
    },
  });
  await logActivity(tx, { actorId: actor.id, action: 'order.create', entityType: 'SalesOrder', entityId: o.id, ip, summary: `Order ${number} for ${doc.customer.name}${doc.doctor ? ` (for ${doc.doctor.name})` : ''}: ${input.lines.length} line(s)` });
  const units = input.lines.reduce((t, l) => t + l.qty, 0);
  // Every order, from a customer or entered at the counter, goes to the whole order team (except whoever entered it).
  const summary = `${doc.customer.name}${doc.doctor ? ` for ${doc.doctor.name}` : ''}: ${units} unit(s)${input.surgeryDate ? `, surgery ${input.surgeryDate}` : ''}`;
  const team = (await orderStaffIds(tx)).filter((id) => id !== actor.id && id !== assignedToId);
  await notify(tx, { userIds: team, title: `New order ${number}`, body: assignedToId ? summary : `${summary} · not assigned yet`, link: `/app/orders/${o.id}`, channels: ['PUSH'] });
  if (assignedToId && assignedToId !== actor.id) await notify(tx, { userIds: [assignedToId], title: `You'll deliver ${number}`, body: summary, link: `/app/orders/${o.id}`, channels: ['PUSH'] });
  if (input.source !== 'STAFF') {
    await notifyCustomer(tx, doc.customer.id, { title: `Order ${number} received`, body: `We have your order for ${units} unit(s). We will message you when it is invoiced, dispatched and delivered.`, link: `/portal/orders/${o.id}` });
  }
  return { id: o.id, number, duplicate: false };
}

export interface StatusInput {
  id: string;
  status: OrderStatus;
  note?: string | null;
  dispatch?: {
    method?: DispatchMethod; courier?: string | null; docketNo?: string | null; vehicleNo?: string | null; dispatchDate: string; invoiceId?: string | null;
    deliveryPersonId?: string | null; deliveryPersonName?: string | null; deliveryPersonMobile?: string | null;
  } | null;
  /** Proof of delivery when marking Delivered. */
  delivery?: { receivedBy?: string | null; note?: string | null } | null;
}

/** "By hand (Ramesh), GJ06AB1234" / "DTDC" / "Shree Maruti Transport, GJ06…" / "Customer pickup" — printed on the invoice. */
function dispatchedThrough(method: DispatchMethod, d: { courier?: string | null; vehicleNo?: string | null }, person: string | null) {
  if (method === 'PICKUP') return 'Customer pickup';
  if (method === 'OWN_DELIVERY') return [`By hand${person ? ` (${person})` : ''}`, d.vehicleNo].filter(Boolean).join(', ');
  return [d.courier, d.vehicleNo].filter(Boolean).join(', ') || null;
}

/**
 * The person chosen on an order delivers it: an employee (the owner oversees them all). Anyone with the
 * permission may invoice, pack and dispatch it, so nothing waits for that one person; only the delivery is theirs.
 */
export async function assertHandler(tx: Tx, userId: string) {
  const u = await tx.user.findFirst({ where: { id: userId, role: 'EMPLOYEE', isActive: true }, select: { id: true } });
  if (!u) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose an active employee to deliver the order' });
}

/** Move an order along New → Invoiced (Packed) → Dispatched → Delivered (hold / cancel aside). Placed → Confirmed stays allowed for old clients. */
export async function changeOrderStatus(tx: Tx, input: StatusInput, actor: { id: string }, ip?: string | null) {
  const o = await tx.salesOrder.findUnique({ where: { id: input.id }, include: { lines: true, invoices: { where: { status: 'ISSUED' }, select: { id: true } } } });
  if (!o) throw new TRPCError({ code: 'NOT_FOUND' });
  // A back-order shipment: the order is already out and a later invoice hasn't been dispatched yet.
  const sent = new Set((await tx.dispatch.findMany({ where: { orderId: o.id }, select: { invoiceId: true } })).map((d) => d.invoiceId));
  const undispatched = o.invoices.filter((i) => !sent.has(i.id));
  const redispatch = o.status === 'DISPATCHED' && input.status === 'DISPATCHED' && undispatched.length > 0;
  if (!redispatch && !canMoveTo(o.status, input.status)) throw new TRPCError({ code: 'BAD_REQUEST', message: `An order that is ${ORDER_STATUS_LABEL[o.status].toLowerCase()} cannot be marked ${ORDER_STATUS_LABEL[input.status].toLowerCase()}` });
  if (input.status === 'CANCELLED' && o.invoices.length) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This order has invoices; cancel those first' });
  let deliveredWith: string | null = null; // "Ramesh (98250 12345)" for the customer's message
  if (input.status === 'DELIVERED') {
    // Strict: something handed to one of our staff to deliver is marked delivered by that person (the owner can step in).
    const drops = await tx.dispatch.findMany({ where: { orderId: o.id, deliveredAt: null, deliveryPersonId: { not: null } }, select: { deliveryPersonId: true, deliveryPersonName: true } });
    if (drops.length && !drops.some((d) => d.deliveryPersonId === actor.id)) {
      const me = await tx.user.findUnique({ where: { id: actor.id }, select: { role: true } });
      if (me?.role !== 'OWNER') throw new TRPCError({ code: 'FORBIDDEN', message: `Only ${drops.map((d) => d.deliveryPersonName ?? 'the delivery person').join(' or ')} can mark this delivered: it was given to them to deliver` });
    }
  }
  if (input.status === 'DISPATCHED') {
    if (!o.invoices.length) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Raise a tax invoice before dispatching' });
    if (!input.dispatch?.dispatchDate) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Enter the dispatch date' });
    const dsp = input.dispatch;
    const method: DispatchMethod = dsp.method ?? 'COURIER';
    if ((method === 'COURIER' || method === 'TRANSPORT') && !dsp.courier) throw new TRPCError({ code: 'BAD_REQUEST', message: method === 'COURIER' ? 'Enter the courier company' : 'Enter the transporter' });
    let person: { id: string | null; name: string; mobile: string | null } | null = null;
    if (method === 'OWN_DELIVERY') {
      if (dsp.deliveryPersonId) {
        const u = await tx.user.findFirst({ where: { id: dsp.deliveryPersonId, isActive: true, role: { in: ['OWNER', 'EMPLOYEE'] } }, select: { id: true, name: true, mobile: true, role: true } });
        if (!u) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose an active staff member for the delivery' });
        person = { id: u.id, name: u.name, mobile: u.mobile };
        // Whoever takes it out is now the order's delivery person (the owner never is: they oversee).
        if (u.role === 'EMPLOYEE' && o.assignedToId !== u.id) await tx.salesOrder.update({ where: { id: o.id }, data: { assignedToId: u.id } });
      } else if (dsp.deliveryPersonName) person = { id: null, name: dsp.deliveryPersonName, mobile: dsp.deliveryPersonMobile ?? null };
      else throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose who is delivering it' });
    }
    if (person) deliveredWith = `${person.name}${person.mobile ? ` (${person.mobile})` : ''}`;
    const invoiceId = dsp.invoiceId ?? (undispatched.at(-1) ?? o.invoices.at(-1))!.id;
    // Only this order's own issued invoices ship (never another order's, nor an opening balance bill from Tally).
    if (!o.invoices.some((i) => i.id === invoiceId)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'That invoice is not on this order' });
    const exists = await tx.dispatch.findUnique({ where: { invoiceId } });
    const data = {
      orderId: o.id, invoiceId, method, courier: method === 'COURIER' || method === 'TRANSPORT' ? dsp.courier ?? null : null, docketNo: method === 'COURIER' || method === 'TRANSPORT' ? dsp.docketNo ?? null : null,
      vehicleNo: method === 'PICKUP' ? null : dsp.vehicleNo ?? null, dispatchDate: dayToDate(dsp.dispatchDate)!,
      deliveryPersonId: person?.id ?? null, deliveryPersonName: person?.name ?? null, deliveryPersonMobile: person?.mobile ?? null, deliveredAt: null, receivedBy: null,
    };
    if (exists) await tx.dispatch.update({ where: { id: exists.id }, data }); else await tx.dispatch.create({ data });
    // Print the dispatch details on the invoice too (Tally's "Dispatched through" / "Dispatch Doc No.").
    await tx.invoice.update({ where: { id: invoiceId }, data: { dispatchedThrough: dispatchedThrough(method, dsp, person?.name ?? null), dispatchDocNo: data.docketNo } });
    if (person?.id && person.id !== actor.id) {
      const ship = (o.shippingSnapshot ?? {}) as { name?: string; addressLines?: string[] };
      await notify(tx, { userIds: [person.id], title: `Delivery: ${o.number}`, body: `${ship.name ?? ''}, ${(ship.addressLines ?? []).join(', ')}`, link: '/app/deliveries', channels: ['PUSH'] });
    }
  }
  if (input.status === 'DELIVERED') {
    await tx.dispatch.updateMany({ where: { orderId: o.id, deliveredAt: null }, data: { deliveredAt: new Date(), receivedBy: input.delivery?.receivedBy ?? null, deliveryNote: input.delivery?.note ?? null } });
  }
  await tx.salesOrder.update({ where: { id: o.id }, data: { status: input.status } });
  // The doctor's own words. Placed → Confirmed changes nothing they can see, so it isn't worth a message;
  // coming off hold is (the invoice itself sends "Invoice …" when it is made).
  const resumed = o.status === 'ON_HOLD' && orderStep(input.status) > 0;
  const unseen = !redispatch && orderStep(input.status) > 0 && orderStep(o.status) === orderStep(input.status);
  if (settingsView(await getSettings(tx)).notificationConfig.orderStatusToCustomer && !unseen) {
    const d = input.dispatch;
    const m: DispatchMethod = d?.method ?? 'COURIER';
    const body = input.status === 'DISPATCHED' && d ? (
      m === 'OWN_DELIVERY' ? `Out for delivery today${deliveredWith ? ` with ${deliveredWith}` : ''}.`
        : m === 'PICKUP' ? 'Ready for pickup from our store.'
          : `Sent${d.courier ? ` via ${d.courier}` : ''}${d.docketNo ? `, ${m === 'TRANSPORT' ? 'LR' : 'docket'} ${d.docketNo}` : ''}.`)
      : input.status === 'DELIVERED' ? `Delivered${input.delivery?.receivedBy ? `. Received by ${input.delivery.receivedBy}` : ''}.`
      : input.status === 'CANCELLED' ? `Your order was cancelled${input.note ? `: ${input.note}` : '.'}`
        : input.status === 'ON_HOLD' ? `Your order is on hold${input.note ? `: ${input.note}` : '.'}`
          : `${resumed ? 'Your order is back on track' : 'Your order'}: ${CUSTOMER_ORDER_STATUS_LABEL[input.status].toLowerCase()}.`;
    const title = `Order ${o.number}: ${resumed ? 'Back on track' : CUSTOMER_ORDER_STATUS_LABEL[input.status]}`;
    await notifyCustomer(tx, o.customerId, { title, body, link: `/portal/orders/${o.id}` });
  }
  await tx.orderStatusEvent.create({ data: { orderId: o.id, status: input.status, note: input.note ?? null, byUserId: actor.id } });
  await logActivity(tx, { actorId: actor.id, action: 'order.status', entityType: 'SalesOrder', entityId: o.id, ip, summary: `${o.number}: ${ORDER_STATUS_LABEL[o.status]} → ${ORDER_STATUS_LABEL[input.status]}${input.note ? ` (${input.note})` : ''}` });
  return { ok: true };
}

/** Scan-to-dispatch check: every outstanding unit on the order must have been scanned. */
export async function verifyPacked(tx: Tx, id: string, scanned: { variantId: string; qty: number }[], actor: { id: string }, ip?: string | null) {
  const o = await tx.salesOrder.findUnique({ where: { id }, include: { lines: { include: { variant: { select: { label: true, product: { select: { name: true } } } } } } } });
  if (!o) throw new TRPCError({ code: 'NOT_FOUND' });
  const problems: string[] = [];
  const need = new Map<string, number>();
  for (const l of o.lines) need.set(l.variantId, (need.get(l.variantId) ?? 0) + l.qty);
  const got = new Map<string, number>();
  for (const s of scanned) got.set(s.variantId, (got.get(s.variantId) ?? 0) + s.qty);
  for (const l of o.lines) {
    const n = need.get(l.variantId)!, g = got.get(l.variantId) ?? 0;
    if (g < n) problems.push(`${l.variant.product.name} ${l.variant.label ?? ''}: ${n - g} missing`);
    if (g > n) problems.push(`${l.variant.product.name} ${l.variant.label ?? ''}: ${g - n} extra`);
  }
  for (const v of got.keys()) if (!need.has(v)) problems.push('An item that is not on this order was scanned');
  if (problems.length) return { ok: false as const, problems: [...new Set(problems)] };
  if (canMoveTo(o.status, 'PACKED')) await changeOrderStatus(tx, { id, status: 'PACKED', note: 'Verified by scanning' }, actor, ip);
  return { ok: true as const, problems: [] };
}

