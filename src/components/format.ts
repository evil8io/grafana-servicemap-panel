import { errorShare } from '../model/graph';
import { Change, Stats } from '../types';

export const rateText = (x: number | null) =>
  x === null
    ? '-'
    : `${x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x >= 0.01 || x === 0 ? x.toFixed(2) : '<0.01'} req/s`;

/** The cards do not have space for the full unit. */
export const shortRate = (x: number | null) => rateText(x).replace(' req/s', '/s');

export const timeText = (x: number | null) =>
  x === null
    ? '-'
    : x >= 3600
      ? `${(x / 3600).toFixed(1)} h`
      : x >= 60
        ? `${(x / 60).toFixed(1)} min`
        : x >= 1
          ? `${x.toFixed(1)} s`
          : x >= 0.001
            ? `${(x * 1000).toFixed(0)} ms`
            : '<1 ms';

export const shareText = (s: Stats) => {
  const x = errorShare(s);
  return x === null ? '-' : x === 0 ? '0 %' : x < 0.1 ? '<0.1 %' : `${x.toFixed(1)} %`;
};

export const slowerText = (change: Change | undefined) =>
  !change || change.slower <= 1
    ? ''
    : change.slower >= 100
      ? '>100×'
      : `${change.slower >= 10 ? change.slower.toFixed(0) : change.slower.toFixed(1)}×`;

export const latencyText = (s: Stats) => (s.long ? 'long calls' : timeText(s.p95));
