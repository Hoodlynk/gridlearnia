import { Module } from '@nestjs/common';
import { ExamsModule } from '../exams/exams.module';
import { LearnController } from './learn.controller';
import { StudentLoginsController } from './student-logins.controller';
import { StudentLoginsService } from './student-logins.service';

/** Student logins and the student's own space (online tests). */
@Module({
  imports: [ExamsModule],
  controllers: [LearnController, StudentLoginsController],
  providers: [StudentLoginsService],
})
export class LearnModule {}
