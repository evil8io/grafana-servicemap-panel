import React, { memo } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, IconName, useStyles2, useTheme2 } from '@grafana/ui';
import { EdgeProps, Handle, NodeProps, Position } from '@xyflow/react';
import { CardData, EdgeData } from '../types';
import { latencyText, rateText, shareText } from './format';
import { planeColor, problemColor, problemText } from './theme';

export const ICONS: Record<CardData['kind'], IconName> = {
  service: 'cube',
  host: 'cube',
  client: 'user',
  database: 'database',
  broker: 'exchange-alt',
  external: 'globe',
  group: 'layer-group',
};

export interface CardProps extends Record<string, unknown> {
  card: CardData;
  dim: boolean;
  selected: boolean;
  found: boolean;
}

export const Card = memo(function Card({ data }: NodeProps) {
  const { card, dim, selected, found } = data as CardProps;
  const theme = useTheme2();
  const s = useStyles2(styles);
  const group = card.kind === 'group';
  const border = problemColor(theme, card.level);
  const quiet = card.kind === 'host' || card.kind === 'client';
  const left = group
    ? `${card.size} ${card.words}`
    : card.rate === null
      ? `calls ${rateText(card.out)}`
      : rateText(card.rate) + (card.p95 === null && !card.long ? '' : ` · ${latencyText(card)}`);
  const right = group ? (card.failing ? `${card.failing} with errors` : '') : card.failed ? shareText(card) : '';
  const shadow = group
    ? `0 4px 0 -1px ${planeColor(theme)}, 0 4px 0 0 ${border ?? theme.colors.border.strong}`
    : undefined;
  return (
    <button
      type="button"
      className={cx(
        s.card,
        group && s.group,
        quiet && !border && s.quiet,
        dim && s.dim,
        found && s.found,
        selected && s.selected
      )}
      style={{ ...(border && !selected ? { borderColor: border } : {}), boxShadow: shadow }}
      data-group={group ? card.id : undefined}
      aria-label={group ? `Open ${card.title}, ${left}` : `${card.title}, ${left}, errors ${shareText(card)}`}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} className={s.handle} />
      <Handle type="source" position={Position.Right} isConnectable={false} className={s.handle} />
      <Icon name={ICONS[card.kind]} style={{ color: problemText(theme, card.level) ?? theme.colors.text.secondary }} />
      <span className={s.text}>
        <span className={s.title}>
          <span className={s.name}>{card.title}</span>
          {card.change?.isNew && <span className={s.new}>new</span>}
        </span>
        <span className={s.values}>
          <span className={s.left}>
            {left}
            {card.change?.latency && <Icon name="arrow-up" size="xs" aria-label="The latency increased" />}
          </span>
          <span style={{ color: problemText(theme, card.level) }}>
            {right}
            {card.change?.errors && <Icon name="arrow-up" size="xs" aria-label="The errors increased" />}
          </span>
        </span>
      </span>
    </button>
  );
});

export interface PlaneProps extends Record<string, unknown> {
  id: string;
  title: string;
  label: string;
  size: number;
  nested: boolean;
  onToggle: () => void;
}

export const Plane = memo(function Plane({ data }: NodeProps) {
  const s = useStyles2(styles);
  return <div className={cx(s.plane, (data as PlaneProps).nested && s.outer)} />;
});

export const PlaneTitle = memo(function PlaneTitle({ data }: NodeProps) {
  const p = data as PlaneProps;
  const s = useStyles2(styles);
  const many = p.size > 1;
  return (
    <button
      type="button"
      className={cx(s.header, p.nested && s.outerHeader, 'nopan')}
      disabled={!many}
      data-group={p.id}
      onClick={p.onToggle}
      title={p.label || undefined}
      aria-label={many ? `Close ${p.title}` : p.title}
    >
      {many && <Icon name="angle-down" size="sm" />}
      <span className={s.planeTitle}>{p.title}</span>
      {many && <span className={s.count}>{p.size}</span>}
    </button>
  );
});

export interface LineProps extends Record<string, unknown> {
  edge: EdgeData;
  points: Array<[number, number]>;
  width: number;
  active: boolean;
  dim: boolean;
}

/** The middle of the longest part of the line, for the mark. */
function middle(points: Array<[number, number]>): [number, number] {
  let best = 0;
  let at: [number, number] = points[0];
  for (let k = 1; k < points.length; k++) {
    const [a, b] = [points[k - 1], points[k]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length > best) {
      best = length;
      at = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
  }
  return at;
}

export const Line = memo(function Line({ data }: EdgeProps) {
  const { edge, points, width, active, dim } = data as LineProps;
  const theme = useTheme2();
  if (points.length < 2) {
    return null;
  }
  const color =
    problemColor(theme, edge.level) ?? (active ? theme.colors.text.primary : theme.isDark ? '#646b76' : '#8e949c');
  const w = width + (active ? 0.75 : 0);
  const size = 5.5 + w;
  const [x2, y2] = points[points.length - 1];
  const [x1, y1] = points[points.length - 2];
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const ux = (x2 - x1) / length;
  const uy = (y2 - y1) / length;
  // The line ends in the arrowhead, so that its end is not visible in front of the tip.
  const line: Array<[number, number]> = [...points.slice(0, -1), [x2 - ux * (size - 1), y2 - uy * (size - 1)]];
  let d = `M${line[0]}`;
  for (let k = 1; k < line.length - 1; k++) {
    const [px, py] = line[k - 1];
    const [qx, qy] = line[k];
    const [nx, ny] = line[k + 1];
    const a = Math.hypot(qx - px, qy - py) || 1;
    const b = Math.hypot(nx - qx, ny - qy) || 1;
    const r = Math.min(6, a / 2, b / 2);
    d += `L${qx - ((qx - px) / a) * r},${qy - ((qy - py) / a) * r}Q${qx},${qy} ${qx + ((nx - qx) / b) * r},${qy + ((ny - qy) / b) * r}`;
  }
  d += `L${line[line.length - 1]}`;
  const half = size / 2;
  const mark = edge.change?.isNew ? 'new' : edge.change?.errors || edge.change?.latency ? '▲' : '';
  const [mx, my] = middle(points);
  return (
    <g opacity={dim ? 0.12 : 1}>
      <path d={d} fill="none" stroke={color} strokeWidth={w} />
      <path
        d={`M${x2},${y2}L${x2 - ux * size - uy * half},${y2 - uy * size + ux * half}L${x2 - ux * size + uy * half},${y2 - uy * size - ux * half}Z`}
        fill={color}
      />
      <path d={d} fill="none" stroke="transparent" strokeWidth={12} style={{ cursor: 'pointer' }} />
      {mark && (
        <g transform={`translate(${mx},${my})`}>
          <rect
            x={mark === 'new' ? -13 : -7}
            y={-7}
            width={mark === 'new' ? 26 : 14}
            height={14}
            rx={3}
            fill={planeColor(theme)}
            stroke={color}
          />
          <text textAnchor="middle" y={3.5} fontSize={10} fill={theme.colors.text.primary}>
            {mark}
          </text>
        </g>
      )}
    </g>
  );
});

const styles = (theme: GrafanaTheme2) => ({
  card: css({
    width: '100%',
    height: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '0 10px',
    textAlign: 'left',
    color: theme.colors.text.primary,
    borderRadius: 4,
    border: `1px solid ${theme.colors.border.strong}`,
    background: theme.colors.background.primary,
    cursor: 'pointer',
    '&:hover': { borderColor: theme.colors.text.secondary },
    '&:focus-visible': { outline: `2px solid ${theme.colors.primary.main}`, outlineOffset: 2 },
  }),
  group: css({ background: planeColor(theme) }),
  quiet: css({ borderStyle: 'dashed' }),
  dim: css({ opacity: 0.3 }),
  found: css({ outline: `2px solid ${theme.colors.primary.border}`, outlineOffset: 1 }),
  selected: css({ borderColor: theme.colors.primary.border, borderWidth: 2, padding: '0 9px' }),
  handle: css({ opacity: 0, pointerEvents: 'none', minWidth: 0, minHeight: 0, width: 1, height: 1, border: 0 }),
  text: css({ flex: 1, minWidth: 0, lineHeight: 1.3 }),
  title: css({ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 500 }),
  name: css({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  new: css({
    flexShrink: 0,
    padding: '0 4px',
    borderRadius: 3,
    border: `1px solid ${theme.colors.border.strong}`,
    fontSize: 10,
    fontWeight: 400,
    lineHeight: '14px',
    color: theme.colors.text.secondary,
  }),
  values: css({
    display: 'flex',
    justifyContent: 'space-between',
    gap: 8,
    fontSize: 11,
    color: theme.colors.text.secondary,
    whiteSpace: 'nowrap',
  }),
  left: css({ overflow: 'hidden', textOverflow: 'ellipsis' }),
  plane: css({ width: '100%', height: '100%', borderRadius: 6, background: planeColor(theme) }),
  outer: css({ background: 'transparent', border: `1px solid ${theme.colors.border.strong}` }),
  header: css({
    pointerEvents: 'all',
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: 'calc(100% - 8px)',
    margin: 4,
    padding: '1px 6px',
    border: 0,
    borderRadius: 4,
    background: planeColor(theme),
    color: theme.colors.text.secondary,
    fontSize: 12,
    fontWeight: 500,
    '&:not(:disabled):hover': { color: theme.colors.text.primary },
  }),
  outerHeader: css({ background: theme.colors.background.primary }),
  planeTitle: css({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  count: css({ fontWeight: 400, marginLeft: 4 }),
});
