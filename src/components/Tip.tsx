import React from 'react';
import { css } from '@emotion/css';
import { dateTimeFormat, GrafanaTheme2 } from '@grafana/data';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { summarize } from '../model/events';
import { errorLevel, Limits, slowLevel } from '../model/graph';
import { CardData, EdgeData, ServiceGraph, Stats, VisibleGraph } from '../types';
import { latencyText, rateText, shareText, slowerText } from './format';
import { KIND_TEXT } from './SidePanel';
import { problemText } from './theme';

export interface Hover {
  card?: string;
  edge?: string;
  x: number;
  y: number;
}
type LineOfTip = { name: string; value: string; average?: string; before?: string; level?: number };

export function Tip({
  hover,
  visible,
  graph,
  limits,
  width,
  height,
}: {
  hover: Hover;
  visible: VisibleGraph;
  graph: ServiceGraph;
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
    : [edge!.source, edge!.target].map((id) => fullName(visible.cards.get(id), graph)).join(' → ');
  const change = (card ?? edge)!.change;
  const sub = [
    card?.kind === 'group' ? `Click to open the group` : card ? (KIND_TEXT[card.kind as 'host'] ?? card.subtitle) : '',
    change?.isNew ? 'New since the previous period' : '',
    (change?.slower ?? 1) > 1 ? `${slowerText(change)} slower than before` : '',
    ...(card ? markTexts(card) : []),
  ].filter(Boolean);
  const before = lines.some((l) => l.before);
  const average = lines.some((l) => l.average);
  return (
    <div
      className={s.tip}
      style={{
        left: Math.max(0, Math.min(hover.x + 16, width - 340)),
        top: Math.max(0, Math.min(hover.y + 16, height - 76 - 20 * (lines.length + sub.length))),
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
          {(before || average) && (
            <tr className={s.sub}>
              <td />
              <td>{average ? 'Last 5 min' : 'Now'}</td>
              {average && <td>Average</td>}
              {before && <td>Before</td>}
            </tr>
          )}
          {lines.map((l) => (
            <tr key={l.name}>
              <td>{l.name}</td>
              <td style={{ color: problemText(theme, l.level ?? 0) }}>{l.value}</td>
              {average && <td>{l.average}</td>}
              {before && <td>{l.before}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A closed group with its outer group, because two clusters can have the same namespaces. */
const fullName = (card: CardData | undefined, graph: ServiceGraph) =>
  card?.kind === 'group' && card.parent ? `${graph.groups.get(card.parent)?.title} / ${card.title}` : card?.title;

const ORIGIN_TEXT = {
  errors: 'The errors likely start',
  latency: 'The slowdown likely starts',
  traffic: 'A service stopped receiving messages',
};

function markTexts({ marks, kind, quiet, stopped }: CardData): string[] {
  return [
    marks.origin && kind === 'group' ? `${ORIGIN_TEXT[marks.origin.kind]} in this group` : '',
    marks.origin && kind !== 'group' && marks.origin.kind !== 'traffic' ? `${ORIGIN_TEXT[marks.origin.kind]} here` : '',
    stopped ? 'Receives no messages, but the producer still sends them' : '',
    marks.entry ? `${rateText(marks.entry)} from clients without spans` : '',
    ...summarize(marks.events ?? []).map(
      ({ text, last }) => `${text}, last at ${dateTimeFormat(last.time, { format: 'HH:mm' })}`
    ),
    ...(marks.alerts ?? []).slice(0, 3).map((a) => `Alert: ${a.name}`),
    quiet ? 'Too few requests to count as a problem' : '',
    marks.context ? 'Not a match, but it calls one or is called by one' : '',
  ];
}

type Compared = Stats & Pick<CardData, 'change' | 'average'>;
const row = (name: string, s: Compared, text: (s: Stats) => string, level?: number): LineOfTip => ({
  name,
  value: text(s),
  average: s.average && text(s.average),
  before: s.change?.earlier && text(s.change.earlier),
  level,
});

function cardLines(c: CardData, limits: Limits): LineOfTip[] {
  if (c.kind === 'group') {
    return [
      { name: c.words[0].toUpperCase() + c.words.slice(1), value: String(c.size) },
      { name: 'With errors', value: String(c.failing), level: c.failing ? c.level : 0 },
      { name: 'Slower than before', value: String(c.slow), level: c.slow ? c.level : 0 },
      { name: 'Incoming', value: rateText(c.rate) },
      { name: 'Outgoing', value: rateText(c.out) },
    ];
  }
  const incoming =
    c.rate === null
      ? []
      : [
          row('Incoming', c, (s) => rateText(s.rate)),
          row('p95 latency', c, latencyText, slowLevel(c, limits)),
          row('Errors', c, shareText, errorLevel(c, limits)),
        ];
  return [...incoming, { name: 'Outgoing', value: rateText(c.out) }];
}

function edgeLines(e: EdgeData, limits: Limits): LineOfTip[] {
  const lines = [
    row('Throughput', e, (s) => rateText(s.rate)),
    row(e.calls.length > 1 ? 'Highest p95' : 'p95 latency', e, latencyText, slowLevel(e, limits)),
    row('Errors', e, shareText, errorLevel(e, limits)),
  ];
  return e.calls.length > 1 ? [...lines, { name: 'Relations', value: String(e.calls.length) }] : lines;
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
    td: { textAlign: 'right', paddingLeft: 12, whiteSpace: 'nowrap' },
  }),
});
