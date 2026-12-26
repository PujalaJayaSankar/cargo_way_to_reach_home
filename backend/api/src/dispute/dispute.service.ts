import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service';
import { ConfigService } from '../config/config.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/errors';
import { addHours, centsToMoney, moneyToCents, newId, nowIso } from '../common/util';
import type { RequestUser } from '../auth/auth.guard';

interface BookingLite {
  id: string;
  rider_id: string;
  driver_id: string | null;
  status: string;
  completed_at: string | null;
}

interface DisputeRow {
  id: string;
  booking_id: string;
  opened_by: string;
  category: string;
  description: string;
  status: string;
  resolution: string | null;
  resolution_note: string | null;
  opened_at: string;
  resolved_at: string | null;
  sla_due_at: string;
}

const NO_ID = { _id: 0 } as const;

@Injectable()
export class DisputeService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  private disputes() {
    return this.db.collection('disputes');
  }

  private requireStaff(user: RequestUser): void {
    if (!['ADMIN', 'SUPPORT'].includes(user.role)) {
      throw forbidden('Only support staff can review disputes.');
    }
  }

  private async isParticipant(booking: BookingLite, user: RequestUser): Promise<boolean> {
    if (booking.rider_id === user.id) return true;
    if (user.role === 'DRIVER') {
      const driver = await this.db.collection('drivers').findOne<{ id: string }>(
        { user_id: user.id }, { projection: { _id: 0, id: 1 } },
      );
      return Boolean(driver && booking.driver_id === driver.id);
    }
    return false;
  }

  /** FR-20: open a dispute within 48 h from completed_at (server timestamp, not midnight). */
  async open(user: RequestUser, bookingId: string, category: string, description: string) {
    const booking = await this.db.collection('bookings').findOne<BookingLite>(
      { _id: bookingId as never },
      { projection: { _id: 0, id: 1, rider_id: 1, driver_id: 1, status: 1, completed_at: 1 } },
    );
    if (!booking) throw notFound('We could not find that booking.');
    if (!(await this.isParticipant(booking, user))) throw forbidden('You do not have access to this booking.');
    if (booking.status !== 'COMPLETED' || !booking.completed_at) {
      throw unprocessable('TRIP_NOT_COMPLETED', 'You can report an issue after the trip ends.');
    }
    const now = nowIso();
    const windowHours = await this.config.getNumber('dispute_window_hours');
    if (now > addHours(booking.completed_at, windowHours)) {
      throw unprocessable('DISPUTE_WINDOW_CLOSED', `The ${windowHours}-hour reporting window for this trip has closed.`);
    }
    const existing = await this.disputes().findOne<{ id: string }>(
      { booking_id: bookingId, status: { $in: ['OPEN', 'UNDER_REVIEW'] } },
      { projection: { _id: 0, id: 1 } },
    );
    if (existing) throw conflict('DISPUTE_ALREADY_OPEN', 'There is already an open report for this trip.');

    const id = newId('dsp');
    const slaHours = await this.config.getNumber('dispute_sla_hours');
    const row: DisputeRow = {
      id,
      booking_id: bookingId,
      opened_by: user.id,
      category,
      description,
      status: 'OPEN',
      resolution: null,
      resolution_note: null,
      opened_at: now,
      resolved_at: null,
      sla_due_at: addHours(now, slaHours),
    };
    await this.disputes().insertOne({ _id: id as never, ...row });
    return this.toResponse(row);
  }

  async listForUser(user: RequestUser) {
    const bookings = this.db.collection('bookings');
    let rows: DisputeRow[] = [];
    if (user.role === 'DRIVER') {
      const driver = await this.db.collection('drivers').findOne<{ id: string }>(
        { user_id: user.id }, { projection: { _id: 0, id: 1 } },
      );
      if (driver) {
        const bookingRows = await bookings.find<{ id: string }>(
          { driver_id: driver.id }, { projection: { _id: 0, id: 1 } },
        ).toArray();
        const bookingIds = bookingRows.map((b) => b.id);
        if (bookingIds.length > 0) {
          rows = await this.disputes().find<DisputeRow>(
            { booking_id: { $in: bookingIds } }, { projection: NO_ID },
          ).sort({ opened_at: -1 }).limit(100).toArray();
        }
      }
    } else {
      const bookingRows = await bookings.find<{ id: string }>(
        { rider_id: user.id }, { projection: { _id: 0, id: 1 } },
      ).toArray();
      const bookingIds = bookingRows.map((b) => b.id);
      if (bookingIds.length > 0) {
        rows = await this.disputes().find<DisputeRow>(
          { booking_id: { $in: bookingIds } }, { projection: NO_ID },
        ).sort({ opened_at: -1 }).limit(100).toArray();
      }
    }
    return { disputes: rows.map((r) => this.toResponse(r)) };
  }

  async get(id: string, user: RequestUser) {
    const row = await this.disputes().findOne<DisputeRow>({ _id: id as never }, { projection: NO_ID });
    if (!row) throw notFound('Dispute not found.');
    const booking = await this.db.collection('bookings').findOne<BookingLite>(
      { _id: row.booking_id as never },
      { projection: { _id: 0, id: 1, rider_id: 1, driver_id: 1, status: 1, completed_at: 1 } },
    );
    if (!booking || (!(await this.isParticipant(booking, user)) && !['ADMIN', 'SUPPORT'].includes(user.role))) {
      throw forbidden('You do not have access to this dispute.');
    }
    return this.toResponse(row);
  }

  async listAdmin(user: RequestUser, status?: string) {
    this.requireStaff(user);
    const rows = await this.disputes()
      .find<DisputeRow>(status ? { status } : {}, { projection: NO_ID })
      .sort({ sla_due_at: 1 })
      .toArray();
    return { disputes: rows.map((r) => this.toResponse(r)) };
  }

  async resolve(user: RequestUser, id: string, resolution: string, note: string, refundAmount?: string) {
    this.requireStaff(user);
    const row = await this.disputes().findOne<DisputeRow>({ _id: id as never }, { projection: NO_ID });
    if (!row) throw notFound('Dispute not found.');
    if (row.status === 'RESOLVED') throw conflict('INVALID_STATE_TRANSITION', 'This dispute is already resolved.');
    const now = nowIso();
    let refund: Record<string, unknown> | null = null;
    if (resolution === 'refund' && refundAmount) {
      const amountCents = moneyToCents(refundAmount);
      const refundId = newId('rfd');
      await this.db.collection('refunds').insertOne({
        _id: refundId as never,
        id: refundId,
        payment_id: null,
        booking_id: row.booking_id,
        amount_cents: amountCents,
        reason: 'dispute_refund',
        mode: 'MANUAL',
        status: 'PROCESSED',
        reviewed_by: user.id,
        sla_due_at: now,
        processed_at: now,
        created_at: now,
        updated_at: now,
      });
      refund = { id: refundId, amount: centsToMoney(amountCents), status: 'PROCESSED' };
    }
    await this.disputes().updateOne(
      { _id: id as never },
      { $set: { status: 'RESOLVED', resolution, resolution_note: note, resolved_at: now } },
    );
    await this.db.collection('admin_audit_logs').insertOne({
      actor_id: user.id,
      action: 'dispute_resolve',
      entity: 'dispute',
      entity_id: id,
      before_json: JSON.stringify({ status: row.status }),
      after_json: JSON.stringify({ resolution, note, refund }),
      created_at: now,
    });
    const updated = await this.disputes().findOne<DisputeRow>({ _id: id as never }, { projection: NO_ID });
    return { ...this.toResponse(updated ?? row), refund };
  }

  private toResponse(r: DisputeRow) {
    return {
      id: r.id,
      booking_id: r.booking_id,
      opened_by: r.opened_by,
      category: r.category,
      description: r.description,
      status: r.status,
      resolution: r.resolution,
      resolution_note: r.resolution_note,
      opened_at: r.opened_at,
      resolved_at: r.resolved_at,
      sla_due_at: r.sla_due_at,
    };
  }
}
