import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { BookingService } from './booking/booking.service';

/** Runs the TRD 6.3 background sweeps: offer expiry, unmatched-request expiry, refund SLA. */
@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(private readonly bookings: BookingService) {}

  onModuleInit(): void {
    if (process.env.SCHEDULER_ENABLED === 'false') return;
    this.timer = setInterval(() => {
      this.bookings.sweep().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[scheduler] sweep failed', err);
      });
    }, 5000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
