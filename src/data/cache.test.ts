import { dateTime, TimeRange } from '@grafana/data';
import { cached } from './cache';

const MINUTE = 60000;
const range = (end: number, minutes = 30): TimeRange => {
  const [from, to] = [(end - minutes) * MINUTE, end * MINUTE].map((x) => dateTime(x));
  return { from, to, raw: { from, to } };
};

describe('cached', () => {
  it('loads again after 5 minutes, or for another time range', async () => {
    let count = 0;
    const load = async () => ++count;
    expect(await cached('a', range(100), load)).toBe(1);
    expect(await cached('a', range(104), load)).toBe(1);
    expect(await cached('b', range(104), load)).toBe(2);
    expect(await cached('a', range(104, 60), load)).toBe(3);
    expect(await cached('a', range(105), load)).toBe(4);
  });

  it('does not keep an error', async () => {
    await expect(cached('c', range(100), () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await cached('c', range(100), async () => 1)).toBe(1);
  });
});
