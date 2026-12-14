import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { FastifyReply, FastifyRequest } from 'fastify';
import { AuthenticatedRequest } from '../types';

interface ErrorBody {
  success: false;
  message: string;
  errors?: unknown; // validation details
  /** Machine-readable reason, e.g. PERMISSION_REQUIRED, STEP_UP_REQUIRED. */
  code?: string;
  /** For refusals: which check refused (role | module-off | persona | scope). */
  reason?: string;
  /** For refusals: the first permission missing, and all of them. */
  permission?: string;
  missing?: string[];
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let errors: unknown;
    let detail: Pick<ErrorBody, 'code' | 'reason' | 'permission' | 'missing'> = {};

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();

      if (typeof response === 'string') {
        message = response;
      } else if (typeof response === 'object' && response !== null) {
        const body = response as Record<string, unknown>;
        if (Array.isArray(body.message)) {
          // class-validator errors from the global ValidationPipe
          message = 'Invalid input data';
          errors = body.message;
        } else {
          message = (body.message as string) ?? message;
        }
        if (typeof body.code === 'string') {
          detail = {
            code: body.code,
            ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
            ...(typeof body.permission === 'string' ? { permission: body.permission } : {}),
            ...(Array.isArray(body.missing) ? { missing: body.missing as string[] } : {}),
          };
        }
      }
    } else if (
      exception instanceof Prisma.PrismaClientKnownRequestError &&
      exception.code === 'P2002'
    ) {
      status = HttpStatus.CONFLICT;
      message = 'A record with this value already exists';
    } else if (
      exception instanceof Prisma.PrismaClientKnownRequestError &&
      exception.code === 'P2025'
    ) {
      // Writes are scoped `where: { id, tenantId }`, so another school's id
      // lands here. Same answer as a missing record: don't confirm it exists.
      status = HttpStatus.NOT_FOUND;
      message = 'Record not found';
    } else if (isRowLevelSecurityDenial(exception)) {
      // Postgres refused a write to another school's rows (DB_RLS=enforce).
      // The application check that should have caught it was missing: answer
      // like a missing record, and flag it loudly for whoever reads the logs.
      status = HttpStatus.NOT_FOUND;
      message = 'Record not found';
      this.logger.warn(
        `Row-level security blocked a query (application filter missing?) reqId=${request.id} ${request.method} ${request.url}`,
      );
    }

    // The response body stays minimal; the diagnostic detail lives here.
    // Correlate a client report with these lines via the x-request-id header.
    const { user, tenant } = request as Partial<AuthenticatedRequest>;
    const logContext = [
      `reqId=${request.id}`,
      `${request.method} ${request.url}`,
      `status=${status}`,
      user ? `user=${user.id}` : 'user=anonymous',
      tenant ? `tenant=${tenant.subdomain}` : null,
      `ip=${request.ip}`,
      errors !== undefined ? `errors=${JSON.stringify(errors)}` : null,
      detail.code ? `code=${detail.code}` : null,
      detail.missing ? `missing=${detail.missing.join(',')}` : null,
    ]
      .filter(Boolean)
      .join(' ');

    if (status >= 500) {
      this.logger.error(
        `${logContext} message="${message}"`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    } else {
      this.logger.warn(`${logContext} message="${message}"`);
    }

    const body: ErrorBody = {
      success: false,
      message,
      ...(errors !== undefined ? { errors } : {}),
      ...detail,
    };

    void reply.header('x-request-id', request.id).status(status).send(body);
  }
}

/** SQLSTATE 42501 "new row violates row-level security policy", however Prisma wraps it. */
function isRowLevelSecurityDenial(exception: unknown): boolean {
  if (
    !(exception instanceof Prisma.PrismaClientKnownRequestError) &&
    !(exception instanceof Prisma.PrismaClientUnknownRequestError)
  ) {
    return false;
  }
  return /row-level security policy|42501/.test(exception.message);
}
