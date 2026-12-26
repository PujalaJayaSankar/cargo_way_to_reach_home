import { DatabaseService } from '../src/db/database.service';
import { ConfigService } from '../src/config/config.service';
import { FareService } from '../src/fare/fare.service';
import { BookingService } from '../src/booking/booking.service';
import { PaymentService } from '../src/payment/payment.service';
import { RatingService } from '../src/rating/rating.service';
import { DisputeService } from '../src/dispute/dispute.service';
import { AdminService } from '../src/admin/admin.service';
import { seedDatabase } from '../src/db/seed';
import type { RequestUser } from '../src/auth/auth.guard';

export const PICKUP = { lat: 28.6139, lng: 77.209 };
export const DROPOFF = { lat: 28.5708, lng: 77.209 };

export const rider1: RequestUser = { id: 'usr_rider1', role: 'RIDER' };
export const rider2: RequestUser = { id: 'usr_rider2', role: 'RIDER' };
export const driver1: RequestUser = { id: 'usr_driver1', role: 'DRIVER' };
export const driver2: RequestUser = { id: 'usr_driver2', role: 'DRIVER' };
export const admin: RequestUser = { id: 'usr_admin', role: 'ADMIN' };

/**
 * Build the services on a test database in the MongoDB cluster.
 * Each test file uses its own database name, so files can run at the same time.
 * `makeEnv` wipes the test database first, so every test starts with the seed data.
 */
export async function makeEnv(suite: string) {
  const db = new DatabaseService();
  await db.connect(process.env.MONGODB_URL!, `cargo_test_${suite}`);
  await db.reset();
  await seedDatabase(db);
  const config = new ConfigService(db);
  const fare = new FareService(db, config);
  const bookings = new BookingService(db, config, fare);
  const payments = new PaymentService(db);
  const ratings = new RatingService(db);
  const disputes = new DisputeService(db, config);
  const adminService = new AdminService(db, config, fare);
  return { db, config, fare, bookings, payments, ratings, disputes, adminService };
}

export type Env = Awaited<ReturnType<typeof makeEnv>>;

export async function estimateFor(
  env: Env,
  rider: RequestUser,
  categoryId: string,
  vehicleType: '3w' | '4w',
  pickup = PICKUP,
  dropoff = DROPOFF,
) {
  return env.fare.estimate(rider.id, { pickup, dropoff, category_id: categoryId, vehicle_type: vehicleType });
}

/** Create a booking and return its id plus the pending offer + driver user id. */
export async function createBookingFor(env: Env, rider: RequestUser, categoryId: string, vehicleType: '3w' | '4w') {
  const est = await estimateFor(env, rider, categoryId, vehicleType);
  const booking = await env.bookings.createBooking(rider, { estimate_id: est.estimate_id });
  const offer = await env.db.collection('offers').findOne<{ id: string; driver_id: string }>(
    { booking_id: booking.id, status: 'PENDING' },
    { sort: { created_at: -1 }, projection: { _id: 0, id: 1, driver_id: 1 } },
  );
  const driverUser = offer
    ? (await env.db.collection('drivers').findOne<{ user_id: string }>(
      { _id: offer.driver_id as never }, { projection: { _id: 0, user_id: 1 } },
    ))?.user_id
    : undefined;
  return { booking, estimate: est, offer: offer ?? undefined, driverUser };
}

/** Run a booking through accept -> en route -> arrive -> start -> complete. Returns final booking. */
export async function driveToCompletion(env: Env, rider: RequestUser, categoryId = 'cat_furniture', vehicleType: '3w' | '4w' = '3w') {
  const created = await createBookingFor(env, rider, categoryId, vehicleType);
  const driverUser = created.driverUser!;
  const driver: RequestUser = { id: driverUser, role: 'DRIVER' };
  await env.bookings.acceptOffer(driverUser, created.offer!.id);
  await env.bookings.enRoute(driverUser, created.booking.id);
  await env.bookings.arrivePickup(driverUser, created.booking.id);
  await env.bookings.startTrip(driverUser, created.booking.id);
  const final = await env.bookings.completeTrip(driverUser, created.booking.id);
  return { ...created, driver, final };
}
