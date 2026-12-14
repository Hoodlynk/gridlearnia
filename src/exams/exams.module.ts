import { Module } from '@nestjs/common';
import { ExamImagesService } from './exam-images.service';
import { ExamsController } from './exams.controller';
import { PapersService } from './papers.service';
import { QuestionScoresService } from './question-scores.service';
import { QuestionsService } from './questions.service';
import { ResultsController } from './results.controller';
import { SeriesService } from './series.service';

/** Question bank and exam papers: write questions once, build papers from
 *  them, print the paper and its marking scheme, and set it for classes.
 *  Exam series group assessments into one sitting for results analysis. */
@Module({
  controllers: [ExamsController, ResultsController],
  providers: [
    QuestionsService,
    PapersService,
    ExamImagesService,
    SeriesService,
    QuestionScoresService,
  ],
})
export class ExamsModule {}
