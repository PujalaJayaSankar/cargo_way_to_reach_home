import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { FareService } from './fare.service';
import { AuthGuard, CurrentUser, RequestUser } from '../auth/auth.guard';
import { parseWith } from '../common/errors';
import { estimateRequestSchema } from '@cargo/validation';

@Controller('categories')
@UseGuards(AuthGuard)
export class CatalogController {
  constructor(private readonly fare: FareService) {}

  @Get()
  async list() {
    return { categories: await this.fare.listCategories() };
  }

  @Get(':id/fares')
  async fares(@Param('id') id: string) {
    return { category_id: id, vehicles: await this.fare.getFares(id) };
  }
}

@Controller('fares')
@UseGuards(AuthGuard)
export class FareController {
  constructor(private readonly fare: FareService) {}

  @Post('estimate')
  @HttpCode(200)
  estimate(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(estimateRequestSchema, body);
    return this.fare.estimate(user.id, input);
  }
}
