import { Module } from '@nestjs/common';
import { DatabaseService } from './db/database.service';
import { ConfigService } from './config/config.service';
import { JwtService } from './auth/jwt.service';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { FareService } from './fare/fare.service';
import { BookingService } from './booking/booking.service';
import { PaymentService } from './payment/payment.service';
import { RatingService } from './rating/rating.service';
import { DisputeService } from './dispute/dispute.service';
import { AdminService } from './admin/admin.service';
import { SchedulerService } from './scheduler.service';
import {
  AuthController, HealthController, MeController,
} from './auth/auth.controller';
import { CatalogController, FareController } from './fare/fare.controller';
import {
  BookingController, DisputeController, DriverController, OfferController,
} from './booking/booking.controller';
import { AdminController } from './admin/admin.controller';

@Module({
  controllers: [
    HealthController,
    AuthController,
    MeController,
    CatalogController,
    FareController,
    BookingController,
    DisputeController,
    DriverController,
    OfferController,
    AdminController,
  ],
  providers: [
    DatabaseService,
    ConfigService,
    JwtService,
    AuthGuard,
    AuthService,
    FareService,
    BookingService,
    PaymentService,
    RatingService,
    DisputeService,
    AdminService,
    SchedulerService,
  ],
})
export class AppModule {}
