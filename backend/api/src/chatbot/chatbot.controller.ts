import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ChatbotService } from './chatbot.service';
import { AuthGuard, CurrentUser, RequestUser } from '../auth/auth.guard';
import { parseWith } from '../common/errors';
import { chatEscalateSchema, chatFeedbackSchema, chatQuerySchema, chatSessionCreateSchema } from '@cargo/validation';

/** The three chat surfaces: query, sessions and feedback (TRD 5). */
@Controller('chatbot')
@UseGuards(AuthGuard)
export class ChatbotController {
  constructor(private readonly chatbot: ChatbotService) {}

  /** Hybrid retrieval, then a grounded answer with citations. */
  @Post('query')
  @HttpCode(200)
  query(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(chatQuerySchema, body);
    return this.chatbot.query(user, input);
  }
}

@Controller('chat')
@UseGuards(AuthGuard)
export class ChatController {
  constructor(private readonly chatbot: ChatbotService) {}

  @Post('sessions')
  createSession(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(chatSessionCreateSchema, body ?? {});
    return this.chatbot.createSession(user, input.title);
  }

  @Get('sessions')
  listSessions(@CurrentUser() user: RequestUser, @Query('limit') limit?: string) {
    return this.chatbot.listSessions(user, Number(limit) || 20);
  }

  @Get('sessions/:id/messages')
  listMessages(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.chatbot.listMessages(user, id);
  }

  @Post('feedback')
  @HttpCode(200)
  feedback(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(chatFeedbackSchema, body);
    return this.chatbot.feedback(user, input);
  }

  /** Ask for a human agent; creates a ticket in the support queue. */
  @Post('escalate')
  @HttpCode(200)
  escalate(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseWith(chatEscalateSchema, body ?? {});
    return this.chatbot.escalateRequest(user, input);
  }
}
