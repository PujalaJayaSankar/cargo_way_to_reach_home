import { Injectable } from '@nestjs/common';
import { DatabaseService, isDuplicateKeyError } from '../db/database.service';
import { ConfigService } from '../config/config.service';
import { FareService, CategoryRow } from '../fare/fare.service';
import { conflict, forbidden, notFound } from '../common/errors';
import {
  addHours, addSeconds, centsToMoney, haversineKm, newId, nowIso, parseJson, round2, secondsBetween,
} from '../common/util';
import type { RequestUser } from '../auth/auth.guard';

export interface BookingRow {
  id: string;
  rider_id: string;
  driver_id: string | null;
  vehicle_id: string | null;
  category_id: string;
  vehicle_type: string;
  pickup_lat: number;
  pickup_lng: number;
  pickup_address: string;
  drop_lat: number;
  drop_lng: number;
  drop_address: string;
  distance_km: number;
  estimate_id: string | null;
  base_fare_cents: number;
  estimated_fare_cents: number;
  final_fare_cents: number | null;
  waiting_charge_cents: number;
  status: string;
  version: number;
  requested_at: string;
  accepted_at: string | null;
  en_route_at: string | null;
  arrived_pickup_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  match_deadline_at: string;
  created_at: string;
  updated_at: string;
}

interface OfferRow {
  id: string;
  booking_id: string;
  driver_id: string;
  status: string;
  expires_at: string;
  created_at: string;
}

interface DriverRow {
  id: string;
  user_id: string;
  license_number: string;
  verification_status: string;
  verification_reason: string | null;
  rating: number;
  rating_count: number;
  is_online: number;
  last_seen: string | null;
  last_lat: number | null;
  last_lng: number | null;
}

interface VehicleRow {
  id: string;
  driver_id: string;
  vehicle_number: string;
  vehicle_type: string;
  capacity_kg: number;
  status: string;
}

interface RefundRow {
  id: string;
  booking_id: string;
  amount_cents: number;
  reason: string;
  mode: string;
  status: string;
  sla_due_at: string;
  reviewed_by: string | null;
  processed_at: string | null;
  created_at: string;
}

const ACTIVE_STATUSES = ['ACCEPTED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT'];
const RIDER_CANCELLABLE = ['REQUESTED', 'ACCEPTED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT'];
const DRIVER_CANCELLABLE = ['ACCEPTED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT'];
const NO_ID = { _id: 0 } as const;

@Injectable()
export class BookingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly fare: FareService,
  ) {}

  private bookings() {
    return this.db.collection('bookings');
  }

  private offers() {
    return this.db.collection('offers');
  }

  private drivers() {
    return this.db.collection('drivers');
  }

  private vehicles() {
    return this.db.collection('vehicles');
  }

  // ---------------------------------------------------------------- helpers

  private async getBookingRow(id: string): Promise<BookingRow> {
    const row = await this.bookings().findOne<BookingRow>({ _id: id as never }, { projection: NO_ID });
    if (!row) throw notFound('We could not find that booking.');
    return row;
  }

  private async driverForUser(userId: string): Promise<DriverRow> {
    const driver = await this.drivers().findOne<DriverRow>({ user_id: userId }, { projection: NO_ID });
    if (!driver) throw forbidden('Only verified drivers can do this action.');
    return driver;
  }

  private async vehicleForDriver(driverId: string): Promise<VehicleRow> {
    const vehicle = await this.vehicles().findOne<VehicleRow>({ driver_id: driverId }, { projection: NO_ID });
    if (!vehicle) throw forbidden('Your vehicle is not set up yet.');
    return vehicle;
  }

  private async activeBookingForDriver(driverId: string): Promise<BookingRow | null> {
    return this.bookings().findOne<BookingRow>(
      { driver_id: driverId, status: { $in: ACTIVE_STATUSES } },
      { projection: NO_ID },
    );
  }

  private async event(bookingId: string, type: string, actorType: string, actorId: string, payload: Record<string, unknown> = {}): Promise<void> {
    await this.db.collection('booking_events').insertOne({
      booking_id: bookingId,
      event_type: type,
      actor_type: actorType,
      actor_id: actorId,
      payload: JSON.stringify(payload),
      created_at: nowIso(),
    });
  }

  private async paidCents(bookingId: string): Promise<number> {
    const rows = await this.db.collection('payments').aggregate<{ total: number }>([
      { $match: { booking_id: bookingId, status: 'CAPTURED' } },
      { $group: { _id: null, total: { $sum: '$amount_cents' } } },
    ]).toArray();
    return rows[0]?.total ?? 0;
  }

  private async freeCancel(row: BookingRow, now: string): Promise<boolean> {
    const window = await this.config.getNumber('cancel_free_window_seconds');
    if (secondsBetween(row.requested_at, now) <= window) return true;
    if (!row.accepted_at) return true;
    if (!row.en_route_at) return true;
    return false;
  }

  // ---------------------------------------------------------------- create

  async createBooking(rider: RequestUser, input: { estimate_id: string }) {
    if (rider.role !== 'RIDER') throw forbidden('Only rider accounts can book a vehicle.');
    const estimate = await this.fare.verifyEstimateToken(input.estimate_id, rider.id);
    await this.fare.assertCategoryVehicle(estimate.category_id, estimate.vehicle_type as '3w' | '4w');

    const open = await this.bookings().findOne<{ id: string }>(
      { rider_id: rider.id, status: 'REQUESTED' },
      { projection: { _id: 0, id: 1 } },
    );
    if (open) {
      throw conflict('BOOKING_ALREADY_OPEN', 'You already have an open booking request.', { booking_id: open.id });
    }

    const now = nowIso();
    const id = newId('bkg');
    const matchDeadline = addSeconds(now, await this.config.getNumber('match_timeout_seconds'));

    try {
      await this.bookings().insertOne({
        _id: id as never,
        id,
        rider_id: rider.id,
        driver_id: null,
        vehicle_id: null,
        category_id: estimate.category_id,
        vehicle_type: estimate.vehicle_type,
        pickup_lat: estimate.pickup_lat,
        pickup_lng: estimate.pickup_lng,
        pickup_address: estimate.pickup_address ?? 'Pickup',
        drop_lat: estimate.dropoff_lat,
        drop_lng: estimate.dropoff_lng,
        drop_address: estimate.dropoff_address ?? 'Drop-off',
        distance_km: estimate.distance_km,
        estimate_id: estimate.id,
        base_fare_cents: estimate.base_fare_cents,
        estimated_fare_cents: estimate.amount_cents,
        final_fare_cents: null,
        waiting_charge_cents: 0,
        status: 'REQUESTED',
        version: 1,
        requested_at: now,
        accepted_at: null,
        en_route_at: null,
        arrived_pickup_at: null,
        started_at: null,
        completed_at: null,
        cancelled_at: null,
        cancellation_reason: null,
        match_deadline_at: matchDeadline,
        created_at: now,
        updated_at: now,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw conflict('BOOKING_ALREADY_OPEN', 'You already have an open booking request.');
      }
      throw err;
    }
    await this.event(id, 'booking.requested', 'RIDER', rider.id, { estimate_id: estimate.id });

    await this.dispatchOffer(id);
    return this.toResponse(await this.getBookingRow(id), rider);
  }

  // ---------------------------------------------------------------- read

  async getBooking(id: string, user: RequestUser) {
    const row = await this.getBookingRow(id);
    await this.assertCanView(row, user);
    return this.toResponse(row, user);
  }

  async listBookings(user: RequestUser) {
    let rows: BookingRow[];
    if (user.role === 'DRIVER') {
      const driver = await this.driverForUser(user.id);
      rows = await this.bookings().find<BookingRow>({ driver_id: driver.id }, { projection: NO_ID })
        .sort({ created_at: -1 }).limit(100).toArray();
    } else {
      rows = await this.bookings().find<BookingRow>({ rider_id: user.id }, { projection: NO_ID })
        .sort({ created_at: -1 }).limit(100).toArray();
    }
    const bookings = [];
    for (const r of rows) bookings.push(await this.toResponse(r, user));
    return { bookings };
  }

  private async assertCanView(row: BookingRow, user: RequestUser): Promise<void> {
    if (user.role === 'ADMIN' || user.role === 'SUPPORT' || user.role === 'OPS') return;
    if (row.rider_id === user.id) return;
    if (user.role === 'DRIVER') {
      const driver = await this.driverForUser(user.id);
      if (row.driver_id === driver.id) return;
    }
    throw forbidden('You do not have access to this booking.');
  }

  private async toResponse(row: BookingRow, viewer: RequestUser) {
    const now = nowIso();
    const liveStatus = ACTIVE_STATUSES.includes(row.status);
    const viewerIsRider = row.rider_id === viewer.id;

    const [d, vehicle, estimateRow, paid, ratedDoc, viewerDriver, disputeWindow, cancelFree] = await Promise.all([
      row.driver_id
        ? this.drivers().findOne<DriverRow>({ _id: row.driver_id as never }, { projection: NO_ID })
        : Promise.resolve(null),
      row.vehicle_id
        ? this.vehicles().findOne<VehicleRow>({ _id: row.vehicle_id as never }, { projection: NO_ID })
        : Promise.resolve(null),
      row.estimate_id
        ? this.db.collection('fare_estimates').findOne<{ breakdown: string }>(
          { _id: row.estimate_id as never }, { projection: { _id: 0, breakdown: 1 } },
        )
        : Promise.resolve(null),
      this.paidCents(row.id),
      this.db.collection('ratings').findOne(
        { booking_id: row.id, rater_user_id: viewer.id }, { projection: { _id: 1 } },
      ),
      viewer.role === 'DRIVER'
        ? this.drivers().findOne<{ id: string }>({ user_id: viewer.id }, { projection: { _id: 0, id: 1 } })
        : Promise.resolve(null),
      this.config.getNumber('dispute_window_hours'),
      RIDER_CANCELLABLE.includes(row.status) ? this.freeCancel(row, now) : Promise.resolve(false),
    ]);

    const viewerDriverId = viewerDriver?.id ?? null;
    const viewerIsDriver = viewer.role === 'DRIVER' && row.driver_id !== null && viewerDriverId === row.driver_id;

    let driver = null as null | Record<string, unknown>;
    if (d) {
      const du = await this.db.collection('users').findOne<{ full_name: string | null }>(
        { _id: d.user_id as never }, { projection: { _id: 0, full_name: 1 } },
      );
      // Live location is shared only while the trip is active, and only with
      // the rider on this trip and the assigned driver.
      const showLive = liveStatus && (viewerIsRider || viewerIsDriver) && d.last_lat !== null && d.last_lng !== null;
      driver = {
        id: d.id,
        name: du?.full_name ?? 'Driver',
        rating: Number(d.rating.toFixed(2)),
        vehicle_number: vehicle?.vehicle_number ?? null,
        vehicle_type: vehicle?.vehicle_type ?? row.vehicle_type,
        location: showLive ? { lat: d.last_lat, lng: d.last_lng, updated_at: d.last_seen } : null,
      };
    }

    const breakdown = estimateRow ? parseJson<Array<{ label: string; amount: string }>>(estimateRow.breakdown, []) : [];
    const due = (row.final_fare_cents ?? row.estimated_fare_cents) - paid;
    const rated = Boolean(ratedDoc);
    const withinDispute = row.completed_at ? now <= addHours(row.completed_at, disputeWindow) : false;

    const isRider = row.rider_id === viewer.id;
    const isAssignedDriver = viewerIsDriver;

    const actions = {
      can_cancel: isRider ? RIDER_CANCELLABLE.includes(row.status) : isAssignedDriver && DRIVER_CANCELLABLE.includes(row.status),
      cancel_free: cancelFree,
      can_pay: isRider && row.status === 'COMPLETED' && due > 0,
      can_rate: (isRider || isAssignedDriver) && row.status === 'COMPLETED' && !rated,
      can_dispute: (isRider || isAssignedDriver) && row.status === 'COMPLETED' && withinDispute,
      can_share: isRider && ['ACCEPTED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT'].includes(row.status),
    };

    return {
      id: row.id,
      status: row.status,
      version: row.version,
      rider_id: row.rider_id,
      driver,
      category_id: row.category_id,
      vehicle_type: row.vehicle_type,
      pickup: { lat: row.pickup_lat, lng: row.pickup_lng, address: row.pickup_address },
      dropoff: { lat: row.drop_lat, lng: row.drop_lng, address: row.drop_address },
      distance_km: row.distance_km,
      estimate: {
        amount: centsToMoney(row.estimated_fare_cents),
        currency: 'USD',
        breakdown,
      },
      final_fare: row.final_fare_cents !== null ? centsToMoney(row.final_fare_cents) : null,
      waiting_charge: centsToMoney(row.waiting_charge_cents),
      adjustments: [],
      actions,
      timestamps: {
        requested_at: row.requested_at,
        accepted_at: row.accepted_at,
        en_route_at: row.en_route_at,
        arrived_pickup_at: row.arrived_pickup_at,
        started_at: row.started_at,
        completed_at: row.completed_at,
        cancelled_at: row.cancelled_at,
        match_deadline_at: row.match_deadline_at,
      },
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  // ---------------------------------------------------------------- cancel

  async cancelBooking(user: RequestUser, bookingId: string, reason: string) {
    const row = await this.getBookingRow(bookingId);
    const now = nowIso();

    let actor: 'RIDER' | 'DRIVER';
    let driverIdForEvent = user.id;
    if (row.rider_id === user.id) {
      actor = 'RIDER';
      if (!RIDER_CANCELLABLE.includes(row.status)) {
        throw conflict('INVALID_STATE_TRANSITION', 'This trip can no longer be cancelled in the app.');
      }
    } else if (user.role === 'DRIVER') {
      const driver = await this.driverForUser(user.id);
      if (row.driver_id !== driver.id) throw forbidden('You do not have access to this booking.');
      if (!DRIVER_CANCELLABLE.includes(row.status)) {
        throw conflict('INVALID_STATE_TRANSITION', 'This trip can no longer be cancelled in the app.');
      }
      actor = 'DRIVER';
      driverIdForEvent = driver.id;
    } else {
      throw forbidden('You do not have access to this booking.');
    }
    if (row.status === 'CANCELLED' || row.status === 'COMPLETED' || row.status === 'EXPIRED') {
      throw conflict('INVALID_STATE_TRANSITION', 'This trip can no longer be cancelled in the app.');
    }

    const [freeByWindow, refundSlaHours, partialPct] = await Promise.all([
      this.freeCancel(row, now),
      this.config.getNumber('refund_sla_hours'),
      this.config.getNumber('refund_auto_partial_base_fare_pct'),
    ]);
    const free = actor === 'DRIVER' ? true : freeByWindow;

    const refundId = newId('rfd');
    const slaDue = addHours(now, refundSlaHours);
    const refund: RefundRow = free
      ? {
        id: refundId,
        booking_id: row.id,
        amount_cents: row.estimated_fare_cents,
        reason: actor === 'DRIVER' ? 'driver_cancelled' : 'free_cancel_window',
        mode: 'AUTO',
        status: 'PROCESSED',
        sla_due_at: now,
        reviewed_by: null,
        processed_at: now,
        created_at: now,
      }
      : {
        id: refundId,
        booking_id: row.id,
        amount_cents: row.estimated_fare_cents,
        reason: 'cancelled_after_en_route',
        mode: 'MANUAL',
        status: 'PENDING',
        sla_due_at: slaDue,
        reviewed_by: null,
        processed_at: null,
        created_at: now,
      };
    await this.db.collection('refunds').insertOne({
      _id: refundId as never,
      ...refund,
      payment_id: null,
      updated_at: now,
    });
    await this.bookings().updateOne(
      { _id: row.id as never },
      {
        $set: {
          status: 'CANCELLED', cancelled_at: now, cancellation_reason: reason, updated_at: now,
        },
        $inc: { version: 1 },
      },
    );
    await this.offers().updateMany({ booking_id: row.id, status: 'PENDING' }, { $set: { status: 'EXPIRED' } });
    await this.event(row.id, 'booking.cancelled', actor, driverIdForEvent, { reason, mode: refund.mode });

    const message = free
      ? `You cancelled in time. A full refund of $${centsToMoney(refund.amount_cents)} is on the way.`
      : `Your cancellation needs a quick review. We will respond within ${refundSlaHours} hours.`;
    return {
      booking_id: row.id,
      status: 'CANCELLED',
      refund: free
        ? { eligible: true, mode: 'AUTO', amount: centsToMoney(refund.amount_cents), status: 'PROCESSED', sla_hours: null }
        : {
          eligible: true,
          mode: 'MANUAL',
          amount: centsToMoney(refund.amount_cents),
          status: 'PENDING',
          sla_hours: refundSlaHours,
          sla_due_at: refund.sla_due_at,
          auto_partial_amount: centsToMoney(Math.round((row.base_fare_cents * partialPct) / 100)),
        },
      message,
    };
  }

  // ---------------------------------------------------------------- dispatch

  /** Create the next offer for a REQUESTED booking, to the nearest eligible driver not yet offered. */
  async dispatchOffer(bookingId: string): Promise<OfferRow | null> {
    const booking = await this.getBookingRow(bookingId);
    if (booking.status !== 'REQUESTED') return null;
    const cat = await this.db.collection('categories').findOne<CategoryRow>({ _id: booking.category_id as never }, { projection: NO_ID });
    if (!cat) return null;
    const allowed = parseJson<string[]>(cat.allowed_vehicle_types, []);
    if (!allowed.includes(booking.vehicle_type)) return null;

    const fleet = await this.vehicles().find<VehicleRow>(
      { status: 'AVAILABLE', vehicle_type: { $in: allowed }, capacity_kg: { $gte: cat.min_capacity_kg } },
      { projection: NO_ID },
    ).toArray();
    const driverIds = [...new Set(fleet.map((v) => v.driver_id))];
    if (driverIds.length === 0) return null;

    const [drivers, busy, pending, offered] = await Promise.all([
      this.drivers().find<DriverRow>(
        { _id: { $in: driverIds as never[] }, is_online: 1, verification_status: 'APPROVED' },
        { projection: NO_ID },
      ).toArray(),
      this.bookings().find({ driver_id: { $in: driverIds }, status: { $in: ACTIVE_STATUSES } }, { projection: { _id: 0, driver_id: 1 } }).toArray(),
      this.offers().find({ driver_id: { $in: driverIds }, status: 'PENDING' }, { projection: { _id: 0, driver_id: 1 } }).toArray(),
      this.offers().find({ booking_id: bookingId, driver_id: { $in: driverIds } }, { projection: { _id: 0, driver_id: 1 } }).toArray(),
    ]);
    const skip = new Set<string>([
      ...busy.map((b) => b.driver_id as string),
      ...pending.map((o) => o.driver_id as string),
      ...offered.map((o) => o.driver_id as string),
    ]);

    const [minRating, minCount, ttl] = await Promise.all([
      this.config.getNumber('driver_min_rating'),
      this.config.getNumber('driver_min_rating_count'),
      this.config.getNumber('offer_ttl_seconds'),
    ]);
    const eligible = drivers
      .filter((d) => !skip.has(d.id))
      .filter((d) => d.verification_status === 'APPROVED')
      .filter((d) => d.rating_count < minCount || d.rating >= minRating)
      .map((d) => ({
        d,
        dist: d.last_lat !== null && d.last_lng !== null
          ? haversineKm(booking.pickup_lat, booking.pickup_lng, d.last_lat, d.last_lng)
          : Number.POSITIVE_INFINITY,
      }))
      .sort((a, b) => a.dist - b.dist || b.d.rating - a.d.rating);

    const now = nowIso();
    for (const { d } of eligible) {
      const offerId = newId('off');
      const expiresAt = addSeconds(now, ttl);
      try {
        await this.offers().insertOne({
          _id: offerId as never,
          id: offerId,
          booking_id: bookingId,
          driver_id: d.id,
          status: 'PENDING',
          expires_at: expiresAt,
          created_at: now,
        });
        await this.event(bookingId, 'offer.created', 'SYSTEM', 'dispatcher', { offer_id: offerId, driver_id: d.id, expires_at: expiresAt });
        return { id: offerId, booking_id: bookingId, driver_id: d.id, status: 'PENDING', expires_at: expiresAt, created_at: now };
      } catch {
        // The driver got a pending offer from another booking in between; try the next candidate.
      }
    }
    return null;
  }

  async listOffers(driverUserId: string) {
    const driver = await this.driverForUser(driverUserId);
    const now = nowIso();
    const rows = await this.offers().find<OfferRow>(
      { driver_id: driver.id, status: 'PENDING', expires_at: { $gt: now } },
      { projection: NO_ID },
    ).sort({ created_at: -1 }).toArray();

    const bookingIds = [...new Set(rows.map((o) => o.booking_id))];
    const bookingRows = bookingIds.length > 0
      ? await this.bookings().find<BookingRow>({ _id: { $in: bookingIds as never[] } }, { projection: NO_ID }).toArray()
      : [];
    const catIds = [...new Set(bookingRows.map((b) => b.category_id))];
    const catRows = catIds.length > 0
      ? await this.db.collection('categories').find<CategoryRow>({ _id: { $in: catIds as never[] } }, { projection: { _id: 0, id: 1, name: 1 } }).toArray()
      : [];
    const bookingById = new Map(bookingRows.map((b) => [b.id, b]));
    const catById = new Map(catRows.map((c) => [c.id, c]));

    const offers = [];
    for (const o of rows) {
      const b = bookingById.get(o.booking_id);
      if (!b) continue;
      offers.push({
        offer_id: o.id,
        booking_id: o.booking_id,
        expires_at: o.expires_at,
        pickup_address: b.pickup_address,
        drop_address: b.drop_address,
        category: b.category_id,
        category_name: catById.get(b.category_id)?.name,
        vehicle_type: b.vehicle_type,
        estimated_fare: centsToMoney(b.estimated_fare_cents),
        distance_km: b.distance_km,
        pickup: { lat: b.pickup_lat, lng: b.pickup_lng },
        dropoff: { lat: b.drop_lat, lng: b.drop_lng },
      });
    }
    return { offers };
  }

  async acceptOffer(driverUserId: string, offerId: string) {
    const driver = await this.driverForUser(driverUserId);
    const now = nowIso();
    const offer = await this.offers().findOne<OfferRow>({ _id: offerId as never }, { projection: NO_ID });
    if (!offer || offer.driver_id !== driver.id) throw notFound('This trip request is no longer available.');
    if (offer.status !== 'PENDING' || offer.expires_at <= now) {
      if (offer.status === 'PENDING') await this.offers().updateOne({ _id: offerId as never }, { $set: { status: 'EXPIRED' } });
      throw conflict('OFFER_EXPIRED', 'This trip request has expired.');
    }
    if (driver.verification_status !== 'APPROVED') {
      throw conflict('DRIVER_NOT_VERIFIED', 'Your documents must be approved before you can take trips.');
    }
    if (!driver.is_online) {
      throw conflict('OFFER_EXPIRED', 'Go online to accept trip requests.');
    }

    const booking = await this.getBookingRow(offer.booking_id);
    if (booking.status !== 'REQUESTED') {
      await this.offers().updateOne({ _id: offerId as never }, { $set: { status: 'EXPIRED' } });
      throw conflict('OFFER_EXPIRED', 'This trip is no longer available.');
    }
    const active = await this.activeBookingForDriver(driver.id);
    if (active) {
      await this.offers().updateOne({ _id: offerId as never }, { $set: { status: 'EXPIRED' } });
      throw conflict('OFFER_EXPIRED', 'Finish your current trip before taking a new one.');
    }
    const vehicle = await this.vehicleForDriver(driver.id);
    try {
      const updated = await this.bookings().updateOne(
        { _id: booking.id as never, status: 'REQUESTED' },
        {
          $set: {
            driver_id: driver.id, vehicle_id: vehicle.id, status: 'ACCEPTED', accepted_at: now, updated_at: now,
          },
          $inc: { version: 1 },
        },
      );
      if (updated.modifiedCount === 0) {
        await this.offers().updateOne({ _id: offerId as never }, { $set: { status: 'EXPIRED' } });
        throw conflict('OFFER_EXPIRED', 'This trip is no longer available.');
      }
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        await this.offers().updateOne({ _id: offerId as never }, { $set: { status: 'EXPIRED' } });
        throw conflict('OFFER_EXPIRED', 'Finish your current trip before taking a new one.');
      }
      throw err;
    }
    await this.offers().updateOne({ _id: offerId as never }, { $set: { status: 'ACCEPTED' } });
    await this.offers().updateMany(
      { booking_id: booking.id, _id: { $ne: offerId as never }, status: 'PENDING' },
      { $set: { status: 'EXPIRED' } },
    );
    await this.event(booking.id, 'booking.accepted', 'DRIVER', driver.id, { offer_id: offerId });

    return this.toResponse(await this.getBookingRow(offer.booking_id), { id: driverUserId, role: 'DRIVER' });
  }

  async rejectOffer(driverUserId: string, offerId: string) {
    const driver = await this.driverForUser(driverUserId);
    const offer = await this.offers().findOne<OfferRow>({ _id: offerId as never }, { projection: NO_ID });
    if (!offer || offer.driver_id !== driver.id) throw notFound('This trip request is no longer available.');
    if (offer.status !== 'PENDING') throw conflict('OFFER_EXPIRED', 'This trip request has expired.');
    await this.offers().updateOne({ _id: offerId as never }, { $set: { status: 'REJECTED' } });
    await this.event(offer.booking_id, 'offer.rejected', 'DRIVER', driver.id, { offer_id: offerId });
    await this.dispatchOffer(offer.booking_id);
    return { offer_id: offerId, status: 'REJECTED' };
  }

  // ---------------------------------------------------------------- driver trip steps

  private async assignedBooking(driverUserId: string, bookingId: string): Promise<{ row: BookingRow; driver: DriverRow }> {
    const driver = await this.driverForUser(driverUserId);
    const row = await this.getBookingRow(bookingId);
    if (row.driver_id !== driver.id) throw forbidden('This trip is not assigned to you.');
    return { row, driver };
  }

  private stateError(row: BookingRow) {
    return conflict('INVALID_STATE_TRANSITION', `You cannot do this step while the trip is ${row.status.toLowerCase().replace(/_/g, ' ')}.`);
  }

  async enRoute(driverUserId: string, bookingId: string) {
    const { row, driver } = await this.assignedBooking(driverUserId, bookingId);
    if (row.status !== 'ACCEPTED') throw this.stateError(row);
    const now = nowIso();
    await this.bookings().updateOne(
      { _id: row.id as never },
      {
        $set: { status: 'EN_ROUTE_TO_PICKUP', en_route_at: row.en_route_at ?? now, updated_at: now },
        $inc: { version: 1 },
      },
    );
    await this.event(row.id, 'booking.en_route', 'DRIVER', driver.id);
    return this.toResponse(await this.getBookingRow(row.id), { id: driverUserId, role: 'DRIVER' });
  }

  async arrivePickup(driverUserId: string, bookingId: string) {
    const { row, driver } = await this.assignedBooking(driverUserId, bookingId);
    if (!['ACCEPTED', 'EN_ROUTE_TO_PICKUP'].includes(row.status)) throw this.stateError(row);
    const now = nowIso();
    await this.bookings().updateOne(
      { _id: row.id as never },
      {
        $set: {
          status: 'ARRIVED_PICKUP', arrived_pickup_at: now, en_route_at: row.en_route_at ?? now, updated_at: now,
        },
        $inc: { version: 1 },
      },
    );
    await this.event(row.id, 'booking.arrived_pickup', 'DRIVER', driver.id);
    return this.toResponse(await this.getBookingRow(row.id), { id: driverUserId, role: 'DRIVER' });
  }

  async startTrip(driverUserId: string, bookingId: string) {
    const { row, driver } = await this.assignedBooking(driverUserId, bookingId);
    if (row.status !== 'ARRIVED_PICKUP') throw this.stateError(row);
    const now = nowIso();
    const [grace, rate] = await Promise.all([
      this.config.getNumber('waiting_grace_minutes'),
      this.config.getNumber('waiting_rate_per_minute_cents'),
    ]);
    const waitedSeconds = row.arrived_pickup_at ? secondsBetween(row.arrived_pickup_at, now) : 0;
    const billableMinutes = Math.max(0, Math.floor(waitedSeconds / 60) - grace);
    const waitingCents = billableMinutes * rate;
    await this.bookings().updateOne(
      { _id: row.id as never },
      {
        $set: { status: 'IN_TRANSIT', started_at: now, waiting_charge_cents: waitingCents, updated_at: now },
        $inc: { version: 1 },
      },
    );
    await this.event(row.id, 'booking.started', 'DRIVER', driver.id, { waiting_charge_cents: waitingCents });
    return this.toResponse(await this.getBookingRow(row.id), { id: driverUserId, role: 'DRIVER' });
  }

  async completeTrip(driverUserId: string, bookingId: string) {
    const { row, driver } = await this.assignedBooking(driverUserId, bookingId);
    if (row.status !== 'IN_TRANSIT') throw this.stateError(row);
    const now = nowIso();
    const finalCents = row.estimated_fare_cents + row.waiting_charge_cents;
    await this.bookings().updateOne(
      { _id: row.id as never },
      {
        $set: {
          status: 'COMPLETED', completed_at: now, final_fare_cents: finalCents, updated_at: now,
        },
        $inc: { version: 1 },
      },
    );
    await this.event(row.id, 'booking.completed', 'DRIVER', driver.id, { final_fare_cents: finalCents });
    return this.toResponse(await this.getBookingRow(row.id), { id: driverUserId, role: 'DRIVER' });
  }

  // ---------------------------------------------------------------- background sweep

  /** Expire offers and unmatched requests, and apply the 48 h refund SLA (TRD 3.6, 6.3). */
  async sweep(): Promise<{ expired_offers: number; expired_bookings: number; sla_refunds: number }> {
    const now = nowIso();
    const expiredOffers = await this.offers().updateMany(
      { status: 'PENDING', expires_at: { $lte: now } },
      { $set: { status: 'EXPIRED' } },
    );
    const stale = await this.bookings().find<BookingRow>(
      { status: 'REQUESTED', match_deadline_at: { $lte: now } },
      { projection: { _id: 0, id: 1 } },
    ).toArray();
    let expiredBookings = 0;
    for (const b of stale) {
      const closed = await this.bookings().updateOne(
        { _id: b.id as never, status: 'REQUESTED' },
        { $set: { status: 'EXPIRED', updated_at: now }, $inc: { version: 1 } },
      );
      if (closed.modifiedCount === 0) continue;
      expiredBookings += 1;
      await this.offers().updateMany({ booking_id: b.id, status: 'PENDING' }, { $set: { status: 'EXPIRED' } });
      await this.event(b.id, 'booking.expired', 'SYSTEM', 'scheduler');
    }

    const pct = await this.config.getNumber('refund_auto_partial_base_fare_pct');
    const due = await this.db.collection('refunds').find<RefundRow>(
      { status: 'PENDING', mode: 'MANUAL', sla_due_at: { $lte: now } },
      { projection: NO_ID },
    ).toArray();
    const bookingIds = [...new Set(due.map((r) => r.booking_id))];
    const bookingRows = bookingIds.length > 0
      ? await this.bookings().find<BookingRow>({ _id: { $in: bookingIds as never[] } }, { projection: { _id: 0, id: 1, base_fare_cents: 1 } }).toArray()
      : [];
    const baseById = new Map(bookingRows.map((b) => [b.id, b.base_fare_cents]));
    for (const r of due) {
      const partial = Math.round(((baseById.get(r.booking_id) ?? 0) * pct) / 100);
      await this.db.collection('refunds').updateOne(
        { _id: r.id as never },
        { $set: { amount_cents: partial, mode: 'AUTO_SLA_PARTIAL', status: 'PROCESSED', processed_at: now, updated_at: now } },
      );
    }
    return { expired_offers: expiredOffers.modifiedCount, expired_bookings: expiredBookings, sla_refunds: due.length };
  }

  // ---------------------------------------------------------------- driver earnings / location

  /** Driver profile for the signed-in driver, including the admin approval state. */
  async driverProfile(driverUserId: string) {
    const driver = await this.driverForUser(driverUserId);
    const [user, vehicle] = await Promise.all([
      this.db.collection('users').findOne<{ full_name: string | null; phone: string }>({ _id: driverUserId as never }, { projection: { _id: 0, full_name: 1, phone: 1 } }),
      this.vehicles().findOne<VehicleRow>({ driver_id: driver.id }, { projection: NO_ID }),
    ]);
    return {
      id: driver.id,
      full_name: user?.full_name ?? null,
      phone: user?.phone ?? null,
      verification_status: driver.verification_status,
      verification_reason: driver.verification_reason,
      license_number: driver.license_number,
      rating: Number(driver.rating.toFixed(2)),
      rating_count: driver.rating_count,
      is_online: Boolean(driver.is_online),
      vehicle: vehicle
        ? { vehicle_number: vehicle.vehicle_number, vehicle_type: vehicle.vehicle_type, capacity_kg: vehicle.capacity_kg }
        : null,
    };
  }

  /** A rejected driver updates the details and sends the request to the admin again. */
  async reapplyDriver(driverUserId: string, profile: {
    full_name: string; license_number: string; vehicle_type: '3w' | '4w'; vehicle_number: string; capacity_kg?: number;
  }) {
    const driver = await this.driverForUser(driverUserId);
    if (driver.verification_status === 'APPROVED') {
      throw conflict('ALREADY_APPROVED', 'Your driver account is already approved.');
    }
    const license = profile.license_number.trim();
    const vehicleNumber = profile.vehicle_number.trim().toUpperCase();
    const nocase = { locale: 'en', strength: 2 };
    const licenseTaken = await this.drivers().findOne<{ id: string }>(
      { license_number: license, _id: { $ne: driver.id as never } }, { projection: { _id: 0, id: 1 }, collation: nocase },
    );
    if (licenseTaken) throw conflict('LICENSE_IN_USE', 'This licence number is already registered. Check the number and try again.');
    const vehicleTaken = await this.vehicles().findOne<{ id: string }>(
      { vehicle_number: vehicleNumber, driver_id: { $ne: driver.id } }, { projection: { _id: 0, id: 1 }, collation: nocase },
    );
    if (vehicleTaken) throw conflict('VEHICLE_IN_USE', 'This vehicle number is already registered. Check the number and try again.');
    const capacity = profile.capacity_kg ?? (profile.vehicle_type === '3w' ? 500 : 1200);
    await this.db.collection('users').updateOne(
      { _id: driverUserId as never },
      { $set: { full_name: profile.full_name.trim() } },
    );
    await this.drivers().updateOne(
      { _id: driver.id as never },
      { $set: { license_number: license, verification_status: 'SUBMITTED', verification_reason: null, is_online: 0 } },
    );
    const existingVehicle = await this.vehicles().findOne<{ id: string }>({ driver_id: driver.id }, { projection: { _id: 0, id: 1 } });
    if (existingVehicle) {
      await this.vehicles().updateOne(
        { _id: existingVehicle.id as never },
        { $set: { vehicle_number: vehicleNumber, vehicle_type: profile.vehicle_type, capacity_kg: capacity } },
      );
    } else {
      const vehicleId = newId('veh');
      await this.vehicles().insertOne({
        _id: vehicleId as never,
        id: vehicleId,
        driver_id: driver.id,
        vehicle_number: vehicleNumber,
        vehicle_type: profile.vehicle_type,
        capacity_kg: capacity,
        fuel_type: null,
        status: 'AVAILABLE',
        inspection_expires_at: null,
      });
    }
    return this.driverProfile(driverUserId);
  }

  /**
   * Open customer requests near an online driver, for the driver dashboard map.
   * Only approved drivers who are online receive customer locations. Each request
   * fits the driver's vehicle type and capacity.
   */
  async nearbyRequests(driverUserId: string) {
    const driver = await this.driverForUser(driverUserId);
    const approved = driver.verification_status === 'APPROVED';
    const online = approved && Boolean(driver.is_online);
    const [vehicle, active] = await Promise.all([
      this.vehicles().findOne<VehicleRow>({ driver_id: driver.id }, { projection: NO_ID }),
      this.activeBookingForDriver(driver.id),
    ]);
    const me = driver.last_lat !== null && driver.last_lng !== null
      ? { lat: driver.last_lat, lng: driver.last_lng, updated_at: driver.last_seen }
      : null;
    const activeTrip = active
      ? {
        id: active.id,
        status: active.status,
        pickup: { lat: active.pickup_lat, lng: active.pickup_lng, address: active.pickup_address },
        dropoff: { lat: active.drop_lat, lng: active.drop_lng, address: active.drop_address },
      }
      : null;
    const base = {
      approved, online, me, active_trip: activeTrip,
    };
    if (!online || !vehicle) return { ...base, requests: [] };

    const rows = await this.bookings().find<BookingRow>(
      { status: 'REQUESTED' },
      { projection: NO_ID },
    ).sort({ requested_at: -1 }).limit(100).toArray();
    const catIds = [...new Set(rows.map((r) => r.category_id))];
    const catRows = catIds.length > 0
      ? await this.db.collection('categories').find<CategoryRow>({ _id: { $in: catIds as never[] } }, { projection: NO_ID }).toArray()
      : [];
    const catById = new Map(catRows.map((c) => [c.id, c]));

    const requests = rows
      .filter((r) => {
        const c = catById.get(r.category_id);
        return Boolean(c)
          && parseJson<string[]>(c!.allowed_vehicle_types, []).includes(vehicle.vehicle_type)
          && vehicle.capacity_kg >= c!.min_capacity_kg
          && r.vehicle_type === vehicle.vehicle_type;
      })
      .map((r) => ({
        r,
        pickupDistance: me ? haversineKm(me.lat, me.lng, r.pickup_lat, r.pickup_lng) : 0,
      }))
      .filter((x) => !me || x.pickupDistance <= 15)
      .sort((a, b) => a.pickupDistance - b.pickupDistance)
      .slice(0, 20)
      .map(({ r, pickupDistance }) => ({
        booking_id: r.id,
        pickup: { lat: r.pickup_lat, lng: r.pickup_lng, address: r.pickup_address },
        drop_address: r.drop_address,
        category_id: r.category_id,
        category_name: catById.get(r.category_id)?.name,
        vehicle_type: r.vehicle_type,
        estimated_fare: centsToMoney(r.estimated_fare_cents),
        trip_distance_km: round2(r.distance_km),
        pickup_distance_km: me ? round2(pickupDistance) : null,
        requested_at: r.requested_at,
      }));
    return { ...base, requests };
  }

  async driverOnline(driverUserId: string) {
    const driver = await this.driverForUser(driverUserId);
    if (driver.verification_status !== 'APPROVED') {
      throw conflict('DRIVER_NOT_VERIFIED', 'Your documents must be approved before you can go online.');
    }
    const now = nowIso();
    await this.drivers().updateOne({ _id: driver.id as never }, { $set: { is_online: 1, last_seen: now } });
    return { is_online: true };
  }

  async driverOffline(driverUserId: string) {
    const driver = await this.driverForUser(driverUserId);
    await this.drivers().updateOne({ _id: driver.id as never }, { $set: { is_online: 0 } });
    await this.offers().updateMany({ driver_id: driver.id, status: 'PENDING' }, { $set: { status: 'EXPIRED' } });
    return { is_online: false };
  }

  async updateDriverLocation(
    driverUserId: string,
    points: Array<{ lat: number; lng: number; bearing?: number; speed_kmh?: number; accuracy_m?: number; ts?: string }>,
  ) {
    const driver = await this.driverForUser(driverUserId);
    const now = nowIso();
    const active = await this.activeBookingForDriver(driver.id);
    const docs = [];
    let last: { lat: number; lng: number } | null = null;
    for (const p of points) {
      // Accuracy filter from TRD 7.8: discard noisy points (> 50 m).
      if (p.accuracy_m !== undefined && p.accuracy_m > 50) continue;
      docs.push({
        booking_id: active?.id ?? '',
        driver_id: driver.id,
        lat: p.lat,
        lng: p.lng,
        bearing: p.bearing ?? null,
        speed_kmh: p.speed_kmh ?? null,
        recorded_at: p.ts ?? now,
      });
      last = { lat: p.lat, lng: p.lng };
    }
    if (docs.length > 0) {
      await this.db.collection('trip_locations').insertMany(docs);
      await this.drivers().updateOne(
        { _id: driver.id as never },
        { $set: { last_lat: last!.lat, last_lng: last!.lng, last_seen: now } },
      );
    }

    let bookingStatus = active?.status ?? null;
    if (active && last) {
      // The trip moves forward by itself from the driver's live location:
      // accepted -> on the way, near the pickup -> arrived, left the pickup -> moving,
      // near the drop-off -> completed.
      const arrival = Math.max(20, (await this.config.getNumber('arrival_geofence_meters')) || 150);
      const departure = Math.round(arrival * 1.5);
      const toPickupKm = haversineKm(active.pickup_lat, active.pickup_lng, last.lat, last.lng);
      const toDropoffKm = haversineKm(active.drop_lat, active.drop_lng, last.lat, last.lng);
      let current = active;
      if (current.status === 'ACCEPTED') {
        await this.enRoute(driverUserId, current.id);
        current = await this.getBookingRow(current.id);
      }
      if (current.status === 'EN_ROUTE_TO_PICKUP' && toPickupKm <= arrival / 1000) {
        await this.arrivePickup(driverUserId, current.id);
        current = await this.getBookingRow(current.id);
      } else if (current.status === 'ARRIVED_PICKUP' && toPickupKm >= departure / 1000) {
        await this.startTrip(driverUserId, current.id);
        current = await this.getBookingRow(current.id);
      } else if (current.status === 'IN_TRANSIT' && toDropoffKm <= arrival / 1000) {
        await this.completeTrip(driverUserId, current.id);
        current = await this.getBookingRow(current.id);
      }
      bookingStatus = current.status;
    }
    return { accepted: docs.length, booking_id: active?.id ?? null, booking_status: bookingStatus };
  }

  async driverEarnings(driverUserId: string, from?: string, to?: string) {
    const driver = await this.driverForUser(driverUserId);
    const fromIso = from ?? '1970-01-01T00:00:00.000Z';
    const toIso = to ?? '9999-12-31T23:59:59.999Z';
    const trips = await this.bookings().find<BookingRow>(
      { driver_id: driver.id, status: 'COMPLETED', completed_at: { $gte: fromIso, $lte: toIso } },
      { projection: NO_ID },
    ).sort({ completed_at: -1 }).toArray();
    const total = trips.reduce((sum, t) => sum + (t.final_fare_cents ?? 0), 0);
    return {
      from: fromIso,
      to: toIso,
      total_earnings: centsToMoney(total),
      trip_count: trips.length,
      trips: trips.map((t) => ({
        booking_id: t.id,
        completed_at: t.completed_at,
        fare: centsToMoney(t.final_fare_cents ?? 0),
      })),
    };
  }

  // ---------------------------------------------------------------- exports for admin tests

  async getRefundRow(id: string): Promise<RefundRow | null> {
    return this.db.collection('refunds').findOne<RefundRow>({ _id: id as never }, { projection: NO_ID });
  }
}
