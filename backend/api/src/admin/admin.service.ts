import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service';
import { ConfigService, CONFIG_DEFAULTS } from '../config/config.service';
import { FareService } from '../fare/fare.service';
import { badRequest, forbidden, notFound } from '../common/errors';
import { centsToMoney, moneyToCents, newId, nowIso, parseJson } from '../common/util';
import type { RequestUser } from '../auth/auth.guard';

interface DriverListRow {
  id: string;
  user_id: string;
  verification_status: string;
  verification_reason: string | null;
  license_number: string;
  created_at: string;
  rating: number;
  rating_count: number;
  is_online: number;
}

interface RateCardDoc {
  id: string;
  category_id: string;
  vehicle_type: string;
  base_fare_cents: number;
  per_km_rate_cents: number;
  currency: string;
  effective_from: string;
  effective_to: string | null;
  is_active: number;
}

const NO_ID = { _id: 0 } as const;
const PENDING_STATUSES = ['SUBMITTED', 'PENDING', 'IN_REVIEW'];

@Injectable()
export class AdminService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly fare: FareService,
  ) {}

  private requireRole(user: RequestUser, roles: string[]): void {
    if (!roles.includes(user.role)) throw forbidden('You do not have access to this action.');
  }

  private async audit(actorId: string, action: string, entity: string, entityId: string | null, before: unknown, after: unknown) {
    await this.db.collection('admin_audit_logs').insertOne({
      actor_id: actorId,
      action,
      entity,
      entity_id: entityId,
      before_json: before ? JSON.stringify(before) : null,
      after_json: after ? JSON.stringify(after) : null,
      created_at: nowIso(),
    });
  }

  /** Analytics overview for the admin dashboard (TRD 3.8). */
  async overview(user: RequestUser) {
    this.requireRole(user, ['ADMIN', 'SUPPORT', 'OPS']);
    const bookings = this.db.collection('bookings');
    const drivers = this.db.collection('drivers');
    const [totalBookings, completed, cancelled, expired, accepted, revenueRows, activeDrivers, totalDrivers, pendingDrivers, riders, ratingRows] = await Promise.all([
      bookings.countDocuments({}),
      bookings.countDocuments({ status: 'COMPLETED' }),
      bookings.countDocuments({ status: 'CANCELLED' }),
      bookings.countDocuments({ status: 'EXPIRED' }),
      bookings.countDocuments({ accepted_at: { $ne: null } }),
      this.db.collection('payments').aggregate<{ total: number }>([
        { $match: { status: 'CAPTURED' } },
        { $group: { _id: null, total: { $sum: '$amount_cents' } } },
      ]).toArray(),
      drivers.countDocuments({ is_online: 1, verification_status: 'APPROVED' }),
      drivers.countDocuments({}),
      drivers.countDocuments({ verification_status: { $in: PENDING_STATUSES } }),
      this.db.collection('users').countDocuments({ role: 'RIDER' }),
      drivers.aggregate<{ avg: number | null }>([
        { $group: { _id: null, avg: { $avg: '$rating' } } },
      ]).toArray(),
    ]);
    const revenueCents = revenueRows[0]?.total ?? 0;
    const rating = ratingRows[0]?.avg ?? null;

    return {
      bookings: totalBookings,
      completed,
      cancelled,
      expired,
      cancel_rate: totalBookings > 0 ? Number((cancelled / totalBookings).toFixed(3)) : 0,
      match_success_rate: totalBookings > 0 ? Number((accepted / totalBookings).toFixed(3)) : 0,
      revenue: centsToMoney(revenueCents),
      active_drivers: activeDrivers,
      total_drivers: totalDrivers,
      pending_drivers: pendingDrivers,
      riders,
      average_driver_rating: rating !== null ? Number(rating.toFixed(2)) : null,
    };
  }

  // ---------------------------------------------------------------- drivers / KYC

  async listDrivers(user: RequestUser, status?: string) {
    this.requireRole(user, ['ADMIN', 'OPS']);
    const driverRows = await this.db.collection('drivers')
      .find<DriverListRow>(status ? { verification_status: status } : {}, { projection: NO_ID })
      .toArray();
    driverRows.sort((a, b) => {
      const rank = (s: string) => (PENDING_STATUSES.includes(s) ? 0 : 1);
      const byRank = rank(a.verification_status) - rank(b.verification_status);
      if (byRank !== 0) return byRank;
      return a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0;
    });
    const userIds = [...new Set(driverRows.map((d) => d.user_id))];
    const driverIds = driverRows.map((d) => d.id);
    const [userRows, vehicleRows] = await Promise.all([
      userIds.length > 0
        ? this.db.collection('users').find<{ id: string; full_name: string | null; phone: string }>(
          { _id: { $in: userIds as never[] } }, { projection: { _id: 0, id: 1, full_name: 1, phone: 1 } },
        ).toArray()
        : Promise.resolve([]),
      driverIds.length > 0
        ? this.db.collection('vehicles').find<{ driver_id: string; vehicle_number: string | null; vehicle_type: string | null; capacity_kg: number | null }>(
          { driver_id: { $in: driverIds } }, { projection: { _id: 0, driver_id: 1, vehicle_number: 1, vehicle_type: 1, capacity_kg: 1 } },
        ).toArray()
        : Promise.resolve([]),
    ]);
    const userById = new Map(userRows.map((u) => [u.id, u]));
    const vehicleByDriver = new Map(vehicleRows.map((v) => [v.driver_id, v]));
    return {
      drivers: driverRows.map((d) => {
        const u = userById.get(d.user_id);
        const v = vehicleByDriver.get(d.id);
        return {
          id: d.id,
          name: u?.full_name ?? null,
          phone: u?.phone,
          verification_status: d.verification_status,
          verification_reason: d.verification_reason,
          license_number: d.license_number,
          requested_at: d.created_at,
          rating: Number(d.rating.toFixed(2)),
          rating_count: d.rating_count,
          is_online: Boolean(d.is_online),
          vehicle_number: v?.vehicle_number ?? null,
          vehicle_type: v?.vehicle_type ?? null,
          capacity_kg: v?.capacity_kg ?? null,
        };
      }),
    };
  }

  async verifyDriver(user: RequestUser, driverId: string, action: 'approve' | 'reject', reason?: string) {
    this.requireRole(user, ['ADMIN', 'OPS']);
    const driver = await this.db.collection('drivers').findOne<{ id: string; verification_status: string }>(
      { _id: driverId as never }, { projection: { _id: 0, id: 1, verification_status: 1 } },
    );
    if (!driver) throw notFound('Driver not found.');
    if (action === 'reject' && !reason) throw badRequest('Give a reason so the driver knows what to fix.');
    const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
    const note = action === 'reject' ? (reason ?? null) : null;
    await this.db.collection('drivers').updateOne(
      { _id: driverId as never },
      { $set: { verification_status: status, verification_reason: note, is_online: 0 } },
    );
    await this.audit(user.id, `driver_${action}`, 'driver', driverId, { verification_status: driver.verification_status }, { verification_status: status, reason: note });
    return { id: driverId, verification_status: status, reason: note };
  }

  // ---------------------------------------------------------------- rate cards

  async listRateCards(user: RequestUser) {
    this.requireRole(user, ['ADMIN', 'SUPPORT', 'OPS']);
    const [cardRows, catRows] = await Promise.all([
      this.db.collection('rate_cards').find<RateCardDoc>({}, { projection: NO_ID }).toArray(),
      this.db.collection('categories').find<{ id: string; name: string }>({}, { projection: { _id: 0, id: 1, name: 1 } }).toArray(),
    ]);
    const catById = new Map(catRows.map((c) => [c.id, c]));
    const rows = cardRows
      .map((r) => ({ ...r, category_name: catById.get(r.category_id)?.name ?? '' }))
      .sort((a, b) => a.category_name.localeCompare(b.category_name)
        || a.vehicle_type.localeCompare(b.vehicle_type)
        || (a.effective_from < b.effective_from ? 1 : a.effective_from > b.effective_from ? -1 : 0));
    return {
      rate_cards: rows.map((r) => ({
        id: r.id,
        category_id: r.category_id,
        category_name: r.category_name,
        vehicle_type: r.vehicle_type,
        base_fare: centsToMoney(r.base_fare_cents),
        per_km_rate: centsToMoney(r.per_km_rate_cents),
        currency: r.currency,
        effective_from: r.effective_from,
        effective_to: r.effective_to,
        is_active: Boolean(r.is_active),
      })),
    };
  }

  /** FR-21: effective-dated rate card. A new card for (category, vehicle) supersedes the previous one. */
  async createRateCard(user: RequestUser, input: { category_id: string; vehicle_type: '3w' | '4w'; base_fare: string; per_km_rate: string; effective_from?: string }) {
    this.requireRole(user, ['ADMIN']);
    await this.fare.assertCategoryVehicle(input.category_id, input.vehicle_type);
    const money = /^\d+(\.\d{1,2})?$/;
    if (!money.test(input.base_fare) || !money.test(input.per_km_rate)) {
      throw badRequest('Rates must be zero or more, with up to 2 decimals.');
    }
    const baseCents = moneyToCents(input.base_fare);
    const perKmCents = moneyToCents(input.per_km_rate);
    const now = nowIso();
    const effectiveFrom = input.effective_from ?? now;
    const id = newId('rc');

    if (effectiveFrom <= now) {
      await this.db.collection('rate_cards').updateMany(
        { category_id: input.category_id, vehicle_type: input.vehicle_type, is_active: 1, effective_from: { $lte: now } },
        { $set: { effective_to: effectiveFrom, is_active: 0 } },
      );
    }
    await this.db.collection('rate_cards').insertOne({
      _id: id as never,
      id,
      category_id: input.category_id,
      vehicle_type: input.vehicle_type,
      base_fare_cents: baseCents,
      per_km_rate_cents: perKmCents,
      currency: 'USD',
      effective_from: effectiveFrom,
      effective_to: null,
      is_active: 1,
      created_by: user.id,
      created_at: now,
    });
    await this.audit(user.id, 'rate_card_create', 'rate_card', id, null, {
      category_id: input.category_id, vehicle_type: input.vehicle_type, base_fare: centsToMoney(baseCents), per_km_rate: centsToMoney(perKmCents), effective_from: effectiveFrom,
    });
    return {
      id,
      category_id: input.category_id,
      vehicle_type: input.vehicle_type,
      base_fare: centsToMoney(baseCents),
      per_km_rate: centsToMoney(perKmCents),
      effective_from: effectiveFrom,
    };
  }

  // ---------------------------------------------------------------- config

  async listConfigs(user: RequestUser) {
    this.requireRole(user, ['ADMIN', 'OPS']);
    return { configs: await this.config.all(), defaults: CONFIG_DEFAULTS };
  }

  async patchConfigs(user: RequestUser, patch: Record<string, unknown>) {
    this.requireRole(user, ['ADMIN']);
    const keys = Object.keys(patch);
    if (keys.length === 0) throw badRequest('Send at least one setting to change.');
    for (const key of keys) {
      if (!(key in CONFIG_DEFAULTS)) throw badRequest(`Unknown setting: ${key}`);
      const current = CONFIG_DEFAULTS[key];
      const value = patch[key];
      if (typeof current === 'number' && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
        throw badRequest(`${key} must be a number zero or more.`);
      }
      if (typeof current === 'string' && typeof value !== 'string') {
        throw badRequest(`${key} must be text.`);
      }
    }
    const before = await this.config.all();
    for (const key of keys) await this.config.set(key, patch[key], user.id);
    await this.audit(user.id, 'config_patch', 'config', null, before, patch);
    return { configs: await this.config.all() };
  }

  // ---------------------------------------------------------------- misc helpers

  async listBookings(user: RequestUser) {
    this.requireRole(user, ['ADMIN', 'SUPPORT']);
    const rows = await this.db.collection('bookings').find<Record<string, unknown>>({}, {
      projection: {
        _id: 0, id: 1, status: 1, rider_id: 1, driver_id: 1, category_id: 1, vehicle_type: 1,
        estimated_fare_cents: 1, final_fare_cents: 1, requested_at: 1, completed_at: 1, cancelled_at: 1,
      },
    }).sort({ created_at: -1 }).limit(200).toArray();
    return {
      bookings: rows.map((r) => ({
        ...r,
        estimated_fare: centsToMoney(Number(r.estimated_fare_cents)),
        final_fare: r.final_fare_cents !== null ? centsToMoney(Number(r.final_fare_cents)) : null,
      })),
    };
  }

  async categoryNames(): Promise<Record<string, string>> {
    const rows = await this.db.collection('categories').find<{ id: string; name: string; allowed_vehicle_types: string }>(
      {}, { projection: { _id: 0, id: 1, name: 1, allowed_vehicle_types: 1 } },
    ).toArray();
    return Object.fromEntries(rows.map((r) => [r.id, `${r.name} (${parseJson<string[]>(r.allowed_vehicle_types, []).join('/')})`]));
  }
}
