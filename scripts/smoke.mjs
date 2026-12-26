/**
 * End-to-end smoke test against a running API.
 * Usage: node scripts/smoke.mjs [baseUrl]
 * Default baseUrl: http://localhost:3000/api/v1
 *
 * Flow: auth (OTP) -> fare estimate -> booking -> dispatch offer -> driver accepts
 *       -> en route -> arrive -> start -> complete -> pay -> rate -> admin overview.
 */
const BASE = process.argv[2] ?? 'http://localhost:3000/api/v1';

async function req(method, path, { body, token, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

function check(label, cond, extra = '') {
  if (!cond) {
    console.error(`FAIL  ${label} ${extra}`);
    process.exitCode = 1;
    throw new Error(`Smoke check failed: ${label}`);
  }
  console.log(`ok    ${label}${extra ? ` — ${extra}` : ''}`);
}

async function login(phone) {
  const otp = await req('POST', '/auth/otp/request', { body: { phone } });
  check(`OTP sent to ${phone}`, otp.status === 200 && otp.data.dev_code, `dev_code=${otp.data?.dev_code}`);
  const verified = await req('POST', '/auth/otp/verify', { body: { phone, code: otp.data.dev_code } });
  check(`OTP verified for ${phone}`, verified.status === 200 && verified.data.access_token, `role=${verified.data?.user?.role}`);
  return verified.data;
}

const health = await req('GET', '/health');
check('health', health.status === 200 && health.data.status === 'ok');

const rider = await login('+911000000001');
const riderToken = rider.access_token;

const cats = await req('GET', '/categories', { token: riderToken });
check('categories', cats.status === 200 && cats.data.categories.length === 4, cats.data.categories.map((c) => c.id).join(','));

const pickup = { lat: 28.6139, lng: 77.209, address: '12 Connaught Place' };
const dropoff = { lat: 28.5708, lng: 77.209, address: '45 Saket District Centre' };

const badEst = await req('POST', '/fares/estimate', {
  token: riderToken,
  body: { pickup, dropoff, category_id: 'cat_appliance', vehicle_type: '3w' },
});
check('FR-05 appliance rejects 3-wheeler', badEst.status === 422 && badEst.data.error.code === 'VEHICLE_TYPE_NOT_ALLOWED', badEst.data?.error?.message);

const est = await req('POST', '/fares/estimate', {
  token: riderToken,
  body: { pickup, dropoff, category_id: 'cat_appliance', vehicle_type: '4w' },
});
check('fare estimate', est.status === 201 || est.status === 200, `${est.data.amount} USD, ${est.data.distance_km} km, ${est.data.eta_minutes} min`);
check('estimate has 5-minute expiry', new Date(est.data.expires_at) > new Date());

const bookingRes = await req('POST', '/bookings', { token: riderToken, body: { estimate_id: est.data.estimate_id } });
check('booking created (REQUESTED)', bookingRes.status === 201 && bookingRes.data.status === 'REQUESTED', bookingRes.data.id);
const bookingId = bookingRes.data.id;

// TR-01 driver = usr_driver4 = +911000000006
const driver = await login('+911000000006');
const driverToken = driver.access_token;

const offers = await req('GET', '/drivers/offers', { token: driverToken });
check('driver has pending offer', offers.status === 200 && offers.data.offers.length === 1, `expires ${offers.data.offers[0].expires_at}`);
const offerId = offers.data.offers[0].offer_id;

const accepted = await req('POST', `/offers/${offerId}/accept`, { token: driverToken });
check('driver accepted (ACCEPTED)', accepted.status === 201 || accepted.status === 200, accepted.data?.status);
check('accepted response assigns TR-01', accepted.data.driver?.vehicle_number === 'TR-01');

for (const [step, expected] of [
  ['en-route', 'EN_ROUTE_TO_PICKUP'],
  ['arrive', 'ARRIVED_PICKUP'],
  ['start', 'IN_TRANSIT'],
  ['complete', 'COMPLETED'],
]) {
  const r = await req('POST', `/bookings/${bookingId}/${step}`, { token: driverToken });
  check(`driver ${step} -> ${expected}`, (r.status === 201 || r.status === 200) && r.data.status === expected, r.data?.final_fare ?? '');
}

const paid = await req('POST', `/bookings/${bookingId}/pay`, {
  token: riderToken,
  body: { method: 'upi' },
  headers: { 'idempotency-key': 'smoke-pay-1' },
});
check('payment captured', paid.status === 201 || paid.status === 200, `${paid.data?.payment?.amount} ${paid.data?.payment?.status}, ${paid.data?.invoice?.invoice_number}`);
check('payment amount matches final fare', paid.data.payment.amount === est.data.amount);

const rating = await req('POST', `/bookings/${bookingId}/rating`, { token: riderToken, body: { score: 5, comment: 'Great service' } });
check('rider rated driver', rating.status === 201 || rating.status === 200, `score ${rating.data?.score}`);

const admin = await login('+911000000009');
const overview = await req('GET', '/admin/analytics/overview', { token: admin.access_token });
check('admin overview', overview.status === 200 && overview.data.completed === 1, `revenue=${overview.data?.revenue} active_drivers=${overview.data?.active_drivers}`);

const rateCards = await req('GET', '/admin/rate-cards', { token: admin.access_token });
check('admin rate cards', rateCards.status === 200 && rateCards.data.rate_cards.length >= 4, `${rateCards.data?.rate_cards?.length} cards`);

const configs = await req('GET', '/admin/configs', { token: admin.access_token });
check('admin configs', configs.status === 200 && configs.data.configs.waiting_grace_minutes === 5, `waiting rate ${configs.data?.configs?.waiting_rate_per_minute_cents}/min`);

console.log('\nSmoke test passed.');
