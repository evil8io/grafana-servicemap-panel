import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { Limits, severity } from '../model/graph';
import { CardData, EdgeData, VisibleGraph } from '../types';
import { latencyText, rateText, shareText } from './format';
import { KIND_TEXT } from './SidePanel';
import { problemText } from './theme';

export interface Hover {
  card?: string;
  edge?: string;
  x: number;
  y: number;
}
type LineOfTip = [name: string, value: string, before?: string, level?: number];

export function Tip({
  hover,
  visible,
  limits,
  width,
  height,
}: {
  hover: Hover;
  visible: VisibleGraph;
  limits: Limits;
  width: number;
  height: number;
}) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const card = hover.card ? visible.cards.get(hover.card) : undefined;
  const edge = hover.edge ? visible.edges.find((e) => e.id === hover.edge) : undefined;
  if (!card && !edge) {
    return null;
  }
  const lines = card ? cardLines(card, limits) : edgeLines(edge!, limits);
  const title = card
    ? card.title
    : `${visible.cards.get(edge!.source)?.title} → ${visible.cards.get(edge!.target)?.title}`;
  const change = (card ?? edge)!.change;
  const sub = [
    card?.kind === 'group' ? `Click to open the group` : card ? (KIND_TEXT[card.kind as 'host'] ?? card.subtitle) : '',
    change?.isNew ? 'New since the earlier period' : '',
  ].filter(Boolean);
  const before = lines.some((l) => l[2]);
  return (
    <div
      className={s.tip}
      style={{
        left: Math.max(0, Math.min(hover.x + 16, width - 290)),
        top: Math.max(0, Math.min(hover.y + 16, height - 76 - 20 * lines.length)),
      }}
    >
      <div className={s.title}>{title}</div>
      {sub.map((x) => (
        <div key={x} className={s.sub}>
          {x}
        </div>
      ))}
      <table className={s.table}>
        <tbody>
          {before && (
            <tr>
              <td />
              <td>Now</td>
              <td>Before</td>
            </tr>
          )}
          {lines.map(([name, value, old, level]) => (
            <tr key={name}>
              <td>{name}</td>
              <td style={{ color: problemText(theme, level ?? 0) }}>{value}</td>
              {before && <td>{old}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function cardLines(c: CardData, limits: Limits): LineOfTip[] {
  const old = c.change?.earlier;
  if (c.kind === 'group') {
    return [
      [c.words[0].toUpperCase() + c.words.slice(1), String(c.size)],
      ['With errors', String(c.failing), undefined, c.level],
      ['Incoming', rateText(c.rate)],
      ['Outgoing', rateText(c.out)],
    ];
  }
  const incoming: LineOfTip[] =
    c.rate === null
      ? []
      : [
          ['Incoming', rateText(c.rate), old && rateText(old.rate)],
          ['p95 latency', latencyText(c), old && latencyText(old)],
          ['Errors', shareText(c), old && shareText(old), severity(c, limits)],
        ];
  return [...incoming, ['Outgoing', rateText(c.out)]];
}

function edgeLines(e: EdgeData, limits: Limits): LineOfTip[] {
  const old = e.change?.earlier;
  const lines: LineOfTip[] = [
    ['Throughput', rateText(e.rate), old && rateText(old.rate)],
    [e.calls.length > 1 ? 'Highest p95' : 'p95 latency', latencyText(e), old && latencyText(old)],
    ['Errors', shareText(e), old && shareText(old), severity(e, limits)],
  ];
  return e.calls.length > 1 ? [...lines, ['Relations', String(e.calls.length)]] : lines;
}

const styles = (theme: GrafanaTheme2) => ({
  tip: css({
    position: 'absolute',
    zIndex: 20,
    pointerEvents: 'none',
    maxWidth: 380,
    padding: '8px 10px',
    borderRadius: 4,
    border: `1px solid ${theme.colors.border.medium}`,
    background: theme.colors.background.elevated,
    boxShadow: theme.shadows.z3,
    fontSize: 12,
  }),
  title: css({ fontWeight: 500 }),
  sub: css({ color: theme.colors.text.secondary }),
  table: css({
    marginTop: 6,
    fontVariantNumeric: 'tabular-nums',
    'td:first-of-type': { color: theme.colors.text.secondary, paddingRight: 16, textAlign: 'left' },
    td: { textAlign: 'right', paddingLeft: 12 },
  }),
});
