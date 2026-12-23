import { Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth } from '../../common/auth/decorators';
import { MarkedDto, NotificationIdDto, NotificationsDto, NotificationsQueryDto, UnreadDto } from './notifications.dto';
import { NotificationsService } from './notifications.service';

/** The bell and "View all" (PRD §5.36). Everyone signed in sees only their own notifications. */
@ApiTags('Notifications')
@ApiCookieAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'Your notifications, newest first, with Today / Yesterday groups and the chip counts' })
  @ApiOkResponse({ type: NotificationsDto })
  list(@Query() q: NotificationsQueryDto, @CurrentAuth() auth: AuthContext) {
    return this.notifications.list(auth, q);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'How many are unread (the bell badge)' })
  @ApiOkResponse({ type: UnreadDto })
  unread(@CurrentAuth() auth: AuthContext) {
    return this.notifications.unread(auth);
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark all as read' })
  @ApiOkResponse({ type: MarkedDto })
  readAll(@CurrentAuth() auth: AuthContext) {
    return this.notifications.markAllRead(auth);
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark one as read (when it is opened)' })
  @ApiOkResponse({ type: MarkedDto })
  read(@Param() p: NotificationIdDto, @CurrentAuth() auth: AuthContext) {
    return this.notifications.markRead(p.id, auth);
  }
}
