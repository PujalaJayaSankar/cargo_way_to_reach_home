import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthGuard, CurrentUser, RequestUser } from './auth.guard';
import { parseWith } from '../common/errors';
import {
  customerRegisterSchema, driverRegisterSchema, otpRequestSchema, otpVerifySchema, savingsAddressSchema,
} from '@cargo/validation';
import { z } from 'zod';

const refreshSchema = z.object({ refresh_token: z.string().min(10) });
const mePatchSchema = z.object({
  full_name: z.string().min(1).max(120).optional(),
  email: z.string().email().max(255).optional(),
});

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('otp/request')
  @HttpCode(200)
  requestOtp(@Body() body: unknown) {
    const input = parseWith(otpRequestSchema, body);
    return this.auth.requestOtp(input.phone, input.purpose);
  }

  @Post('otp/verify')
  @HttpCode(200)
  verifyOtp(@Body() body: unknown) {
    const input = parseWith(otpVerifySchema, body);
    return this.auth.verifyOtp(input.phone, input.code, input.purpose);
  }

  /** New customer sign-up: phone OTP plus full name. The rider account is saved in the database. */
  @Post('customer/register')
  @HttpCode(200)
  registerCustomer(@Body() body: unknown) {
    const input = parseWith(customerRegisterSchema, body);
    return this.auth.registerCustomer(input.phone, input.code, input.full_name);
  }

  /** New driver sign-up: phone OTP plus driver and vehicle details. The request goes to the admin. */
  @Post('driver/register')
  @HttpCode(200)
  registerDriver(@Body() body: unknown) {
    const input = parseWith(driverRegisterSchema, body);
    return this.auth.verifyOtpForDriver(input.phone, input.code, input);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() body: unknown) {
    const input = parseWith(refreshSchema, body);
    return this.auth.refresh(input.refresh_token);
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Body() body: unknown) {
    const input = parseWith(refreshSchema, body);
    return this.auth.logout(input.refresh_token);
  }
}

@Controller('me')
@UseGuards(AuthGuard)
export class MeController {
  constructor(private readonly auth: AuthService) {}

  @Get()
  getMe(@CurrentUser() user: RequestUser) {
    return this.auth.getMe(user.id);
  }

  @Patch()
  updateMe(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(mePatchSchema, body);
    return this.auth.updateMe(user.id, input);
  }

  @Get('locations')
  async listLocations(@CurrentUser() user: RequestUser) {
    const me = await this.auth.getMe(user.id);
    return { locations: me.locations };
  }

  @Post('locations')
  addLocation(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(savingsAddressSchema, body);
    return this.auth.addLocation(user.id, input);
  }

  @Delete('locations/:id')
  deleteLocation(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.auth.deleteLocation(user.id, id);
  }
}

@Controller()
export class HealthController {
  @Get('health')
  health() {
    return { status: 'ok', service: 'cargo-api', time: new Date().toISOString() };
  }
}

