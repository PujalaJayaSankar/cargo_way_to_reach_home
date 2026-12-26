import { Injectable } from '@nestjs/common';
import { DatabaseService, isDuplicateKeyError } from '../db/database.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/errors';
import { newId, nowIso } from '../common/util';
import type { RequestUser } from '../auth/auth.guard';

interface BookingLite {
  id: string;
  rider_id: string;
  driver_id: string | null;
  status: string;
}

const NO_ID = { _id: 0 } as const;

@Injectable()
export class RatingService {
  constructor(private readonly db: DatabaseService) {}

  /** FR-11 two-way rating: rider rates driver and driver rates rider, once each per trip. */
  async rate(user: RequestUser, bookingId: string, score: number, comment?: string) {
    const booking = await this.db.collection('bookings').findOne<BookingLite>(
      { _id: bookingId as never },
      { projection: { _id: 0, id: 1, rider_id: 1, driver_id: 1, status: 1 } },
    );
    if (!booking) throw notFound('We could not find that booking.');
    if (booking.status !== 'COMPLETED') {
      throw unprocessable('TRIP_NOT_COMPLETED', 'You can rate a trip after it ends.');
    }

    let raterRole: 'RIDER' | 'DRIVER';
    let rateeUserId: string;
    let driverIdToUpdate: string | null = null;

    if (booking.rider_id === user.id) {
      raterRole = 'RIDER';
      if (!booking.driver_id) throw conflict('INVALID_STATE_TRANSITION', 'This trip has no driver to rate.');
      const driver = await this.db.collection('drivers').findOne<{ id: string; user_id: string }>(
        { _id: booking.driver_id as never }, { projection: { _id: 0, id: 1, user_id: 1 } },
      );
      if (!driver) throw conflict('INVALID_STATE_TRANSITION', 'This trip has no driver to rate.');
      rateeUserId = driver.user_id;
      driverIdToUpdate = driver.id;
    } else if (user.role === 'DRIVER') {
      const driver = await this.db.collection('drivers').findOne<{ id: string }>(
        { user_id: user.id }, { projection: { _id: 0, id: 1 } },
      );
      if (!driver || booking.driver_id !== driver.id) throw forbidden('You do not have access to this booking.');
      raterRole = 'DRIVER';
      rateeUserId = booking.rider_id;
    } else {
      throw forbidden('You do not have access to this booking.');
    }

    const existing = await this.db.collection('ratings').findOne(
      { booking_id: bookingId, rater_user_id: user.id }, { projection: { _id: 1 } },
    );
    if (existing) throw conflict('RATING_EXISTS', 'You already rated this trip.');

    const id = newId('rat');
    const now = nowIso();
    try {
      await this.db.collection('ratings').insertOne({
        _id: id as never,
        id,
        booking_id: bookingId,
        rater_user_id: user.id,
        ratee_user_id: rateeUserId,
        rater_role: raterRole,
        score,
        comment: comment ?? null,
        created_at: now,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) throw conflict('RATING_EXISTS', 'You already rated this trip.');
      throw err;
    }
    if (driverIdToUpdate) {
      const d = await this.db.collection('drivers').findOne<{ rating: number; rating_count: number }>(
        { _id: driverIdToUpdate as never }, { projection: { _id: 0, rating: 1, rating_count: 1 } },
      );
      if (d) {
        const newCount = d.rating_count + 1;
        const newRating = (d.rating * d.rating_count + score) / newCount;
        await this.db.collection('drivers').updateOne(
          { _id: driverIdToUpdate as never },
          { $set: { rating: newRating, rating_count: newCount } },
        );
      }
    }
    return {
      id,
      booking_id: bookingId,
      rater_role: raterRole,
      score,
      ratee_user_id: rateeUserId,
      created_at: now,
    };
  }
}
