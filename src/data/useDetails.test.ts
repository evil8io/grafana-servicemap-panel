import { act, renderHook } from '@testing-library/react';
import { dateTime, TimeRange } from '@grafana/data';
import { useExceptions, useSameTraces } from './useDetails';

const get = jest.fn();
jest.mock('@grafana/runtime', () => ({
  getBackendSrv: () => ({ get: (...args: unknown[]) => get(...args) }),
  getDataSourceSrv: () => ({}),
}));

const NOW = 1.8e12;
const period = (to: number): TimeRange => {
  const [from, end] = [dateTime(to - 900000), dateTime(to)];
  return { from, to: end, raw: { from: 'now-15m', to: 'now' } };
};
// The results stay in the cache for 5 minutes, so each test has its own data source.
const tempo = (uid: string) => ({ uid, type: 'tempo' });
const failed = (type: string) => ({
  traces: [
    {
      traceID: 't',
      spanSets: [{ spans: [{ spanID: 's', attributes: [{ key: 'exception.type', value: { stringValue: type } }] }] }],
    },
  ],
});
const flush = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));

beforeEach(() => get.mockReset());

describe('useExceptions', () => {
  const search = (uid: string, first = { to: NOW, id: 'now-15m' }) =>
    renderHook(({ to, id }) => useExceptions(tempo(uid), { range: period(to), id }, '{ x }'), { initialProps: first });

  it('keeps the result during a refresh, but not for another time range', async () => {
    get.mockResolvedValueOnce(failed('First')).mockReturnValue(new Promise(() => {}));
    const { result, rerender } = search('refresh');
    expect(result.current.value).toBeUndefined();
    await flush();
    expect(result.current.value).toMatchObject([{ type: 'First' }]);
    rerender({ to: NOW + 60000, id: 'now-15m' });
    await flush();
    expect(result.current.value).toMatchObject([{ type: 'First' }]);
    rerender({ to: NOW - 86400000, id: 'yesterday' });
    await flush();
    expect(result.current.value).toBeUndefined();
  });

  it('does not show the error of the previous search', async () => {
    get.mockRejectedValueOnce(new Error('timeout')).mockReturnValue(new Promise(() => {}));
    const { result, rerender } = search('error');
    await flush();
    expect(result.current.error).toContain('timeout');
    rerender({ to: NOW - 86400000, id: 'yesterday' });
    await flush();
    expect(result.current).toEqual({});
  });

  it('separates a search that did not start from a search that is not possible', async () => {
    const run = (traceql?: string) =>
      renderHook(() => useExceptions(tempo('none'), { range: period(NOW), id: '' }, traceql));
    const [waiting, impossible] = [run(undefined), run('')];
    await flush();
    expect(waiting.result.current.value).toBeUndefined();
    expect(waiting.result.current.impossible).toBeUndefined();
    expect(impossible.result.current).toEqual({ impossible: true });
    expect(get).not.toHaveBeenCalled();
  });
});

describe('useSameTraces', () => {
  it('does not search without a data source for traces', async () => {
    const states: boolean[] = [];
    const { rerender } = renderHook(
      ({ to }) => states.push(useSameTraces(undefined, period(to), [], () => ['{ x }']).searching),
      { initialProps: { to: NOW } }
    );
    await flush();
    rerender({ to: NOW + 60000 });
    await flush();
    expect(new Set(states)).toEqual(new Set([false]));
  });

  it('waits for the attributes before the first search', async () => {
    get.mockImplementation(async (url: string) =>
      url.includes('tags') ? { scopes: [{ tags: ['k8s.cluster.name'] }] } : { traces: [] }
    );
    const known: number[] = [];
    const searches = (attributes: Map<string, string>) => {
      known.push(attributes.size);
      return ['{ x }'];
    };
    const { result, rerender } = renderHook(
      ({ on }) => useSameTraces(tempo('attributes'), period(NOW), [], on ? searches : undefined),
      { initialProps: { on: false } }
    );
    await flush();
    rerender({ on: true });
    expect(result.current.searching).toBe(true);
    await flush();
    expect(new Set(known)).toEqual(new Set([1]));
    expect(result.current.searching).toBe(false);
  });
});
