import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service';
import { ConfigService } from '../config/config.service';
import { ApiError, conflict, forbidden, unprocessable } from '../common/errors';
import {
  addSeconds, centsToMoney, hmacSign, hmacVerify, newId, nowIso, parseJson, roadDistanceKm, round2, sha256Hex,
} from '../common/util';

export interface EstimateInput {
  pickup: { lat: number; lng: number; address?: string };
  dropoff: { lat: number; lng: number; address?: string };
  category_id: string;
  vehicle_type: '3w' | '4w';
}

export interface CategoryRow {
  id: string;
  name: string;
  description: string | null;
  allowed_vehicle_types: string;
  min_capacity_kg: number;
  is_active: number;
  sort_order?: number;
}

export interface RateCardRow {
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

export interface EstimateRow {
  id: string;
  rider_id: string;
  category_id: string;
  vehicle_type: string;
  pickup_lat: number;
  pickup_lng: number;
  pickup_address: string | null;
  dropoff_lat: number;
  dropoff_lng: number;
  dropoff_address: string | null;
  distance_km: number;
  eta_minutes: number;
  amount_cents: number;
  base_fare_cents: number;
  per_km_rate_cents: number;
  breakdown: string;
  route_hash: string;
  expires_at: string;
  created_at: string;
}

const DEFAULT_CAPACITY: Record<string, number> = { '3w': 500, '4w': 1200 };

/** TRD 3.2 fare formula: base fare + per-km rate × distance. Pure and unit-tested. */
export function computeFareCents(
  baseFareCents: number,
  perKmRateCents: number,
  distanceKm: number,
): { amountCents: number; distanceCents: number } {
  const distanceCents = Math.round(perKmRateCents * distanceKm);
  return { amountCents: baseFareCents + distanceCents, distanceCents };
}

@Injectable()
export class FareService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  private get secret(): string {
    return process.env.ESTIMATE_SECRET ?? process.env.JWT_SECRET ?? 'dev-secret-change-me';
  }

  async listCategories() {
    const rows = await this.db.collection('categories')
      .find<CategoryRow>({}, { projection: { _id: 0 } })
      .sort({ sort_order: 1, _id: 1 })
      .toArray();
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      allowed_vehicle_types: parseJson<string[]>(c.allowed_vehicle_types, []),
      min_capacity_kg: c.min_capacity_kg,
      is_active: Boolean(c.is_active),
    }));
  }

  async getFares(categoryId: string) {
    const cat = await this.findCategory(categoryId);
    const now = nowIso();
    const rows = await this.db.collection('rate_cards')
      .find<RateCardRow>(
        {
          category_id: categoryId,
          is_active: 1,
          effective_from: { $lte: now },
          $or: [{ effective_to: null }, { effective_to: { $gt: now } }],
        },
        { projection: { _id: 0 } },
      )
      .sort({ effective_from: -1 })
      .toArray();
    const allowed = parseJson<string[]>(cat.allowed_vehicle_types, []);
    return allowed.map((vt) => {
      const card = rows.find((r) => r.vehicle_type === vt);
      return {
        vehicle_type: vt,
        base_fare: card ? centsToMoney(card.base_fare_cents) : null,
        per_km_rate: card ? centsToMoney(card.per_km_rate_cents) : null,
        currency: card?.currency ?? 'USD',
      };
    });
  }

  async findCategory(categoryId: string): Promise<CategoryRow> {
    const cat = await this.db.collection('categories').findOne<CategoryRow>({ _id: categoryId as never }, { projection: { _id: 0 } });
    if (!cat) throw unprocessable('CATEGORY_INACTIVE', 'This item category is not available right now.');
    return cat;
  }

  /** FR-05 / TRD 1.4 rule: category -> allowed vehicle types, plus minimum capacity. */
  async assertCategoryVehicle(categoryId: string, vehicleType: '3w' | '4w'): Promise<CategoryRow> {
    const cat = await this.findCategory(categoryId);
    if (!cat.is_active) {
      throw unprocessable('CATEGORY_INACTIVE', 'This item category is not available right now.');
    }
    const allowed = parseJson<string[]>(cat.allowed_vehicle_types, []);
    if (!allowed.includes(vehicleType)) {
      const needs = allowed.includes('4w') ? 'a 4-wheeler pickup truck' : 'a 3-wheeler tempo';
      throw unprocessable('VEHICLE_TYPE_NOT_ALLOWED', `This item category needs ${needs}. Select that vehicle to continue.`, {
        category: cat.name,
        required_vehicle_types: allowed,
      });
    }
    const biggest = await this.db.collection('vehicles').findOne<{ capacity_kg: number }>(
      { vehicle_type: vehicleType, status: { $ne: 'MAINTENANCE' } },
      { sort: { capacity_kg: -1 }, projection: { capacity_kg: 1 } },
    );
    const maxCapacity = biggest?.capacity_kg ?? DEFAULT_CAPACITY[vehicleType];
    if (maxCapacity < cat.min_capacity_kg) {
      throw unprocessable('VEHICLE_CAPACITY_TOO_LOW', 'This vehicle cannot carry that category safely. Pick a larger vehicle.', {
        category: cat.name,
        min_capacity_kg: cat.min_capacity_kg,
        vehicle_max_capacity_kg: maxCapacity,
      });
    }
    return cat;
  }

  async getRateCard(categoryId: string, vehicleType: '3w' | '4w'): Promise<RateCardRow> {
    const now = nowIso();
    const card = await this.db.collection('rate_cards').findOne<RateCardRow>(
      {
        category_id: categoryId,
        vehicle_type: vehicleType,
        is_active: 1,
        effective_from: { $lte: now },
        $or: [{ effective_to: null }, { effective_to: { $gt: now } }],
      },
      { sort: { effective_from: -1 }, projection: { _id: 0 } },
    );
    if (!card) {
      throw unprocessable('RATE_CARD_MISSING', 'This vehicle is not priced yet. Choose another vehicle.');
    }
    return card;
  }

  async estimate(riderId: string, input: EstimateInput) {
    await this.assertCategoryVehicle(input.category_id, input.vehicle_type);
    const card = await this.getRateCard(input.category_id, input.vehicle_type);
    const distanceKm = roadDistanceKm(input.pickup.lat, input.pickup.lng, input.dropoff.lat, input.dropoff.lng);
    const { amountCents, distanceCents } = computeFareCents(card.base_fare_cents, card.per_km_rate_cents, distanceKm);
    const etaMinutes = Math.max(1, Math.ceil((distanceKm / 20) * 60));
    const routeHash = sha256Hex(
      `${input.pickup.lat.toFixed(5)},${input.pickup.lng.toFixed(5)}>${input.dropoff.lat.toFixed(5)},${input.dropoff.lng.toFixed(5)}`,
    );

    const now = nowIso();
    const validity = await this.config.getNumber('estimate_validity_seconds');
    const expiresAt = addSeconds(now, validity);
    const id = newId('est');

    const breakdown = [
      { label: 'Base fare', amount: centsToMoney(card.base_fare_cents) },
      {
        label: `Distance (${distanceKm.toFixed(1)} km × $${centsToMoney(card.per_km_rate_cents)})`,
        amount: centsToMoney(distanceCents),
      },
    ];

    await this.db.collection('fare_estimates').insertOne({
      _id: id as never,
      id,
      rider_id: riderId,
      category_id: input.category_id,
      vehicle_type: input.vehicle_type,
      pickup_lat: input.pickup.lat,
      pickup_lng: input.pickup.lng,
      pickup_address: input.pickup.address ?? null,
      dropoff_lat: input.dropoff.lat,
      dropoff_lng: input.dropoff.lng,
      dropoff_address: input.dropoff.address ?? null,
      distance_km: distanceKm,
      eta_minutes: etaMinutes,
      amount_cents: amountCents,
      base_fare_cents: card.base_fare_cents,
      per_km_rate_cents: card.per_km_rate_cents,
      breakdown: JSON.stringify(breakdown),
      route_hash: routeHash,
      expires_at: expiresAt,
      created_at: now,
    });

    const signature = hmacSign(`${id}:${amountCents}:${expiresAt}:${routeHash}`, this.secret);
    const estimateId = `${id}.${signature}`;

    return {
      estimate_id: estimateId,
      amount: centsToMoney(amountCents),
      currency: card.currency,
      distance_km: round2(distanceKm),
      eta_minutes: etaMinutes,
      breakdown,
      waiting_policy: {
        grace_minutes: await this.config.getNumber('waiting_grace_minutes'),
        rate_per_minute: centsToMoney(await this.config.getNumber('waiting_rate_per_minute_cents')),
      },
      expires_at: expiresAt,
    };
  }

  /** Returns the stored estimate when the signed token is valid and owned by the rider. */
  async verifyEstimateToken(estimateId: string, riderId: string): Promise<EstimateRow> {
    const [id, signature] = estimateId.split('.');
    const expired = async (message: string) => {
      const freshEstimate = await this.freshEstimateFor(riderId, null);
      return conflict('ESTIMATE_EXPIRED', message, { fresh_estimate: freshEstimate });
    };
    if (!id || !signature) {
      throw await expired('This price is not valid. Confirm the new price to book.');
    }
    const row = await this.db.collection('fare_estimates').findOne<EstimateRow>({ _id: id as never }, { projection: { _id: 0 } });
    if (!row) {
      throw await expired('This price is not valid. Confirm the new price to book.');
    }
    const expected = hmacSign(`${row.id}:${row.amount_cents}:${row.expires_at}:${row.route_hash}`, this.secret);
    if (!hmacVerify(`${row.id}:${row.amount_cents}:${row.expires_at}:${row.route_hash}`, signature, this.secret) || signature !== expected) {
      throw await expired('This price is not valid. Confirm the new price to book.');
    }
    if (row.rider_id !== riderId) throw forbidden('This price belongs to another account.');
    if (row.expires_at <= nowIso()) {
      throw conflict('ESTIMATE_EXPIRED', 'This price has expired. Confirm the new price to book.', {
        fresh_estimate: await this.refreshEstimate(row),
      });
    }
    return row;
  }

  private async freshEstimateFor(riderId: string, row: EstimateRow | null) {
    return row ? this.refreshEstimate(row) : undefined;
  }

  async refreshEstimate(row: EstimateRow) {
    try {
      return await this.estimate(row.rider_id, {
        pickup: { lat: row.pickup_lat, lng: row.pickup_lng, address: row.pickup_address ?? undefined },
        dropoff: { lat: row.dropoff_lat, lng: row.dropoff_lng, address: row.dropoff_address ?? undefined },
        category_id: row.category_id,
        vehicle_type: row.vehicle_type as '3w' | '4w',
      });
    } catch (err) {
      if (err instanceof ApiError) return null;
      throw err;
    }
  }

  async getEstimateRow(id: string): Promise<EstimateRow | undefined> {
    const row = await this.db.collection('fare_estimates').findOne<EstimateRow>({ _id: id as never }, { projection: { _id: 0 } });
    return row ?? undefined;
  }
}
