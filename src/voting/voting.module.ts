import { Module } from '@nestjs/common';
import { BallotsController } from './ballots.controller';
import { BallotsService } from './ballots.service';
import { ElectorateService } from './electorate.service';
import { VotingGroupsController } from './groups.controller';
import { VoteCountService } from './vote-count.service';
import { VotingController } from './voting.controller';
import { VotingService } from './voting.service';

/**
 * Elections, polls and motions: voter lists from rules, secret or named
 * ballots with receipts, results, and the news they produce.
 */
@Module({
  controllers: [VotingController, VotingGroupsController, BallotsController],
  providers: [ElectorateService, VoteCountService, VotingService, BallotsService],
})
export class VotingModule {}
