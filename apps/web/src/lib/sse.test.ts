import { describe, expect, it } from 'vitest';
import { sseFrames } from './sse';

describe('sseFrames', () => {
  it('returns each whole frame’s data and keeps a split frame for the next chunk', () => {
    const a = sseFrames('id: 1\ndata: {"a":1}\n\n: heartbeat\n\nid: 2\ndata: {"b"');
    expect(a.data).toEqual(['{"a":1}']);
    const b = sseFrames(a.rest + ':2}\n\n');
    expect(b).toEqual({ data: ['{"b":2}'], rest: '' });
  });

  it('accepts CRLF line ends', () => {
    expect(sseFrames('data: x\r\n\r\n').data).toEqual(['x']);
  });
});
