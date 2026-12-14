import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { CreateVoteDto, ElectoratePreviewDto, UpdateVoteDto } from './dto/voting.dto';
import { VotingService } from './voting.service';

/**
 * Organising votes. voting:manage runs elections and motions and sees every
 * vote; voting:create holds one's own polls, for one's own classes and groups
 * (the service holds them to that).
 */
@ApiTags('voting')
@ApiBearerAuth()
@RequireTenant()
@Controller('voting')
export class VotingController {
  constructor(private readonly voting: VotingService) {}

  @Get('votes')
  @RequirePermissions('voting:view')
  @ApiOperation({ summary: 'Votes this person organises, newest first' })
  async list(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.voting.list(tenant.id, await this.voting.actor(tenant.id, user.id));
  }

  @Post('votes')
  @RequirePermissions('voting:create')
  @ApiOperation({ summary: 'Draft an election, poll or motion' })
  async create(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: CreateVoteDto,
  ) {
    return this.voting.create(tenant.id, await this.voting.actor(tenant.id, user.id), dto);
  }

  @Get('votes/:id')
  @RequirePermissions('voting:view')
  @ApiOperation({ summary: 'A vote: questions, turnout, and the count once it may be seen' })
  async get(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.voting.get(tenant.id, await this.voting.actor(tenant.id, user.id), id);
  }

  @Patch('votes/:id')
  @RequirePermissions('voting:create')
  @ApiOperation({ summary: 'Change a draft; once published, only wording and a later close' })
  async update(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateVoteDto,
  ) {
    return this.voting.update(tenant.id, await this.voting.actor(tenant.id, user.id), id, dto);
  }

  @Post('votes/:id/publish')
  @HttpCode(200)
  @RequirePermissions('voting:create')
  @ApiOperation({ summary: 'Fix the voter list, post the news and tell the voters' })
  async publish(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.voting.publish(tenant.id, await this.voting.actor(tenant.id, user.id), id);
  }

  @Post('votes/:id/close')
  @HttpCode(200)
  @RequirePermissions('voting:create')
  @ApiOperation({ summary: 'Close voting now' })
  async close(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.voting.close(tenant.id, await this.voting.actor(tenant.id, user.id), id);
  }

  @Post('votes/:id/publish-results')
  @HttpCode(200)
  @RequirePermissions('voting:create')
  @ApiOperation({ summary: 'Release results held back for checking' })
  async publishResults(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.voting.publishResults(tenant.id, await this.voting.actor(tenant.id, user.id), id);
  }

  @Delete('votes/:id')
  @HttpCode(204)
  @RequirePermissions('voting:create')
  @ApiOperation({ summary: 'Delete a draft, or withdraw a published vote and its news' })
  async remove(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.voting.remove(tenant.id, await this.voting.actor(tenant.id, user.id), id);
  }

  @Post('electorate/preview')
  @HttpCode(200)
  @RequirePermissions('voting:create')
  @ApiOperation({ summary: 'How many people the voter rules come to today' })
  async preview(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: ElectoratePreviewDto,
  ) {
    return this.voting.preview(
      tenant.id,
      await this.voting.actor(tenant.id, user.id),
      dto.electorate,
    );
  }

  @Get('people')
  @RequirePermissions('voting:manage')
  @ApiOperation({ summary: 'Find people in the school to add to a voting group' })
  people(@CurrentTenant() tenant: Tenant, @Query('q') q = '') {
    return this.voting.people(tenant.id, String(q).slice(0, 100));
  }
}
