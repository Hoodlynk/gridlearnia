import { Module } from '@nestjs/common';
import { PublicSitesController } from './public-sites.controller';
import { PublicSitesService } from './public-sites.service';

/** Each school's public landing page (read-only, unauthenticated). */
@Module({
  controllers: [PublicSitesController],
  providers: [PublicSitesService],
})
export class PublicSitesModule {}
