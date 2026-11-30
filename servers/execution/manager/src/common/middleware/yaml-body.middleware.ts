import type { IncomingMessage, ServerResponse } from 'node:http';

const YAML_MEDIA_TYPES = new Set([
  'application/yaml',
  'application/x-yaml',
  'text/yaml',
]);
export const MAX_YAML_BODY_BYTES = 1024 * 1024;

type NextFunction = (err?: unknown) => void;
type RequestWithBody = IncomingMessage & { body?: unknown };

function isYamlContentType(header?: string): boolean {
  if (!header) return false;
  const mediaType = header.split(';')[0]?.trim().toLowerCase() ?? '';
  return YAML_MEDIA_TYPES.has(mediaType);
}

function sendPayloadTooLarge(res: ServerResponse): void {
  res.statusCode = 413;
  res.setHeader('Content-Type', 'application/problem+json');
  res.end(
    JSON.stringify({
      type: 'urn:dtaas:error:payload_too_large',
      title: 'Payload Too Large',
      status: 413,
      detail: 'YAML request body exceeds 1 MiB limit',
    }),
  );
}

export default function yamlBodyMiddleware(
  req: RequestWithBody,
  res: ServerResponse,
  next: NextFunction,
): void {
  if (!isYamlContentType(req.headers['content-type'])) {
    next();
    return;
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let exceeded = false;

  req.on('data', (chunk: Buffer | string) => {
    if (exceeded) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > MAX_YAML_BODY_BYTES) {
      exceeded = true;
      sendPayloadTooLarge(res);
      return;
    }
    chunks.push(buffer);
  });

  req.on('end', () => {
    if (exceeded) return;
    req.body = Buffer.concat(chunks).toString('utf8');
    next();
  });

  req.on('error', (error) => {
    if (!exceeded) next(error);
  });
}
