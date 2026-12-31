export interface TruncateResult {
  content: string;
  truncated: boolean;
  originalBytes: number;
}

const DEFAULT_MAX_BYTES = 16 * 1024;
const DATA_URI_RE = /data:image\/[a-z0-9+.-]+;base64,[A-Za-z0-9+/=]{128,}/gi;

export function truncatePayload(
  input: string,
  maxBytes: number = DEFAULT_MAX_BYTES,
): TruncateResult {
  const originalBytes = Buffer.byteLength(input, 'utf8');
  let working = input.replace(DATA_URI_RE, (m) => `[STRIPPED_IMAGE_DATA_URI:${m.length}_chars]`);

  const workingBytes = Buffer.byteLength(working, 'utf8');
  if (workingBytes <= maxBytes) {
    return {
      content: working,
      truncated: workingBytes !== originalBytes,
      originalBytes,
    };
  }

  const headBudget = Math.floor(maxBytes * 0.65);
  const tailBudget = Math.floor(maxBytes * 0.25);
  const buf = Buffer.from(working, 'utf8');
  const head = buf.subarray(0, headBudget).toString('utf8');
  const tail = buf.subarray(buf.length - tailBudget).toString('utf8');
  const omitted = originalBytes - headBudget - tailBudget;

  return {
    content: `${head}\n\n... [itiha truncated ${omitted} bytes from ${originalBytes} byte payload] ...\n\n${tail}`,
    truncated: true,
    originalBytes,
  };
}
