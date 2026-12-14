import { Module } from '@nestjs/common';
import { AnswerSheetsController } from './answer-sheets.controller';
import { AnswerSheetsService } from './answer-sheets.service';
import { ExamImagesService } from './exam-images.service';
import { ExamsController } from './exams.controller';
import { OnlineTestsController } from './online-tests.controller';
import { OnlineTestsService } from './online-tests.service';
import { PapersService } from './papers.service';
import { QuestionScoresService } from './question-scores.service';
import { QuestionsService } from './questions.service';
import { ReportCardsController } from './report-cards.controller';
import { ReportCardsService } from './report-cards.service';
import { ResultsController } from './results.controller';
import { SeriesService } from './series.service';

/** Question bank and exam papers: write questions once, build papers from
 *  them, print the paper and its marking scheme, and set it for classes.
 *  Exam series group assessments into one sitting for results analysis. */
@Module({
  controllers: [
    ExamsController,
    ResultsController,
    ReportCardsController,
    OnlineTestsController,
    AnswerSheetsController,
  ],
  providers: [
    QuestionsService,
    PapersService,
    ExamImagesService,
    SeriesService,
    QuestionScoresService,
    ReportCardsService,
    OnlineTestsService,
    AnswerSheetsService,
  ],
  exports: [ReportCardsService, OnlineTestsService],
})
export class ExamsModule {}
