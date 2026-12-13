import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { perMinute, RateLimit } from '../rate-limit/decorators/rate-limit.decorator';
import { CreateSiteEnquiryDto } from './dto/create-site-enquiry.dto';
import { PublicSiteAsset, PublicSitesService } from './public-sites.service';

const ASSETS: ReadonlySet<string> = new Set<PublicSiteAsset>(['logo', 'hero']);

/**
 * Anonymous endpoints behind each school's landing page. No session is read,
 * so a response can never vary by who asked, which keeps it safe to cache
 * per subdomain.
 */
@ApiTags('public')
@Public()
@Controller('public/schools')
export class PublicSitesController {
  constructor(private readonly sites: PublicSitesService) {}

  @Get(':subdomain')
  @RateLimit(perMinute(120))
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  @ApiOperation({ summary: "A published school's landing page content" })
  getSite(@Param('subdomain') subdomain: string) {
    return this.sites.getBySubdomain(subdomain);
  }

  @Get(':subdomain/assets/:asset')
  @RateLimit(perMinute(240))
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'A short-lived URL for a published school\'s logo or banner ("logo" | "hero")',
  })
  getAsset(@Param('subdomain') subdomain: string, @Param('asset') asset: string) {
    if (!ASSETS.has(asset)) throw new NotFoundException('No image');
    return this.sites.getAssetUrl(subdomain, asset as PublicSiteAsset);
  }

  @Get(':subdomain/images/:id')
  @RateLimit(perMinute(240))
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "A short-lived URL for one of a published school's website photos" })
  getImage(@Param('subdomain') subdomain: string, @Param('id') id: string) {
    return this.sites.getImageUrl(subdomain, id);
  }

  @Post(':subdomain/enquiries')
  @HttpCode(201)
  @RateLimit(perMinute(3))
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "Send a message through a published school's contact form" })
  createEnquiry(@Param('subdomain') subdomain: string, @Body() dto: CreateSiteEnquiryDto) {
    return this.sites.createEnquiry(subdomain, dto);
  }
}
