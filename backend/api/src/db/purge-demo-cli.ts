import 'reflect-metadata';
import { DatabaseService } from './database.service';
import { DEMO_PHONES } from './seed';

/**
 * Remove the old PRD demo data (test riders, test drivers, test admin and their
 * bookings and related rows) from a live database. Only rows that belong to the
 * known demo phone numbers or demo user ids are touched. Real accounts are kept.
 *
 * Run: npm run purge-demo -w @cargo/api
 */
async function main(): Promise<void> {
  const db = new DatabaseService();
  const url = process.env.MONGODB_URL;
  if (!url) throw new Error('MONGODB_URL is not set. Put it in backend/api/.env or in the environment.');
  await db.connect(url);

  const phones = Object.values(DEMO_PHONES);
  const phoneUsers = await db.collection('users')
    .find<{ id: string }>({ phone: { $in: phones } }, { projection: { _id: 0, id: 1 } })
    .toArray();
  const demoUserIds = Array.from(new Set([
    ...phoneUsers.map((u) => u.id),
    'usr_rider1', 'usr_rider2', 'usr_admin',
    ...Array.from({ length: 6 }, (_, i) => `usr_driver${i + 1}`),
  ]));

  // Only remove usr_admin if it is the demo admin phone, not a promoted real admin.
  const realAdmin = await db.collection('users').findOne<{ id: string }>(
    { _id: 'usr_admin' as never, phone: { $nin: phones } },
    { projection: { _id: 0, id: 1 } },
  );
  const usersToDelete = realAdmin ? demoUserIds.filter((id) => id !== 'usr_admin') : demoUserIds;

  const drivers = await db.collection('drivers')
    .find<{ id: string }>({ user_id: { $in: usersToDelete } }, { projection: { _id: 0, id: 1 } })
    .toArray();
  const demoDriverIds = Array.from(new Set([
    ...drivers.map((d) => d.id),
    ...Array.from({ length: 6 }, (_, i) => `drv_${i + 1}`),
  ]));

  const bookings = await db.collection('bookings')
    .find<{ id: string }>({
      $or: [{ rider_id: { $in: usersToDelete } }, { driver_id: { $in: demoDriverIds } }],
    }, { projection: { _id: 0, id: 1 } })
    .toArray();
  const bookingIds = bookings.map((b) => b.id);

  const results: Record<string, number> = {};
  const remove = async (name: string, filter: Record<string, unknown>) => {
    const res = await db.collection(name).deleteMany(filter);
    results[name] = (results[name] || 0) + res.deletedCount;
  };

  if (bookingIds.length > 0) {
    await remove('offers', { booking_id: { $in: bookingIds } });
    await remove('booking_events', { booking_id: { $in: bookingIds } });
    await remove('trip_locations', { booking_id: { $in: bookingIds } });
    await remove('payments', { booking_id: { $in: bookingIds } });
    await remove('refunds', { booking_id: { $in: bookingIds } });
    await remove('ratings', { booking_id: { $in: bookingIds } });
    await remove('disputes', { booking_id: { $in: bookingIds } });
    await remove('fare_estimates', { rider_id: { $in: usersToDelete } });
  }
  await remove('bookings', bookingIds.length > 0 ? { _id: { $in: bookingIds as never[] } } : { _id: { $in: [] as never[] } });
  await remove('offers', { driver_id: { $in: demoDriverIds } });
  await remove('vehicles', { driver_id: { $in: demoDriverIds } });
  await remove('drivers', { _id: { $in: demoDriverIds as never[] } });
  await remove('locations', { user_id: { $in: usersToDelete } });
  await remove('refresh_tokens', { user_id: { $in: usersToDelete } });
  await remove('otps', { phone: { $in: phones } });
  await remove('users', { _id: { $in: usersToDelete as never[] } });

  // eslint-disable-next-line no-console
  console.log('Demo data removed:', JSON.stringify(results, null, 2));
  await db.close();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
