import { UnsupportedMediaTypeException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/**
 * The first file in a multipart request. A request that is not multipart
 * (say, a JSON body sent to an upload route) gets 415, not the 500 that
 * req.file() would otherwise surface.
 */
export async function firstFile(req: FastifyRequest) {
  if (!req.isMultipart()) {
    throw new UnsupportedMediaTypeException('Send the file as multipart/form-data');
  }
  return req.file();
}
