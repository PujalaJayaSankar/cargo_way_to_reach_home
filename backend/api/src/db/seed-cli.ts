import 'reflect-metadata';
import { DatabaseService } from './database.service';
import { seedDatabase } from './seed';

/** Standalone seed command: npm run seed -w @cargo/api (uses MONGODB_URL from backend/api/.env). */
async function main(): Promise<void> {
  const db = new DatabaseService();
  const url = process.env.MONGODB_URL;
  if (!url) throw new Error('MONGODB_URL is not set. Put it in backend/api/.env or in the environment.');
  await db.connect(url);
  await seedDatabase(db);
  const categories = await db.collection('categories').countDocuments();
  const drivers = await db.collection('drivers').countDocuments();
  // eslint-disable-next-line no-console
  console.log(`Seed complete: ${categories} categories, ${drivers} drivers.`);
  await db.close();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
