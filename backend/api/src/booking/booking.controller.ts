import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { BookingService } from './booking.service';
import { PaymentService } from '../payment/payment.service';
import { RatingService } from '../rating/rating.service';
import { DisputeService } from '../dispute/dispute.service';
import { AuthGuard, CurrentUser, RequestUser } from '../auth/auth.guard';
import { parseWith } from '../common/errors';
import {
  cancelBookingSchema, createBookingSchema, disputeCreateSchema, driverLocationSchema, driverReapplySchema, paySchema, payVerifySchema, ratingSchema,
} from '@cargo/validation';

@Controller('bookings')
@UseGuards(AuthGuard)
export class BookingController {
  constructor(
    private readonly bookings: BookingService,
    private readonly payments: PaymentService,
    private readonly ratings: RatingService,
    private readonly disputes: DisputeService,
  ) {}

  @Post()
  create(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(createBookingSchema, body);
    return this.bookings.createBooking(user, input);
  }

  @Get()
  list(@CurrentUser() user: RequestUser) {
    return this.bookings.listBookings(user);
  }

  @Get(':id')
  get(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.bookings.getBooking(id, user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() body: unknown) {
    const input = parseWith(cancelBookingSchema, body ?? {});
    return this.bookings.cancelBooking(user, id, input.reason);
  }

  @Post(':id/pay')
  @HttpCode(200)
  pay(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const input = parseWith(paySchema, body ?? {});
    return this.payments.pay(user, id, input.method, idempotencyKey);
  }

  @Post(':id/pay/order')
  @HttpCode(200)
  createPayOrder(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.payments.createOrder(user, id);
  }

  @Post(':id/pay/verify')
  @HttpCode(200)
  verifyPay(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const input = parseWith(payVerifySchema, body ?? {});
    return this.payments.verifyPayment(user, id, input, idempotencyKey);
  }

  @Post(':id/rating')
  @HttpCode(200)
  rate(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() body: unknown) {
    const input = parseWith(ratingSchema, body);
    return this.ratings.rate(user, id, input.score, input.comment);
  }

  @Post(':id/disputes')
  @HttpCode(200)
  openDispute(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() body: unknown) {
    const input = parseWith(disputeCreateSchema, body);
    return this.disputes.open(user, id, input.category, input.description);
  }

  // Driver trip steps (assigned driver only; the service checks ownership).

  @Post(':id/en-route')
  @HttpCode(200)
  enRoute(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.bookings.enRoute(user.id, id);
  }

  @Post(':id/arrive')
  @HttpCode(200)
  arrive(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.bookings.arrivePickup(user.id, id);
  }

  @Post(':id/start')
  @HttpCode(200)
  start(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.bookings.startTrip(user.id, id);
  }

  @Post(':id/complete')
  @HttpCode(200)
  complete(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.bookings.completeTrip(user.id, id);
  }
}

@Controller('disputes')
@UseGuards(AuthGuard)
export class DisputeController {
  constructor(private readonly disputes: DisputeService) {}

  @Get()
  list(@CurrentUser() user: RequestUser) {
    return this.disputes.listForUser(user);
  }

  @Get(':id')
  get(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.disputes.get(id, user);
  }
}

@Controller('drivers')
@UseGuards(AuthGuard)
export class DriverController {
  constructor(private readonly bookings: BookingService) {}

  @Get('me')
  me(@CurrentUser() user: RequestUser) {
    return this.bookings.driverProfile(user.id);
  }

  @Post('reapply')
  @HttpCode(200)
  reapply(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(driverReapplySchema, body);
    return this.bookings.reapplyDriver(user.id, input);
  }

  @Get('nearby')
  nearby(@CurrentUser() user: RequestUser) {
    return this.bookings.nearbyRequests(user.id);
  }

  @Post('online')
  @HttpCode(200)
  online(@CurrentUser() user: RequestUser) {
    return this.bookings.driverOnline(user.id);
  }

  @Post('offline')
  @HttpCode(200)
  offline(@CurrentUser() user: RequestUser) {
    return this.bookings.driverOffline(user.id);
  }

  @Post('location')
  @HttpCode(200)
  location(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(driverLocationSchema, body);
    return this.bookings.updateDriverLocation(user.id, input.points);
  }

  @Get('offers')
  offers(@CurrentUser() user: RequestUser) {
    return this.bookings.listOffers(user.id);
  }

  @Get('earnings')
  earnings(@CurrentUser() user: RequestUser, @Query('from') from?: string, @Query('to') to?: string) {
    return this.bookings.driverEarnings(user.id, from, to);
  }
}

@Controller('offers')
@UseGuards(AuthGuard)
export class OfferController {
  constructor(private readonly bookings: BookingService) {}

  @Post(':id/accept')
  @HttpCode(200)
  accept(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.bookings.acceptOffer(user.id, id);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.bookings.rejectOffer(user.id, id);
  }
}
