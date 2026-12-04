/**
 * One line for a start-up failure: the error and its cause (Drizzle wraps the driver's error), with
 * the given secrets, any URL or `user:pass@host` with credentials and any `password=` blanked, since
 * a driver error can quote a connection string.
 */
export function startupMessage(err: unknown, secrets: (string | undefined)[] = []): string {
  const parts: string[] = [];
  for (
    let e = err as { message?: unknown; code?: unknown; cause?: unknown } | undefined;
    e && parts.length < 3;
    e = e.cause as typeof e
  ) {
    parts.push(
      [e.code, e.message]
        .filter((p) => typeof p === 'string' && p)
        .join(' ')
        .replace(/\s+/g, ' ')
        .replace(/[\s:]+$/, ''),
    );
  }
  let line = parts.filter(Boolean).join(': ');
  for (const secret of secrets) if (secret) line = line.split(secret).join('<url>');
  return line
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s@]*@\S*/gi, '<url>')
    .replace(/\S+:\S+@\S+/g, '<url>')
    .replace(/password=\S+/gi, 'password=<hidden>');
}
