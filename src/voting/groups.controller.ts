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
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { GroupMembersDto, VotingGroupDto } from './dto/voting.dto';
import { VotingService } from './voting.service';

/** Boards, committees and other groups that vote together. */
@ApiTags('voting')
@ApiBearerAuth()
@RequireTenant()
@Controller('voting/groups')
export class VotingGroupsController {
  constructor(private readonly voting: VotingService) {}

  @Get()
  @RequirePermissions('voting:view')
  @ApiOperation({ summary: 'Every group for those who run voting; otherwise the groups one is in' })
  async list(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.voting.groups(tenant.id, await this.voting.actor(tenant.id, user.id));
  }

  @Post()
  @RequirePermissions('voting:manage')
  @ApiOperation({ summary: 'Create a voting group' })
  create(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: VotingGroupDto,
  ) {
    return this.voting.createGroup(tenant.id, user.id, dto);
  }

  @Patch(':id')
  @RequirePermissions('voting:manage')
  @ApiOperation({ summary: 'Rename a voting group' })
  update(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VotingGroupDto,
  ) {
    return this.voting.updateGroup(tenant.id, id, dto);
  }

  @Put(':id/members')
  @RequirePermissions('voting:manage')
  @ApiOperation({ summary: 'Set who is in the group' })
  setMembers(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GroupMembersDto,
  ) {
    return this.voting.setMembers(tenant.id, user.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('voting:manage')
  @ApiOperation({ summary: 'Delete a voting group; published votes keep their voters' })
  async remove(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.voting.removeGroup(tenant.id, user.id, id);
  }
}
