import { Module } from '@nestjs/common';
import { ExamImagesService } from './exam-images.service';
import { ExamsController } from './exams.controller';
import { PapersService } from './papers.service';
import { QuestionsService } from './questions.service';

/** Question bank and exam papers: write questions once, build papers from
 *  them, print the paper and its marking scheme, and set it for classes. */
@Module({
  controllers: [ExamsController],
  providers: [QuestionsService, PapersService, ExamImagesService],
})
export class ExamsModule {}
