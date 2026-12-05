// Server-sent events from a POST body (spec §7.13): `EventSource` only does GET, so the demo reads the
// `fetch` stream and splits it here. Frames end with a blank line; `:` lines are heartbeats.

/** The `data` of each whole frame in `buffer`, and the unfinished tail to keep for the next chunk. */
export function sseFrames(buffer: string): { data: string[]; rest: string } {
  const frames = buffer.replace(/\r\n/g, '\n').split('\n\n');
  const rest = frames.pop() ?? '';
  const data = frames
    .map((f) =>
      f
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n'),
    )
    .filter(Boolean);
  return { data, rest };
}
