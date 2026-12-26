import 'reflect-metadata';
import { DatabaseService } from './database.service';
import { seedDatabase } from './seed';

/**
 * Wipe the Cargo database and load the seed data again.
 * Use it before `npm run smoke`: npm run reset -w @cargo/api
 */
async function main(): Promise<void> {
  const db = new DatabaseService();
  const url = process.env.MONGODB_URL;
  if (!url) throw new Error('MONGODB_URL is not set. Put it in backend/api/.env or in the environment.');
  await db.connect(url);
  await db.reset();
  await seedDatabase(db);
  const users = await db.collection('users').countDocuments();
  const drivers = await db.collection('drivers').countDocuments();
  const bookings = await db.collection('bookings').countDocuments();
  // eslint-disable-next-line no-console
  console.log(`Database reset and seeded: ${users} users, ${drivers} drivers, ${bookings} bookings.`);
  await db.close();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
