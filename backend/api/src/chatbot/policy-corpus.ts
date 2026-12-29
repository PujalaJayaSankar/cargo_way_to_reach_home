import type { ChunkDraft } from './chatbot.types';

/**
 * Grounded policy corpus (PRD 3.1).
 *
 * Every chunk states a rule that the API really applies. Reference ids are the
 * functional requirement ids used by the platform PRD/TRD, so an answer can cite
 * them. Keep the wording short and factual: the LLM must not add rules.
 */

function policy(referenceId: string, title: string, content: string): ChunkDraft {
  return {
    id: `policy_${referenceId.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    tenant_owner_id: null,
    source_type: 'policy',
    content: `${referenceId} ${title}. ${content}`,
    metadata_json: { reference_id: referenceId, title, source: 'policy_corpus' },
  };
}

export const POLICY_CHUNKS: ChunkDraft[] = [
  policy(
    'FR-02',
    'Fare estimate validity and re-estimation',
    'A fare estimate is valid for 300 seconds (5 minutes) and is signed, so it cannot be edited by the client. ' +
      'If the estimate expires, the booking call returns error code ESTIMATE_EXPIRED together with a fresh estimate that the app shows. ' +
      'The fare is recalculated when the route changes by 2 km or more, when the ETA changes by 3 minutes or more, or when a new rate card takes effect. ' +
      'Fare = base fare + per-kilometre rate x road distance. Road distance is the straight-line distance x 1.35 until a routing provider is connected. ' +
      'Prices are held for the customer and shown before the booking is confirmed.',
  ),
  policy(
    'FR-04',
    'Cancellation and refund rules',
    'A rider cancels free of charge within 300 seconds of booking, or any time before a driver accepts. ' +
      'After a driver accepts but before the trip starts, a rider cancellation still gets a full automatic refund. ' +
      'After the driver is on the way, the cancellation goes to the manual review queue, which has a 48-hour service level. ' +
      'When the review passes the 48-hour service level, the system applies an automatic partial refund of 50% of the base fare. ' +
      'If the driver cancels before the trip starts, the rider gets a full refund. Refund modes are AUTO, MANUAL and AUTO_SLA_PARTIAL.',
  ),
  policy(
    'FR-05',
    'Item category, vehicle type and capacity rules',
    'Each item category allows certain vehicle types and has a minimum capacity. ' +
      'A 3-wheeler tempo carries up to 500 kg and a 4-wheeler pickup carries up to 1200 kg. ' +
      'The API rejects a booking with VEHICLE_TYPE_NOT_ALLOWED when the category does not allow that vehicle type, ' +
      'VEHICLE_CAPACITY_TOO_LOW when the load is above the vehicle capacity, and CATEGORY_INACTIVE when the category is switched off. ' +
      'Seed categories are Furniture, Appliance, Bulk and General.',
  ),
  policy(
    'FR-08',
    'Waiting charge at pickup',
    'The driver wait time is free for the first 5 minutes after arrival at the pickup point. ' +
      'After that grace period the waiting charge is $0.50 per minute, counted from the 6th minute. ' +
      'The charge appears as a separate fare line "Waiting charge" on the trip fare sheet and is added to the final fare. ' +
      'A wait of 10 minutes therefore costs $2.50.',
  ),
  policy(
    'FR-16',
    'Refund service level',
    'Refunds are settled within 48 hours. Automatic refunds are processed at once; manual refunds are reviewed by staff and have a 48-hour service level. ' +
      'When a manual review passes its due time, the system converts it to an automatic partial refund of 50% of the base fare and marks it AUTO_SLA_PARTIAL. ' +
      'Bank settlement time after the platform processes the refund depends on the bank.',
  ),
  policy(
    'FR-20',
    'Dispute window and resolution',
    'A dispute can be filed within 48 hours after the trip is completed. ' +
      'A trip accepts one open dispute at a time. Categories are fare, quality, damage and other. ' +
      'Staff resolve a dispute with a refund, a warning or no action, and the resolution note is visible on the dispute. ' +
      'After 48 hours the trip no longer accepts a new dispute.',
  ),
  policy(
    'FR-01',
    'Booking status and live trip steps',
    'Booking states are REQUESTED, ACCEPTED, EN_ROUTE_TO_PICKUP, ARRIVED_PICKUP, IN_TRANSIT, COMPLETED, CANCELLED and EXPIRED. ' +
      'The app moves the trip by itself from the driver phone location: the driver is marked at the pickup when within 150 meters, and the trip completes when the driver is within 150 meters of the drop-off. ' +
      'The rider sees the assigned driver name, vehicle, plate and live map while the trip is active.',
  ),
  policy(
    'FR-03',
    'Driver matching and trip offers',
    'The platform offers a trip to the nearest approved, online driver whose vehicle type matches and whose capacity is enough. ' +
      'A driver needs a rating of at least 4.0 after 10 ratings, one active trip at a time, and no other pending offer. ' +
      'The offer expires after 20 seconds. A trip request expires when no driver accepts in time.',
  ),
  policy(
    'FR-06',
    'Payments and invoices',
    'The rider pays after the trip is completed. Methods are UPI, card, wallet and cash. ' +
      'Online payments are checked on the server with the payment signature and the expected amount. ' +
      'Every captured payment gets an invoice number. A repeated payment with the same idempotency key returns the first payment and does not charge again.',
  ),
  policy(
    'FR-07',
    'Ratings',
    'The rider rates the driver once per completed trip with 1 to 5 stars and an optional comment. ' +
      'The driver average rating and rating count update after each rating. Ratings at or below the driver gate affect new trip offers.',
  ),
  policy(
    'FR-10',
    'Driver sign-up and approval',
    'A new driver sends name, phone, vehicle type, vehicle number, licence number and capacity. The request starts as SUBMITTED. ' +
      'A driver cannot go online or receive offers until an admin approves the request. A rejected driver sees the admin reason and can send the details again. ' +
      'Only APPROVED drivers receive trip offers.',
  ),
  policy(
    'PAYOUT',
    'Driver earnings and waiting share',
    'The driver earnings page shows today, this week and all-time totals for completed trips. ' +
      'The waiting charge is part of the trip fare, so it is included in the driver earnings for that trip. ' +
      'A driver cancellation before the trip starts gives the rider a full refund and is recorded on the booking event log.',
  ),
  policy(
    'SUPPORT',
    'Human support and escalation',
    'The assistant answers from platform policies and from the signed-in user booking data only. It cannot cancel a trip, change a fare, issue a refund or waive a fee by itself. ' +
      'If an answer needs an action or the assistant is unavailable, the request goes to the human support queue as a ticket. ' +
      'A rider can also report a problem from the completed trip screen, which opens a dispute for staff review.',
  ),
];

/** Error codes returned by the API. The sparse index finds these exactly (PRD 3.3). */
export const ERROR_CODE_CHUNKS: ChunkDraft[] = [
  ['VEHICLE_TYPE_NOT_ALLOWED', 'The item category does not allow this vehicle type. Pick a vehicle type that the category allows.'],
  ['VEHICLE_CAPACITY_TOO_LOW', 'The load is heavier than the vehicle capacity. Pick a bigger vehicle or split the load.'],
  ['CATEGORY_INACTIVE', 'This item category is switched off. Pick another category.'],
  ['ESTIMATE_EXPIRED', 'The fare estimate expired after 300 seconds. The app shows a fresh price; confirm it again.'],
  ['BOOKING_ALREADY_OPEN', 'The rider already has an open booking request. Finish or cancel it before booking again.'],
  ['DRIVER_ALREADY_REGISTERED', 'This phone number already has a driver account. Sign in instead of signing up.'],
  ['ACCOUNT_EXISTS', 'This phone number already has a customer account. Use the sign in tab.'],
  ['ACCOUNT_NOT_FOUND', 'No customer account uses this phone number. Create a new account first.'],
  ['DRIVER_NOT_FOUND', 'No driver account uses this phone number. Send a new driver request first.'],
  ['RATE_LIMITED', 'Too many assistant questions in a short time. Wait a minute and try again.'],
].map(([code, meaning]) => ({
  id: `error_${code.toLowerCase()}`,
  tenant_owner_id: null,
  source_type: 'error_code' as const,
  content: `Error code ${code}: ${meaning}`,
  metadata_json: { reference_id: code, title: code, source: 'error_code_glossary' },
}));

/** Indexed once at start. */
export const GLOBAL_CHUNKS: ChunkDraft[] = [...POLICY_CHUNKS, ...ERROR_CODE_CHUNKS];

/** Quick replies shown when the assistant is not sure what the user wants (PRD 3.4). */
export const CLARIFY_REPLIES = [
  'Why was my fare different from the estimate?',
  'Can I cancel and get a refund?',
  'How is the waiting charge calculated?',
  'Where is my booking now?',
];
