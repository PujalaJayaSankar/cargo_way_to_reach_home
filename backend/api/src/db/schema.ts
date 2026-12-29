import type { Db } from 'mongodb';

const ACTIVE_BOOKING_STATUSES = ['ACCEPTED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT'];

/**
 * Collections and indexes for the MongoDB database. Replaces the old SQL schema.
 *
 * Rules that SQL enforced with unique indexes stay in the database:
 * - one phone per user, one driver per user, one licence per driver, one vehicle per driver/number
 * - one active booking per driver, one open request per rider, one pending offer per driver
 * - one rating per rater per booking, one payment per idempotency key
 *
 * Licence and vehicle numbers are unique without regard to upper/lower case
 * (collation strength 2), the same rule the old UPPER() checks had.
 */
export async function ensureIndexes(db: Db): Promise<void> {
  const nocase = { locale: 'en', strength: 2 };
  await Promise.all([
    db.collection('users').createIndexes([
      { key: { phone: 1 }, name: 'users_phone_uq', unique: true },
    ]),
    db.collection('refresh_tokens').createIndexes([
      { key: { token_hash: 1 }, name: 'refresh_tokens_hash_uq', unique: true },
      { key: { user_id: 1 }, name: 'refresh_tokens_user_ix' },
    ]),
    db.collection('drivers').createIndexes([
      { key: { user_id: 1 }, name: 'drivers_user_uq', unique: true },
      { key: { license_number: 1 }, name: 'drivers_license_uq', unique: true, collation: nocase },
      { key: { is_online: 1, verification_status: 1 }, name: 'drivers_dispatch_ix' },
    ]),
    db.collection('vehicles').createIndexes([
      { key: { driver_id: 1 }, name: 'vehicles_driver_uq', unique: true },
      { key: { vehicle_number: 1 }, name: 'vehicles_number_uq', unique: true, collation: nocase },
      { key: { status: 1, vehicle_type: 1 }, name: 'vehicles_dispatch_ix' },
    ]),
    db.collection('categories').createIndexes([
      { key: { name: 1 }, name: 'categories_name_uq', unique: true },
    ]),
    db.collection('rate_cards').createIndexes([
      { key: { category_id: 1, vehicle_type: 1, is_active: 1 }, name: 'rate_cards_lookup_ix' },
    ]),
    db.collection('bookings').createIndexes([
      {
        key: { driver_id: 1 },
        name: 'one_active_booking_per_driver',
        unique: true,
        partialFilterExpression: { driver_id: { $type: 'string' }, status: { $in: ACTIVE_BOOKING_STATUSES } },
      },
      {
        key: { rider_id: 1 },
        name: 'one_open_request_per_rider',
        unique: true,
        partialFilterExpression: { status: 'REQUESTED' },
      },
      { key: { rider_id: 1, created_at: -1 }, name: 'bookings_rider_ix' },
      { key: { driver_id: 1, created_at: -1 }, name: 'bookings_driver_ix' },
      { key: { status: 1, match_deadline_at: 1 }, name: 'bookings_sweep_ix' },
    ]),
    db.collection('offers').createIndexes([
      {
        key: { driver_id: 1 },
        name: 'one_pending_offer_per_driver',
        unique: true,
        partialFilterExpression: { status: 'PENDING' },
      },
      { key: { booking_id: 1 }, name: 'offers_booking_ix' },
      { key: { driver_id: 1, status: 1 }, name: 'offers_driver_ix' },
    ]),
    db.collection('booking_events').createIndexes([
      { key: { booking_id: 1, created_at: 1 }, name: 'booking_events_booking_ix' },
    ]),
    db.collection('trip_locations').createIndexes([
      { key: { booking_id: 1, recorded_at: 1 }, name: 'trip_locations_booking_ix' },
      { key: { driver_id: 1, recorded_at: -1 }, name: 'trip_locations_driver_ix' },
    ]),
    db.collection('payments').createIndexes([
      { key: { idempotency_key: 1 }, name: 'payments_idem_uq', unique: true },
      { key: { booking_id: 1, status: 1 }, name: 'payments_booking_ix' },
    ]),
    db.collection('refunds').createIndexes([
      { key: { booking_id: 1 }, name: 'refunds_booking_ix' },
      { key: { status: 1, mode: 1, sla_due_at: 1 }, name: 'refunds_sla_ix' },
    ]),
    db.collection('ratings').createIndexes([
      { key: { booking_id: 1, rater_user_id: 1 }, name: 'ratings_one_per_rater_uq', unique: true },
    ]),
    db.collection('disputes').createIndexes([
      { key: { booking_id: 1 }, name: 'disputes_booking_ix' },
      { key: { status: 1, sla_due_at: 1 }, name: 'disputes_sla_ix' },
    ]),
    db.collection('locations').createIndexes([
      { key: { user_id: 1, created_at: 1 }, name: 'locations_user_ix' },
    ]),
    db.collection('admin_audit_logs').createIndexes([
      { key: { created_at: 1 }, name: 'audit_created_ix' },
    ]),
    // AI hybrid RAG chatbot (TRD 4). Replaces the SQL tables of the same names.
    db.collection('chat_sessions').createIndexes([
      { key: { id: 1 }, name: 'chat_sessions_id_uq', unique: true },
      { key: { user_id: 1, updated_at: -1 }, name: 'chat_sessions_user_ix' },
    ]),
    db.collection('chat_messages').createIndexes([
      { key: { id: 1 }, name: 'chat_messages_id_uq', unique: true },
      { key: { session_id: 1, created_at: 1 }, name: 'chat_messages_session_ix' },
    ]),
    db.collection('ai_feedback').createIndexes([
      { key: { message_id: 1, user_id: 1 }, name: 'ai_feedback_one_per_user_uq', unique: true },
      { key: { rating: 1 }, name: 'ai_feedback_rating_ix' },
    ]),
    db.collection('rag_chunks').createIndexes([
      { key: { id: 1 }, name: 'rag_chunks_id_uq', unique: true },
      { key: { tenant_owner_id: 1, source_type: 1 }, name: 'rag_chunks_tenant_ix' },
    ]),
    db.collection('chat_support_tickets').createIndexes([
      { key: { status: 1, created_at: 1 }, name: 'chat_tickets_status_ix' },
      { key: { user_id: 1, created_at: -1 }, name: 'chat_tickets_user_ix' },
    ]),
  ]);
}
