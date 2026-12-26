import { describe, expect, it } from 'vitest';
import { AuthService } from '../src/auth/auth.service';
import { JwtService } from '../src/auth/jwt.service';
import { makeEnv, createBookingFor, rider1, PICKUP, DROPOFF } from './helpers';
import { ApiError } from '../src/common/errors';

async function expectApiError(fn: () => Promise<unknown>, code: string): Promise<ApiError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe(code);
    return err as ApiError;
  }
  throw new Error(`Expected ApiError ${code}, but no error was thrown`);
}

async function authEnv() {
  const env = await makeEnv('authtracking');
  const auth = new AuthService(env.db, env.config, new JwtService());
  return { ...env, auth };
}

describe('customer and driver sign-up and sign-in', () => {
  it('a new customer signs up, then signs in with the same number', async () => {
    const { auth } = await authEnv();
    const phone = '+919811100111';
    const otp = await auth.requestOtp(phone, 'customer_signup');
    await expectApiError(() => auth.requestOtp(phone, 'customer_signin'), 'ACCOUNT_NOT_FOUND');

    const created = await auth.registerCustomer(phone, otp.dev_code!, 'New Customer');
    expect(created.user.role).toBe('RIDER');
    expect(created.user.full_name).toBe('New Customer');

    // The same number can sign in again later.
    await expectApiError(() => auth.requestOtp(phone, 'customer_signup'), 'ACCOUNT_EXISTS');
    const loginOtp = await auth.requestOtp(phone, 'customer_signin');
    const login = await auth.verifyOtp(phone, loginOtp.dev_code!, 'customer_signin');
    expect(login.user.id).toBe(created.user.id);
  });

  it('a new driver signs up, then signs in with the same number', async () => {
    const { auth } = await authEnv();
    const phone = '+919811100222';
    await expectApiError(() => auth.requestOtp(phone, 'driver_signin'), 'DRIVER_NOT_FOUND');
    const otp = await auth.requestOtp(phone, 'driver_signup');
    const created = await auth.verifyOtpForDriver(phone, otp.dev_code!, {
      full_name: 'New Driver',
      license_number: 'LIC-NEW-222',
      vehicle_type: '3w',
      vehicle_number: 'DL-NEW-222',
    });
    expect(created.user.role).toBe('DRIVER');
    expect(created.driver.verification_status).toBe('SUBMITTED');

    await expectApiError(() => auth.requestOtp(phone, 'driver_signup'), 'DRIVER_ALREADY_REGISTERED');
    const loginOtp = await auth.requestOtp(phone, 'driver_signin');
    const login = await auth.verifyOtp(phone, loginOtp.dev_code!, 'driver_signin');
    expect(login.user.id).toBe(created.user.id);
  });
});

describe('automatic trip steps from the driver location', () => {
  it('moves accepted -> on the way -> at pickup -> moving -> done from location pings', async () => {
    const env = await makeEnv('authtracking');
    const { booking, offer, driverUser } = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    const d = driverUser!;
    await env.bookings.acceptOffer(d, offer!.id);

    // Far from the pickup: accepted becomes on the way.
    const far = await env.bookings.updateDriverLocation(d, [{ lat: 28.62, lng: 77.21 }]);
    expect(far.booking_status).toBe('EN_ROUTE_TO_PICKUP');

    // The rider sees the driver location while the trip is active.
    const riderView = await env.bookings.getBooking(booking.id, rider1);
    expect(riderView.driver!.location).toMatchObject({ lat: 28.62, lng: 77.21 });

    // At the pickup point: the trip marks arrival by itself.
    const atPickup = await env.bookings.updateDriverLocation(d, [{ lat: PICKUP.lat, lng: PICKUP.lng }]);
    expect(atPickup.booking_status).toBe('ARRIVED_PICKUP');

    // Leaving the pickup point: the trip starts by itself.
    const leaving = await env.bookings.updateDriverLocation(d, [{ lat: 28.62, lng: 77.21 }]);
    expect(leaving.booking_status).toBe('IN_TRANSIT');

    // At the drop-off point: the trip completes by itself.
    const atDrop = await env.bookings.updateDriverLocation(d, [{ lat: DROPOFF.lat, lng: DROPOFF.lng }]);
    expect(atDrop.booking_status).toBe('COMPLETED');
    const done = await env.bookings.getBooking(booking.id, rider1);
    expect(done.status).toBe('COMPLETED');
    expect(done.final_fare).toBe(booking.estimate.amount);
  });
});
