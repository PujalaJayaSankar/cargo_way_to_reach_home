import { Injectable } from '@nestjs/common';
import { DatabaseService, isDuplicateKeyError } from '../db/database.service';
import { JwtService } from './jwt.service';
import { ConfigService } from '../config/config.service';
import { ApiError, badRequest, conflict, forbidden, notFound, unauthorized } from '../common/errors';
import { adminName, adminPhone } from '../common/admin';
import {
  addSeconds, newId, nowIso, randomToken, secondsBetween, sha256Hex, sixDigitCode,
} from '../common/util';

interface UserRow {
  id: string;
  phone: string;
  email: string | null;
  full_name: string | null;
  role: string;
  is_active: number;
  phone_verified_at: string | null;
  created_at: string;
}

interface OtpRow {
  _id: string;
  phone: string;
  code: string;
  attempts: number;
  expires_at: string;
  last_sent_at: string;
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: { id: string; phone: string; role: string; full_name: string | null };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
  ) {}

  private users() {
    return this.db.collection('users');
  }

  private findUserByPhone(phone: string): Promise<UserRow | null> {
    return this.users().findOne<UserRow>({ phone }, { projection: { _id: 0 } });
  }

  private findUserById(id: string): Promise<UserRow | null> {
    return this.users().findOne<UserRow>({ _id: id as never }, { projection: { _id: 0 } });
  }

  private findDriverByUser(userId: string): Promise<{ id: string } | null> {
    return this.db.collection('drivers').findOne<{ id: string }>({ user_id: userId }, { projection: { _id: 0, id: 1 } });
  }

  /**
   * Check the account before a code is sent. This lets the app tell a new
   * customer to create an account and tell an existing customer to sign in.
   */
  private async assertPurpose(phone: string, purpose?: string): Promise<void> {
    if (!purpose) return;
    const user = await this.findUserByPhone(phone);
    const driver = user ? await this.findDriverByUser(user.id) : undefined;
    const staff = user ? ['ADMIN', 'SUPPORT', 'OPS'].includes(user.role) : false;

    if (purpose === 'customer_signin') {
      if (!user) {
        throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'No customer account uses this number. Create a new account first.', { purpose });
      }
      if (user.role === 'DRIVER') throw conflict('DRIVER_ACCOUNT', 'This number is a driver account. Sign in on the driver app.', { purpose });
      if (staff) throw conflict('STAFF_ACCOUNT', 'This number is a staff account. Use the admin console instead.', { purpose });
      if (!user.is_active) throw forbidden('This account is suspended.');
      return;
    }
    if (purpose === 'customer_signup') {
      if (user) {
        if (user.role === 'DRIVER') throw conflict('DRIVER_ACCOUNT', 'This number is a driver account. Sign in on the driver app.', { purpose });
        if (staff) throw conflict('STAFF_ACCOUNT', 'This number is a staff account. Use the admin console instead.', { purpose });
        throw conflict('ACCOUNT_EXISTS', 'This number already has an account. Sign in instead.', { purpose });
      }
      return;
    }
    if (purpose === 'driver_signin') {
      if (!user || !driver) {
        if (staff) throw conflict('STAFF_ACCOUNT', 'This number is a staff account. Use the admin console instead.', { purpose });
        throw new ApiError(404, 'DRIVER_NOT_FOUND', 'No driver account uses this number. Tap "New driver" to send a request to the admin.', { purpose });
      }
      if (!user.is_active) throw forbidden('This account is suspended.');
      return;
    }
    if (purpose === 'driver_signup') {
      if (staff) throw forbidden('Staff accounts cannot register as drivers.');
      if (driver) throw conflict('DRIVER_ALREADY_REGISTERED', 'This phone is already registered as a driver. Sign in instead.', { purpose });
      return;
    }
  }

  async requestOtp(phone: string, purpose?: string): Promise<{ message: string; expires_in_seconds: number; dev_code?: string }> {
    await this.ensureAdminAccount(phone);
    await this.assertPurpose(phone, purpose);
    const now = nowIso();
    const existing = await this.db.collection('otps').findOne<OtpRow>({ _id: phone as never }, { projection: { last_sent_at: 1 } });
    if (existing) {
      const elapsed = secondsBetween(existing.last_sent_at, now);
      const cooldown = process.env.NODE_ENV === 'production' ? 30 : 5;
      if (elapsed < cooldown) {
        throw new ApiError(429, 'OTP_RATE_LIMITED', `Please wait ${cooldown - elapsed} s before asking for a new code.`, {
          retry_after_seconds: cooldown - elapsed,
        });
      }
    }
    const code = sixDigitCode();
    const expiresAt = addSeconds(now, 300);
    const isProduction = process.env.NODE_ENV === 'production';
    const useSms = isProduction && this.twilioConfigured();
    if (useSms) {
      await this.sendSms(phone, `Your Cargo_Way_To_Home code is ${code}. It is valid for 5 minutes. Do not share it with anyone.`);
    }
    await this.db.collection('otps').updateOne(
      { _id: phone as never },
      { $set: { phone, code, attempts: 0, expires_at: expiresAt, last_sent_at: now } },
      { upsert: true },
    );
    if (!useSms) {
      // Twilio is not set or this is local dev: show the code in the server log and API response.
      // The login screens show the code on screen so users can sign in without SMS.
      // eslint-disable-next-line no-console
      console.log(`[otp] ${phone} -> ${code} (on-screen code)`);
      return { message: 'Use the 6-digit code shown on screen.', expires_in_seconds: 300, dev_code: code };
    }
    return { message: 'We sent a 6-digit code to your phone.', expires_in_seconds: 300 };
  }

  /**
   * Keep the configured admin phone as the single ADMIN account.
   * If a rider or driver account already uses this number, promote it.
   */
  private async ensureAdminAccount(phone: string): Promise<void> {
    if (phone !== adminPhone()) return;
    const now = nowIso();
    const name = adminName();
    const existing = await this.findUserByPhone(phone);
    if (existing) {
      if (existing.role !== 'ADMIN' || existing.full_name !== name || !existing.is_active || !existing.phone_verified_at) {
        await this.users().updateOne(
          { _id: existing.id as never },
          { $set: { role: 'ADMIN', full_name: name, is_active: 1, phone_verified_at: existing.phone_verified_at || now } },
        );
      }
      return;
    }
    const id = newId('usr');
    try {
      await this.users().insertOne({
        _id: id as never, id, phone, email: null, full_name: name, role: 'ADMIN', is_active: 1, phone_verified_at: now, created_at: now,
      });
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
    }
  }

  /** True when all Twilio SMS settings are present. */
  private twilioConfigured(): boolean {
    return Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER);
  }

  /** Send a real SMS with Twilio. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER. */
  private async sendSms(to: string, body: string): Promise<void> {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM_NUMBER;
    if (!sid || !token || !from) {
      // eslint-disable-next-line no-console
      console.error('[sms] Twilio is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER.');
      throw new ApiError(503, 'SMS_NOT_CONFIGURED', 'Phone code service is not ready. Please try again later.');
    }
    let res: Response;
    try {
      const form = new URLSearchParams({ To: to, From: from, Body: body });
      res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
    } catch {
      throw new ApiError(502, 'SMS_FAILED', 'We could not send the code. Check your network and try again.');
    }
    if (!res.ok) {
      // eslint-disable-next-line no-console
      console.error('[sms] Twilio send failed', res.status, await res.text().catch(() => ''));
      throw new ApiError(502, 'SMS_FAILED', 'We could not send the code. Check your number and try again.');
    }
  }

  async verifyOtp(phone: string, code: string, purpose?: string): Promise<TokenResponse> {
    const now = nowIso();
    await this.ensureAdminAccount(phone);
    await this.consumeOtp(phone, code, now);

    let user = await this.findUserByPhone(phone);

    if (purpose === 'customer_signin') {
      if (!user) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'No customer account uses this number. Create a new account first.');
      if (user.role !== 'RIDER') throw forbidden('This app is for customer accounts. Drivers use the driver app, and staff use the admin console.');
      if (!user.is_active) throw forbidden('This account is suspended.');
      if (!user.phone_verified_at) {
        await this.users().updateOne({ _id: user.id as never }, { $set: { phone_verified_at: now } });
      }
      return this.issueTokens(user);
    }
    if (purpose === 'customer_signup') {
      if (user) throw conflict('ACCOUNT_EXISTS', 'This number already has an account. Sign in instead.');
      const id = newId('usr');
      const doc: UserRow & { _id: string } = {
        _id: id, id, phone, email: null, full_name: null, role: 'RIDER', is_active: 1, phone_verified_at: now, created_at: now,
      };
      await this.users().insertOne({ ...doc, _id: id as never });
      user = doc;
      return this.issueTokens(user);
    }
    if (purpose === 'driver_signin') {
      if (!user) throw new ApiError(404, 'DRIVER_NOT_FOUND', 'No driver account uses this number. Tap "New driver" to send a request to the admin.');
      const driver = await this.findDriverByUser(user.id);
      if (!driver || user.role !== 'DRIVER') {
        throw new ApiError(404, 'DRIVER_NOT_FOUND', 'No driver account uses this number. Tap "New driver" to send a request to the admin.');
      }
      if (!user.is_active) throw forbidden('This account is suspended.');
      if (!user.phone_verified_at) {
        await this.users().updateOne({ _id: user.id as never }, { $set: { phone_verified_at: now } });
      }
      return this.issueTokens(user);
    }

    // No purpose: keep the old behaviour (create a rider on first sign-in).
    if (!user) {
      const id = newId('usr');
      const doc: UserRow & { _id: string } = {
        _id: id, id, phone, email: null, full_name: null, role: 'RIDER', is_active: 1, phone_verified_at: now, created_at: now,
      };
      await this.users().insertOne({ ...doc, _id: id as never });
      user = doc;
    } else if (!user.phone_verified_at) {
      await this.users().updateOne({ _id: user.id as never }, { $set: { phone_verified_at: now } });
    }
    if (!user.is_active) throw forbidden('This account is suspended.');
    return this.issueTokens(user);
  }

  /** New customer sign-up. The OTP is checked, then a rider account is saved. */
  async registerCustomer(phone: string, code: string, fullName: string): Promise<TokenResponse> {
    const now = nowIso();
    await this.consumeOtp(phone, code, now);
    const existing = await this.findUserByPhone(phone);
    if (existing) {
      if (existing.role === 'DRIVER') throw conflict('DRIVER_ACCOUNT', 'This number is a driver account. Sign in on the driver app.');
      if (['ADMIN', 'SUPPORT', 'OPS'].includes(existing.role)) {
        throw conflict('STAFF_ACCOUNT', 'This number is a staff account. Use the admin console instead.');
      }
      throw conflict('ACCOUNT_EXISTS', 'This number already has an account. Sign in instead.');
    }
    const id = newId('usr');
    const doc: UserRow & { _id: string } = {
      _id: id, id, phone, email: null, full_name: fullName.trim(), role: 'RIDER', is_active: 1, phone_verified_at: now, created_at: now,
    };
    try {
      await this.users().insertOne({ ...doc, _id: id as never });
    } catch (err) {
      if (isDuplicateKeyError(err)) throw conflict('ACCOUNT_EXISTS', 'This number already has an account. Sign in instead.');
      throw err;
    }
    return this.issueTokens(doc);
  }

  /** Check the OTP and delete it so it cannot be used twice. */
  private async consumeOtp(phone: string, code: string, now: string): Promise<void> {
    const otps = this.db.collection('otps');
    const otp = await otps.findOne<OtpRow>({ _id: phone as never }, { projection: { _id: 0, phone: 1, code: 1, attempts: 1, expires_at: 1 } });
    if (!otp) throw badRequest('Request a code first.');
    if (otp.expires_at < now) {
      await otps.deleteOne({ _id: phone as never });
      throw badRequest('The code has expired. Request a new one.');
    }
    if (otp.attempts >= 5) {
      throw new ApiError(429, 'OTP_RATE_LIMITED', 'Too many wrong tries. Request a new code.');
    }
    if (otp.code !== code) {
      await otps.updateOne({ _id: phone as never }, { $inc: { attempts: 1 } });
      throw badRequest('That code is not right. Check the code and try again.');
    }
    await otps.deleteOne({ _id: phone as never });
  }

  /**
   * New driver request. The phone is verified with the OTP, then the user and a
   * driver row with status SUBMITTED are created. The driver stays out of
   * dispatch until an admin approves the request.
   */
  async verifyOtpForDriver(phone: string, code: string, profile: {
    full_name: string; license_number: string; vehicle_type: '3w' | '4w'; vehicle_number: string; capacity_kg?: number;
  }): Promise<TokenResponse & { driver: { verification_status: string; verification_reason: string | null } }> {
    const now = nowIso();
    await this.consumeOtp(phone, code, now);

    const existing = await this.findUserByPhone(phone);
    if (existing && ['ADMIN', 'SUPPORT', 'OPS'].includes(existing.role)) {
      throw forbidden('Staff accounts cannot register as drivers.');
    }
    if (existing) {
      const driver = await this.findDriverByUser(existing.id);
      if (driver) {
        throw conflict('DRIVER_ALREADY_REGISTERED', 'This phone is already registered as a driver. Sign in instead.', { driver_id: driver.id });
      }
    }
    const license = profile.license_number.trim();
    const vehicleNumber = profile.vehicle_number.trim().toUpperCase();
    const nocase = { locale: 'en', strength: 2 };
    const licenseTaken = await this.db.collection('drivers').findOne<{ id: string }>(
      { license_number: license }, { projection: { _id: 0, id: 1 }, collation: nocase },
    );
    if (licenseTaken) throw conflict('LICENSE_IN_USE', 'This licence number is already registered. Check the number and try again.');
    const vehicleTaken = await this.db.collection('vehicles').findOne<{ id: string }>(
      { vehicle_number: vehicleNumber }, { projection: { _id: 0, id: 1 }, collation: nocase },
    );
    if (vehicleTaken) throw conflict('VEHICLE_IN_USE', 'This vehicle number is already registered. Check the number and try again.');

    const capacity = profile.capacity_kg ?? (profile.vehicle_type === '3w' ? 500 : 1200);
    const userId = existing ? existing.id : newId('usr');
    const driverId = newId('drv');

    if (existing) {
      await this.users().updateOne(
        { _id: userId as never },
        { $set: { role: 'DRIVER', full_name: profile.full_name.trim() } },
      );
      if (!existing.phone_verified_at) {
        await this.users().updateOne({ _id: userId as never }, { $set: { phone_verified_at: now } });
      }
    } else {
      try {
        await this.users().insertOne({
          _id: userId as never,
          id: userId,
          phone,
          email: null,
          full_name: profile.full_name.trim(),
          role: 'DRIVER',
          is_active: 1,
          phone_verified_at: now,
          created_at: now,
        });
      } catch (err) {
        if (isDuplicateKeyError(err)) throw conflict('DRIVER_ALREADY_REGISTERED', 'This phone is already registered as a driver. Sign in instead.');
        throw err;
      }
    }
    try {
      await this.db.collection('drivers').insertOne({
        _id: driverId as never,
        id: driverId,
        user_id: userId,
        license_number: license,
        verification_status: 'SUBMITTED',
        verification_reason: null,
        rating: 5.0,
        rating_count: 0,
        is_online: 0,
        last_seen: null,
        last_lat: null,
        last_lng: null,
        created_at: now,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) throw conflict('LICENSE_IN_USE', 'This licence number is already registered. Check the number and try again.');
      throw err;
    }
    const vehicleId = newId('veh');
    try {
      await this.db.collection('vehicles').insertOne({
        _id: vehicleId as never,
        id: vehicleId,
        driver_id: driverId,
        vehicle_number: vehicleNumber,
        vehicle_type: profile.vehicle_type,
        capacity_kg: capacity,
        fuel_type: null,
        status: 'AVAILABLE',
        inspection_expires_at: null,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) throw conflict('VEHICLE_IN_USE', 'This vehicle number is already registered. Check the number and try again.');
      throw err;
    }

    const user = (await this.findUserById(userId))!;
    const tokens = await this.issueTokens(user);
    return {
      ...tokens,
      driver: { verification_status: 'SUBMITTED', verification_reason: null },
    };
  }

  async refresh(refreshToken: string): Promise<{ access_token: string; refresh_token: string; expires_in: number }> {
    const now = nowIso();
    const hash = sha256Hex(refreshToken);
    const row = await this.db.collection('refresh_tokens').findOne<{ id: string; user_id: string; expires_at: string; revoked_at: string | null }>(
      { token_hash: hash },
      { projection: { _id: 0, id: 1, user_id: 1, expires_at: 1, revoked_at: 1 } },
    );
    if (!row || row.revoked_at || row.expires_at <= now) {
      throw unauthorized('Your session has ended. Sign in again.');
    }
    const user = await this.findUserById(row.user_id);
    if (!user || !user.is_active) throw unauthorized('Your session has ended. Sign in again.');
    await this.db.collection('refresh_tokens').updateOne({ _id: row.id as never }, { $set: { revoked_at: now } });
    const tokens = await this.issueTokens(user);
    return { access_token: tokens.access_token, refresh_token: tokens.refresh_token, expires_in: tokens.expires_in };
  }

  async logout(refreshToken: string): Promise<{ message: string }> {
    const hash = sha256Hex(refreshToken);
    await this.db.collection('refresh_tokens').updateMany(
      { token_hash: hash, revoked_at: null },
      { $set: { revoked_at: nowIso() } },
    );
    return { message: 'Signed out.' };
  }

  private async issueTokens(user: UserRow): Promise<TokenResponse> {
    const accessToken = this.jwt.signAccess({ sub: user.id, role: user.role });
    const refreshToken = randomToken(32);
    const now = nowIso();
    const id = newId('rt');
    await this.db.collection('refresh_tokens').insertOne({
      _id: id as never,
      id,
      user_id: user.id,
      token_hash: sha256Hex(refreshToken),
      expires_at: addSeconds(now, 365 * 24 * 3600),
      revoked_at: null,
      created_at: now,
    });
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: 900,
      user: { id: user.id, phone: user.phone, role: user.role, full_name: user.full_name },
    };
  }

  async getMe(userId: string) {
    const user = await this.findUserById(userId);
    if (!user) throw notFound('Profile not found.');
    const locations = await this.db.collection('locations')
      .find<{ id: string; label: string; address_text: string; lat: number; lng: number; is_favorite: number }>(
        { user_id: userId },
        { projection: { _id: 0, id: 1, label: 1, address_text: 1, lat: 1, lng: 1, is_favorite: 1 } },
      )
      .sort({ created_at: 1, _id: 1 })
      .toArray();
    return {
      id: user.id,
      phone: user.phone,
      email: user.email,
      full_name: user.full_name,
      role: user.role,
      phone_verified: Boolean(user.phone_verified_at),
      locations: locations.map((l) => ({ ...l, is_favorite: Boolean(l.is_favorite) })),
    };
  }

  async updateMe(userId: string, input: { full_name?: string; email?: string }) {
    const user = await this.findUserById(userId);
    if (!user) throw notFound('Profile not found.');
    const fullName = input.full_name ?? user.full_name;
    const email = input.email ?? user.email;
    await this.users().updateOne({ _id: userId as never }, { $set: { full_name: fullName, email } });
    return this.getMe(userId);
  }

  async addLocation(userId: string, input: { label: string; address_text: string; lat: number; lng: number }) {
    const id = newId('loc');
    const doc = {
      id,
      user_id: userId,
      label: input.label,
      address_text: input.address_text,
      lat: input.lat,
      lng: input.lng,
      is_favorite: 1,
      created_at: nowIso(),
    };
    await this.db.collection('locations').insertOne({ _id: id as never, ...doc });
    return doc;
  }

  async deleteLocation(userId: string, locationId: string): Promise<{ message: string }> {
    const result = await this.db.collection('locations').deleteOne({ _id: locationId as never, user_id: userId });
    if (result.deletedCount === 0) throw notFound('Saved address not found.');
    return { message: 'Address removed.' };
  }

  /** Helper used by tests and seed checks. */
  async getUserByPhone(phone: string): Promise<UserRow | null> {
    return this.findUserByPhone(phone);
  }
}
