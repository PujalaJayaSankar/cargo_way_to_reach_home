import 'reflect-metadata';
import { DatabaseService } from './database.service';
import { ensureAdminUser, seedConfig } from './seed';
import { adminName, adminPhone } from '../common/admin';

/** Standalone seed command: npm run seed -w @cargo/api (uses MONGODB_URL from backend/api/.env). */
async function main(): Promise<void> {
  const db = new DatabaseService();
  const url = process.env.MONGODB_URL;
  if (!url) throw new Error('MONGODB_URL is not set. Put it in backend/api/.env or in the environment.');
  await db.connect(url);
  await seedConfig(db);
  await ensureAdminUser(db, adminPhone(), adminName());
  // eslint-disable-next-line no-console
  console.log(`Admin account ready: ${adminPhone()} (${adminName()})`);
  const categories = await db.collection('categories').countDocuments();
  const rateCards = await db.collection('rate_cards').countDocuments();
  // eslint-disable-next-line no-console
  console.log(`Seed complete: ${categories} categories, ${rateCards} rate cards. No demo users or bookings were added.`);
  await db.close();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
