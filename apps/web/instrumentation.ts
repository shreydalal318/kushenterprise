/**
 * Runs once when the web server starts: begins the surgery-date reminder checks (every 20 minutes in the
 * day). Node.js only; never in tests.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NODE_ENV === 'test') return;
  const [{ prisma }, { startSurgeryReminderSchedule }] = await Promise.all([import('@kush/db'), import('@kush/api/server')]);
  startSurgeryReminderSchedule(prisma);
}
