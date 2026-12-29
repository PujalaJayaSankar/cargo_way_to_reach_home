import { z } from 'zod';

/** Clean a phone number. A 10-digit Indian number gets the +91 country code. */
function cleanPhone(value: string): string {
  let v = value.trim().replace(/[\s\-().]/g, '');
  if (/^\d{10}$/.test(v)) v = '+91' + v;
  else if (/^91\d{10}$/.test(v)) v = '+' + v;
  else if (/^0\d{10}$/.test(v)) v = '+91' + v.slice(1);
  return v;
}

export const phoneSchema = z
  .string()
  .transform(cleanPhone)
  .pipe(z.string().regex(/^\+?[1-9]\d{7,14}$/, 'Enter a valid phone number with country code'));

export const latLngSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  address: z.string().min(1).max(300).optional(),
});

/** Why the user asks for a code. The server checks the account before it sends a code. */
export const authPurposeSchema = z.enum(['customer_signin', 'customer_signup', 'driver_signin', 'driver_signup']);

export const otpRequestSchema = z.object({
  phone: phoneSchema,
  purpose: authPurposeSchema.optional(),
});
export const otpVerifySchema = z.object({
  phone: phoneSchema,
  code: z.string().regex(/^\d{6}$/),
  purpose: authPurposeSchema.optional(),
});

/** New customer sign-up: verify the phone with an OTP and create a rider account. */
export const customerRegisterSchema = z.object({
  phone: phoneSchema,
  code: z.string().regex(/^\d{6}$/),
  full_name: z.string().trim().min(2, 'Enter your full name').max(120),
});

const driverProfileShape = {
  full_name: z.string().trim().min(2, 'Enter your full name').max(120),
  license_number: z.string().trim().min(3, 'Enter your licence number').max(40),
  vehicle_type: z.enum(['3w', '4w']),
  vehicle_number: z.string().trim().min(3, 'Enter your vehicle number').max(20),
  capacity_kg: z.number().int().min(50, 'Capacity must be at least 50 kg').max(5000, 'Capacity must be 5000 kg or less').optional(),
};

/** New driver request: verify the phone with an OTP and send the driver and vehicle details. */
export const driverRegisterSchema = z.object({
  phone: phoneSchema,
  code: z.string().regex(/^\d{6}$/),
  ...driverProfileShape,
});

/** A rejected driver sends the profile again for another review. */
export const driverReapplySchema = z.object(driverProfileShape);

export const estimateRequestSchema = z.object({
  pickup: latLngSchema,
  dropoff: latLngSchema,
  category_id: z.string().min(1),
  vehicle_type: z.enum(['3w', '4w']),
});

export const createBookingSchema = z.object({
  estimate_id: z.string().min(1),
  participants: z
    .array(z.object({ phone: phoneSchema, share_amount: z.string().optional() }))
    .max(4)
    .optional(),
});

export const cancelBookingSchema = z.object({
  reason: z.string().min(1).max(60).default('rider_cancelled'),
});

export const offerDecisionSchema = z.object({
  action: z.enum(['accept', 'reject']),
});

export const driverLocationSchema = z.object({
  points: z
    .array(
      z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        bearing: z.number().min(0).max(360).optional(),
        speed_kmh: z.number().min(0).optional(),
        accuracy_m: z.number().min(0).optional(),
        ts: z.string().datetime().optional(),
      }),
    )
    .min(1)
    .max(10),
});

export const ratingSchema = z.object({
  score: z.number().int().min(1).max(5),
  comment: z.string().max(500).optional(),
});

export const disputeCreateSchema = z.object({
  category: z.enum(['fare', 'quality', 'damage', 'other']),
  description: z.string().min(5).max(1000),
});

export const disputeResolveSchema = z.object({
  resolution: z.enum(['refund', 'no_action', 'warning']),
  note: z.string().min(1).max(1000),
  refund_amount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
});

export const savingsAddressSchema = z.object({
  label: z.enum(['home', 'store', 'landmark']),
  address_text: z.string().min(1).max(300),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const paySchema = z.object({
  method: z.enum(['upi', 'card', 'wallet', 'cash']).default('upi'),
});

export const payVerifySchema = z.object({
  razorpay_order_id: z.string().min(5).max(100),
  razorpay_payment_id: z.string().min(5).max(100),
  razorpay_signature: z.string().min(10).max(300),
  method: z.enum(['upi', 'card', 'wallet']).default('upi'),
});

export const rateCardCreateSchema = z.object({
  category_id: z.string().min(1),
  vehicle_type: z.enum(['3w', '4w']),
  base_fare: z.string().regex(/^\d+(\.\d{1,2})?$/),
  per_km_rate: z.string().regex(/^\d+(\.\d{1,2})?$/),
  effective_from: z.string().datetime().optional(),
});

export const configPatchSchema = z.record(z.unknown());

/** AI hybrid RAG chatbot (chatbot PRD/TRD v1.3). */
export const chatQuerySchema = z.object({
  sessionId: z.string().min(1).max(80).optional(),
  query: z.string().trim().min(2, 'Type a question').max(1000),
});

export const chatSessionCreateSchema = z.object({
  title: z.string().trim().max(120).optional(),
});

export const chatFeedbackSchema = z.object({
  messageId: z.string().min(1).max(80),
  rating: z.union([z.literal(1), z.literal(-1)]),
  comment: z.string().trim().max(500).optional(),
});

export const chatEscalateSchema = z.object({
  sessionId: z.string().min(1).max(80).optional(),
  query: z.string().trim().max(1000).optional(),
});
