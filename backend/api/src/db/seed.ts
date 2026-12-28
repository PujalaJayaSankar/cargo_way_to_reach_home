import type { AnyBulkWriteOperation, Document } from 'mongodb';
import type { DatabaseService } from './database.service';

interface SeedCategory {
  id: string;
  name: string;
  description: string;
  vehicleTypes: string[];
  minCapacityKg: number;
  baseFareCents: number;
  perKmRateCents: number;
}

/** PRD Appendix D test data + resolved FR-05 rules (TRD 1.4). */
const CATEGORIES: SeedCategory[] = [
  { id: 'cat_furniture', name: 'Furniture', description: 'Sofa, bed, wardrobe, table', vehicleTypes: ['3w', '4w'], minCapacityKg: 50, baseFareCents: 300, perKmRateCents: 150 },
  { id: 'cat_appliance', name: 'Appliance', description: 'Washing machine, refrigerator, AC', vehicleTypes: ['4w'], minCapacityKg: 100, baseFareCents: 500, perKmRateCents: 200 },
  { id: 'cat_bulk', name: 'Bulk', description: 'Large inventory, office supplies', vehicleTypes: ['4w'], minCapacityKg: 300, baseFareCents: 800, perKmRateCents: 250 },
  { id: 'cat_general', name: 'General', description: 'Boxes, small items', vehicleTypes: ['3w', '4w'], minCapacityKg: 0, baseFareCents: 200, perKmRateCents: 125 },
];

export const DEMO_PHONES = {
  rider1: '+911000000001',
  rider2: '+911000000002',
  driver1: '+911000000003',
  driver2: '+911000000004',
  driver3: '+911000000005',
  driver4: '+911000000006',
  driver5: '+911000000007',
  driver6: '+911000000008',
  admin: '+911000000009',
};
const PHONES = DEMO_PHONES;

const VEHICLES: Array<{ id: string; number: string; type: '3w' | '4w'; capacity: number }> = [
  { id: 'veh_dl01', number: 'DL-01', type: '3w', capacity: 500 },
  { id: 'veh_dl02', number: 'DL-02', type: '3w', capacity: 500 },
  { id: 'veh_dl03', number: 'DL-03', type: '3w', capacity: 500 },
  { id: 'veh_tr01', number: 'TR-01', type: '4w', capacity: 1200 },
  { id: 'veh_tr02', number: 'TR-02', type: '4w', capacity: 1200 },
  { id: 'veh_tr03', number: 'TR-03', type: '4w', capacity: 1200 },
];

// Drivers 1-6 own vehicles DL-01..DL-03 and TR-01..TR-03 in order.
// PRD Appendix D: Driver 1 (DL-01, 3w) and Driver 4 (TR-01, 4w) start online.
const DRIVER_PHONES = [PHONES.driver1, PHONES.driver2, PHONES.driver3, PHONES.driver4, PHONES.driver5, PHONES.driver6];
const ONLINE_VEHICLE_IDS = new Set(['veh_dl01', 'veh_tr01']);

/** Upsert one document by `_id`; existing documents are left as they are. */
function upsert(id: string, fields: Record<string, unknown>): AnyBulkWriteOperation<Document> {
  return {
    updateOne: {
      filter: { _id: id as never },
      update: { $setOnInsert: { id, ...fields } },
      upsert: true,
    },
  };
}

/**
 * Seed the live catalogue data: item categories and rate cards.
 * This is configuration, not test data. It is idempotent and safe to run on every start.
 */
export async function seedConfig(db: DatabaseService): Promise<void> {
  const now = new Date().toISOString();
  const categories: AnyBulkWriteOperation<Document>[] = [];
  const rateCards: AnyBulkWriteOperation<Document>[] = [];
  CATEGORIES.forEach((c, index) => {
    categories.push(upsert(c.id, {
      name: c.name,
      description: c.description,
      allowed_vehicle_types: JSON.stringify(c.vehicleTypes),
      min_capacity_kg: c.minCapacityKg,
      is_active: 1,
      sort_order: index,
    }));
    for (const vt of c.vehicleTypes) {
      rateCards.push(upsert(`rc_${c.id}_${vt}`, {
        category_id: c.id,
        vehicle_type: vt,
        base_fare_cents: c.baseFareCents,
        per_km_rate_cents: c.perKmRateCents,
        currency: 'USD',
        effective_from: '2020-01-01T00:00:00.000Z',
        effective_to: null,
        is_active: 1,
        created_by: 'system',
        created_at: now,
      }));
    }
  });
  await Promise.all([
    db.collection('categories').bulkWrite(categories, { ordered: false }),
    db.collection('rate_cards').bulkWrite(rateCards, { ordered: false }),
  ]);
}

/** Clean a phone number for the admin bootstrap account. */
function cleanPhone(value: string): string {
  let v = value.trim().replace(/[\s\-().]/g, '');
  if (/^\d{10}$/.test(v)) v = '+91' + v;
  else if (/^91\d{10}$/.test(v)) v = '+' + v;
  else if (/^0\d{10}$/.test(v)) v = '+91' + v.slice(1);
  return v;
}

/**
 * Create or promote the first admin account from ADMIN_PHONE.
 * Use this to get into the admin console in a live database with no test users.
 */
export async function ensureAdminUser(db: DatabaseService, rawPhone: string, name?: string): Promise<string> {
  const phone = cleanPhone(rawPhone);
  const now = new Date().toISOString();
  const existing = await db.collection('users').findOne<{ id: string; role: string }>({ phone }, { projection: { _id: 0, id: 1, role: 1 } });
  if (existing) {
    await db.collection('users').updateOne(
      { _id: existing.id as never },
      { $set: { role: 'ADMIN', is_active: 1, phone_verified_at: now, full_name: name || 'Admin' } },
    );
    return existing.id;
  }
  const id = 'usr_admin';
  await db.collection('users').updateOne(
    { _id: id as never },
    {
      $setOnInsert: {
        id,
        phone,
        email: null,
        full_name: name || 'Admin',
        role: 'ADMIN',
        is_active: 1,
        phone_verified_at: now,
        created_at: now,
      },
    },
    { upsert: true },
  );
  return id;
}

/**
 * Seed the PRD demo data for tests and local demos (idempotent).
 * Never call this on a live database.
 */
export async function seedDemoData(db: DatabaseService): Promise<void> {
  const now = new Date().toISOString();
  const pickup = { lat: 28.6139, lng: 77.209 };
  const drop = { lat: 28.5708, lng: 77.209 };

  const userFields = (phone: string, name: string, role: string) => ({
    phone,
    email: null,
    full_name: name,
    role,
    is_active: 1,
    phone_verified_at: now,
    created_at: now,
  });

  const users: AnyBulkWriteOperation<Document>[] = [
    upsert('usr_rider1', userFields(PHONES.rider1, 'Rider One', 'RIDER')),
    upsert('usr_rider2', userFields(PHONES.rider2, 'Rider Two', 'RIDER')),
    upsert('usr_admin', userFields(PHONES.admin, 'Ops Admin', 'ADMIN')),
  ];

  // Saved addresses (FR-10): Rider 1 has home, Rider 2 has store.
  const locations: AnyBulkWriteOperation<Document>[] = [
    upsert('loc_rider1_home', {
      user_id: 'usr_rider1', label: 'home', address_text: '12 Connaught Place, New Delhi',
      lat: pickup.lat, lng: pickup.lng, is_favorite: 1, created_at: now,
    }),
    upsert('loc_rider2_work', {
      user_id: 'usr_rider2', label: 'store', address_text: '45 Saket District Centre, New Delhi',
      lat: drop.lat, lng: drop.lng, is_favorite: 1, created_at: now,
    }),
  ];

  // Drivers 1-6. Drivers 1 (DL-01, 3w) and 4 (TR-01, 4w) start online per PRD Appendix D.
  const drivers: AnyBulkWriteOperation<Document>[] = [];
  const vehicles: AnyBulkWriteOperation<Document>[] = [];
  VEHICLES.forEach((v, idx) => {
    const n = idx + 1;
    const userId = `usr_driver${n}`;
    const driverId = `drv_${n}`;
    const online = ONLINE_VEHICLE_IDS.has(v.id);
    users.push(upsert(userId, userFields(DRIVER_PHONES[idx], `Driver ${n}`, 'DRIVER')));
    drivers.push(upsert(driverId, {
      user_id: userId,
      license_number: `DL-LIC-000${n}`,
      verification_status: 'APPROVED',
      verification_reason: null,
      rating: 4.8,
      rating_count: 10,
      is_online: online ? 1 : 0,
      last_seen: online ? now : null,
      last_lat: n === 1 ? 28.6145 : n === 4 ? 28.613 : 28.612,
      last_lng: n === 1 ? 77.2105 : n === 4 ? 77.208 : 77.207,
      created_at: now,
    }));
    vehicles.push(upsert(v.id, {
      driver_id: driverId,
      vehicle_number: v.number,
      vehicle_type: v.type,
      capacity_kg: v.capacity,
      fuel_type: 'CNG',
      status: 'AVAILABLE',
      inspection_expires_at: '2027-12-31',
    }));
  });

  await Promise.all([
    db.collection('users').bulkWrite(users, { ordered: false }),
    db.collection('locations').bulkWrite(locations, { ordered: false }),
    db.collection('drivers').bulkWrite(drivers, { ordered: false }),
    db.collection('vehicles').bulkWrite(vehicles, { ordered: false }),
  ]);
}

/** Config plus demo data. Tests and local demos use this. Live start uses seedConfig only. */
export async function seedDatabase(db: DatabaseService): Promise<void> {
  await seedConfig(db);
  await seedDemoData(db);
}
