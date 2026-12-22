import { act, renderHook } from '@testing-library/react';
import { dateTime, FieldType, TimeRange, toDataFrame } from '@grafana/data';
import { Service } from '../types';
import { labelNames, query } from './api';
import { ServiceInfo } from './useDetails';
import { usePods } from './usePods';

jest.mock('@grafana/runtime', () => ({}));
jest.mock('./api', () => ({ ...jest.requireActual('./api'), labelNames: jest.fn(), query: jest.fn() }));

const source = { uid: 'mimir', type: 'prometheus' };
const range = (minute: number): TimeRange => {
  const [from, to] = [dateTime(minute * 60000), dateTime((minute + 60) * 60000)];
  return { from, to, raw: { from: 'now-1h', to: 'now' } };
};
const own: Partial<Service> = {
  id: 'cart',
  kind: 'service',
  identities: [{ name: 'cart', labels: { cluster: 'eu' } }],
};
const service = own as Service;
const info: ServiceInfo = { labels: [], pods: [{ namespace: 'shop', pods: ['cart-1'] }] };
const result = (value: number) => ({
  memory: [
    toDataFrame({
      fields: [
        { name: 'Time', type: FieldType.time, values: [0] },
        { name: 'container', type: FieldType.string, values: ['cart'] },
        { name: 'Value', type: FieldType.number, values: [value] },
      ],
    }),
  ],
});
const labels = jest.mocked(labelNames);
const queries = jest.mocked(query);
const flush = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));
const run = (first?: ServiceInfo) =>
  renderHook(({ minute, info }) => usePods(source, range(minute), service, info), {
    initialProps: { minute: 0, info: first },
  });

beforeEach(() => {
  labels.mockReset().mockResolvedValue(['pod', 'container', 'cluster']);
  queries.mockReset().mockResolvedValue(result(1000));
});

describe('usePods', () => {
  it('sends one request, and keeps the values during a refresh', async () => {
    const hook = run(info);
    await flush();
    expect(queries).toHaveBeenCalledTimes(1);
    expect(Object.values(queries.mock.calls[0][2]).every((expr) => expr.includes('cluster="eu"'))).toBe(true);
    expect(hook.result.current.value).toMatchObject([{ container: 'cart', memory: 1000, noMemoryLimit: true }]);
    queries.mockReturnValue(new Promise(() => {}));
    hook.rerender({ minute: 1, info });
    await flush();
    expect(queries).toHaveBeenCalledTimes(2);
    expect(hook.result.current.value).toHaveLength(1);
  });

  it('sends nothing without known pods, for example for a database', async () => {
    const hook = run({ labels: [], pods: [] });
    await flush();
    expect(hook.result.current.value).toEqual([]);
    expect(labels).not.toHaveBeenCalled();
    expect(queries).not.toHaveBeenCalled();
  });

  it('sends no query when the data source does not have the metrics of cAdvisor', async () => {
    labels.mockResolvedValue([]);
    const hook = run(info);
    await flush();
    expect(hook.result.current.value).toEqual([]);
    expect(queries).not.toHaveBeenCalled();
  });
});
