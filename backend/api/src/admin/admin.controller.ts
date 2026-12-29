import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { AdminService } from './admin.service';
import { DisputeService } from '../dispute/dispute.service';
import { PaymentService } from '../payment/payment.service';
import { ChatbotService } from '../chatbot/chatbot.service';
import { AuthGuard, CurrentUser, RequestUser } from '../auth/auth.guard';
import { forbidden, parseWith } from '../common/errors';
import { z } from 'zod';
import { configPatchSchema, disputeResolveSchema, rateCardCreateSchema } from '@cargo/validation';

const verifySchema = z.object({
  action: z.enum(['approve', 'reject']),
  reason: z.string().max(300).optional(),
});
const refundReviewSchema = z.object({
  action: z.enum(['approve', 'reject']),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
});

@Controller('admin')
@UseGuards(AuthGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly disputes: DisputeService,
    private readonly payments: PaymentService,
    private readonly chatbot: ChatbotService,
  ) {}

  @Get('analytics/overview')
  overview(@CurrentUser() user: RequestUser) {
    return this.admin.overview(user);
  }

  @Get('bookings')
  bookings(@CurrentUser() user: RequestUser) {
    return this.admin.listBookings(user);
  }

  @Get('drivers')
  drivers(@CurrentUser() user: RequestUser, @Query('verification_status') status?: string) {
    return this.admin.listDrivers(user, status);
  }

  @Post('drivers/:id/verify')
  @HttpCode(200)
  verify(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() body: unknown) {
    const input = parseWith(verifySchema, body);
    return this.admin.verifyDriver(user, id, input.action, input.reason);
  }

  @Get('rate-cards')
  rateCards(@CurrentUser() user: RequestUser) {
    return this.admin.listRateCards(user);
  }

  @Post('rate-cards')
  createRateCard(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(rateCardCreateSchema, body);
    return this.admin.createRateCard(user, input);
  }

  @Get('configs')
  configs(@CurrentUser() user: RequestUser) {
    return this.admin.listConfigs(user);
  }

  @Patch('configs')
  patchConfigs(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(configPatchSchema, body);
    return this.admin.patchConfigs(user, input);
  }

  @Get('disputes')
  listDisputes(@CurrentUser() user: RequestUser, @Query('status') status?: string) {
    return this.disputes.listAdmin(user, status);
  }

  @Post('disputes/:id/resolve')
  @HttpCode(200)
  resolveDispute(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() body: unknown) {
    const input = parseWith(disputeResolveSchema, body);
    return this.disputes.resolve(user, id, input.resolution, input.note, input.refund_amount);
  }

  /** AI assistant diagnostics: tunnel, worker latency, circuit breaker, index, feedback (chatbot TRD 5). */
  @Get('chatbot/health')
  chatbotHealth(@CurrentUser() user: RequestUser) {
    if (!['ADMIN', 'SUPPORT', 'OPS'].includes(user.role)) {
      throw forbidden('You do not have access to assistant diagnostics.');
    }
    return this.chatbot.health();
  }

  /** Questions the assistant could not answer, or that the user sent to a human agent. */
  @Get('chatbot/tickets')
  chatbotTickets(@CurrentUser() user: RequestUser) {
    if (!['ADMIN', 'SUPPORT', 'OPS'].includes(user.role)) {
      throw forbidden('You do not have access to the support queue.');
    }
    return this.chatbot.listTickets();
  }

  @Get('refunds')
  listRefunds(@CurrentUser() user: RequestUser, @Query('status') status?: string) {
    if (!['ADMIN', 'SUPPORT'].includes(user.role)) {
      throw forbidden('You do not have access to refunds.');
    }
    return this.payments.listRefunds(status);
  }

  @Post('refunds/:id/review')
  @HttpCode(200)
  reviewRefund(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() body: unknown) {
    if (user.role !== 'ADMIN') {
      throw forbidden('Only admins can decide refunds.');
    }
    const input = parseWith(refundReviewSchema, body);
    return this.payments.reviewRefund(user, id, input.action, input.amount);
  }
}
