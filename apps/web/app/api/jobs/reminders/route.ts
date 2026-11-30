import { timingSafeEqual } from 'node:crypto';
import { prisma } from '@kush/db';
import { deliverQueued, runSurgeryReminders } from '@kush/api/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Surgery-date reminders (orders not delivered with surgery today, tomorrow or in 2 days). The server checks
 * every 20 minutes while it is awake; a free host sleeps when idle, so a scheduler (e.g. cron-job.org, every
 * 30–60 minutes) should also call this — which keeps the site awake as well:
 *   curl -X POST -H "x-job-secret: $JOB_SECRET" https://<host>/api/jobs/reminders
 */
export async function POST(req: Request) {
  const secret = process.env.JOB_SECRET ?? '';
  const given = req.headers.get('x-job-secret') ?? '';
  if (secret.length < 16 || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) return new Response('Forbidden', { status: 403 });
  const r = await runSurgeryReminders(prisma);
  await deliverQueued(prisma, 500);
  return Response.json(r);
}
