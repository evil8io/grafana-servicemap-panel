import React, { memo } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, IconName, useStyles2, useTheme2 } from '@grafana/ui';
import { EdgeProps, Handle, NodeProps, Position, ViewportStore, useViewportStore } from '@xyflow/react';
import { errorLevel, Limits, slowLevel } from '../model/graph';
import { CardData, Device, EdgeData, Marks } from '../types';
import { latencyText, shareText, shortRate, slowerText } from './format';
import { Logo } from './Logo';
import {
  EVENT_ICON,
  eventColor,
  outerPlaneColor,
  planeColor,
  PROBLEM_ICON,
  problemColor,
  problemFill,
  problemText,
} from './theme';

const ICONS: Record<CardData['kind'], IconName> = {
  service: 'cube',
  host: 'cube',
  client: 'user',
  database: 'database',
  broker: 'exchange-alt',
  external: 'globe',
  group: 'layer-group',
};

const DEVICE_ICONS: Record<Device, IconName> = { browser: 'browser-alt', mobile: 'mobile-android' };
export const iconOf = (x: Pick<CardData, 'kind' | 'device' | 'calledAsDatabase'>): IconName =>
  x.device ? DEVICE_ICONS[x.device] : ICONS[x.calledAsDatabase ? 'database' : x.kind];

/** Below this zoom, a card shows only its name, in a larger size. */
export const FAR_ZOOM = 0.7;
export const isFar = (s: ViewportStore) => s.transform[2] < FAR_ZOOM;

/** A long name loses its middle, because the end often shows the difference between two names. */
export function MiddleText({ text }: { text: string }) {
  const s = useStyles2(styles);
  const tail = text.length > 18 ? text.slice(-9) : '';
  return (
    <span className={s.middle} title={tail ? text : undefined}>
      <span className={s.head}>{tail ? text.slice(0, -9) : text}</span>
      {tail && <span className={s.tail}>{tail}</span>}
    </span>
  );
}

export interface CardProps extends Record<string, unknown> {
  card: CardData;
  logo?: string;
  causeLabel: boolean;
  limits: Limits;
  dim: boolean;
  selected: boolean;
  focused: boolean;
  found: boolean;
}

const ORIGIN_TEXT = { errors: 'Errors start', latency: 'Slowdown starts', traffic: 'Messages stopped' };
export const originText = ({ kind, rank }: NonNullable<Marks['origin']>, group: boolean) =>
  `${rank ? `${rank}. ` : ''}${ORIGIN_TEXT[kind]} ${group ? 'inside' : 'here'}`;

/** One icon for each type of event. The tooltip of the card contains the text. */
function Badges({ card, far }: { card: CardData; far: boolean }) {
  const theme = useTheme2();
  const { events, alerts, entry } = card.marks;
  // A small card has space for one more icon next to the severity.
  const kinds = (far ? (['version'] as const) : (['version', 'oom', 'restart'] as const)).filter((k) =>
    events?.some((e) => e.kind === k)
  );
  const size = far ? 'md' : 'sm';
  return (
    <>
      {!!entry && !far && <Icon name="user" size={size} aria-label="Calls from clients without spans" />}
      {kinds.map((k) => (
        <Icon key={k} name={EVENT_ICON[k]} size={size} style={{ color: eventColor(theme, k) }} aria-label={k} />
      ))}
      {!!alerts?.length && !far && (
        <Icon name="bell" size={size} style={{ color: problemText(theme, 3) }} aria-label="Firing alert" />
      )}
    </>
  );
}

export const Card = memo(function Card({ data }: NodeProps) {
  const { card, logo, causeLabel, limits, dim, selected, focused, found } = data as CardProps;
  const origin = causeLabel ? card.marks.origin : undefined;
  const theme = useTheme2();
  const s = useStyles2(styles);
  const far = useViewportStore(isFar);
  const group = card.kind === 'group';
  const border = problemColor(theme, card.level);
  const quiet = card.kind === 'host' || card.kind === 'client';
  const slow = slowLevel(card, limits);
  const failing = errorLevel(card, limits);
  const left = group
    ? `${card.size} ${card.words}`
    : card.rate === null
      ? `calls ${shortRate(card.out)}`
      : shortRate(card.rate) + (card.p95 === null && !card.long ? '' : ` · ${latencyText(card)}`);
  // The card does not have space for all values of a slow service. The values that cause its color are the most important.
  const shown = slow > 0 && failing > 1 && !group ? latencyText(card) : left;
  const withErrors = !group && card.failed > 0 && (!slow || failing > 1);
  const shadow = group
    ? `0 4px 0 -1px ${planeColor(theme)}, 0 4px 0 0 ${border ?? theme.colors.border.strong}`
    : undefined;
  const problems = [
    card.failing ? `${card.failing} with errors` : '',
    card.slow ? `${card.slow} slow` : '',
    origin ? originText(origin, group) : '',
  ].filter(Boolean);
  const label = group
    ? [`Open ${card.title}`, card.place, left, ...problems]
    : [
        card.title,
        card.place,
        left,
        `errors ${shareText(card)}`,
        slow ? `${slowerText(card.change)} slower` : '',
        ...problems,
      ];
  const icon = PROBLEM_ICON[card.level];
  return (
    <button
      type="button"
      className={cx(
        s.card,
        group && s.group,
        quiet && !border && s.quiet,
        border && s.problem,
        card.marks.context && s.context,
        dim && s.dim,
        found && s.found,
        focused && s.focused,
        selected && s.selected
      )}
      style={{ ...(border ? { borderColor: border } : {}), boxShadow: shadow }}
      data-group={group ? card.id : undefined}
      aria-label={label.filter(Boolean).join(', ')}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} className={s.handle} />
      <Handle type="source" position={Position.Right} isConnectable={false} className={s.handle} />
      {origin && (
        <span className={cx(s.origin, far && s.originFar)} style={{ background: problemFill(theme, card.level) }}>
          {originText(origin, group)}
        </span>
      )}
      {!far && (
        <span className={s.logo} style={{ color: focused ? theme.colors.primary.text : theme.colors.text.secondary }}>
          <Logo
            name={focused ? undefined : logo}
            icon={focused ? 'crosshair' : iconOf(card)}
            size={logo && !focused ? 20 : 16}
          />
        </span>
      )}
      {far ? (
        <span className={s.farText}>
          <span className={s.far}>{card.title}</span>
          {card.place && <span className={cx(s.place, s.placeFar)}>{card.place}</span>}
        </span>
      ) : (
        <span className={s.text}>
          <span className={s.title}>
            <MiddleText text={card.title} />
            {card.change?.isNew && <span className={s.new}>new</span>}
            <span className={s.badges}>
              <Badges card={card} far={false} />
            </span>
          </span>
          {card.place && (
            <span className={s.place}>
              <MiddleText text={card.place} />
            </span>
          )}
          <span className={s.values}>
            <span className={s.left}>{shown}</span>
            {slow > 0 && (
              <strong className={s.slower} style={{ color: problemText(theme, slow) }}>
                <Icon name="arrow-up" size="xs" />
                {slowerText(card.change)}
              </strong>
            )}
            <span className={s.right}>
              {group && card.slow > 0 && (
                <span style={{ color: problemText(theme, card.level) }}>
                  <Icon name="clock-nine" size="xs" /> {card.slow}
                </span>
              )}
              {group && card.failing > 0 && (
                <span style={{ color: problemText(theme, card.level) }}>
                  <Icon name={icon ?? 'exclamation-triangle'} size="xs" /> {card.failing}
                </span>
              )}
              {withErrors && (
                <span className={cx(card.change?.errors && s.strong)} style={{ color: problemText(theme, failing) }}>
                  {card.change?.errors && <Icon name="arrow-up" size="xs" />}
                  {shareText(card)}
                </span>
              )}
              {!group && icon && <Icon name={icon} size="sm" style={{ color: border }} />}
            </span>
          </span>
        </span>
      )}
      {far && (
        <span className={s.farIcons}>
          {icon && <Icon name={icon} size="lg" style={{ color: border }} />}
          <Badges card={card} far />
        </span>
      )}
    </button>
  );
});

export interface PlaneProps extends Record<string, unknown> {
  id: string;
  title: string;
  /** The outer group. Its own title can be outside of the visible part of the map. */
  parent?: string;
  logo?: string;
  label: string;
  size: number;
  nested: boolean;
  /** The number of groups around this group. */
  depth: number;
  onToggle: () => void;
}

export const Plane = memo(function Plane({ data }: NodeProps) {
  const p = data as PlaneProps;
  const s = useStyles2(styles);
  const theme = useTheme2();
  return <div className={s.plane} style={p.nested ? { background: outerPlaneColor(theme, p.depth) } : undefined} />;
});

export const PlaneTitle = memo(function PlaneTitle({ data }: NodeProps) {
  const p = data as PlaneProps;
  const s = useStyles2(styles);
  const theme = useTheme2();
  const far = useViewportStore(isFar);
  const many = p.size > 1;
  return (
    <button
      type="button"
      className={cx(s.header, far && s.headerFar, 'nopan')}
      style={p.nested ? { background: outerPlaneColor(theme, p.depth) } : undefined}
      disabled={!many}
      data-group={p.id}
      onClick={p.onToggle}
      title={p.label || undefined}
      aria-label={many ? `Close ${p.title}` : p.title}
    >
      {many && <Icon name="angle-down" size="sm" />}
      {p.logo && <Logo name={p.logo} icon="layer-group" size={14} />}
      <span className={s.planeTitle}>
        {p.parent && <span className={s.count}>{p.parent} / </span>}
        {p.title}
      </span>
      {many && <span className={s.count}>{p.size}</span>}
    </button>
  );
});

export interface LineProps extends Record<string, unknown> {
  edge: EdgeData;
  points: Array<[number, number]>;
  width: number;
  limits: Limits;
  active: boolean;
  selected: boolean;
  dim: boolean;
}

/** The middle of the longest horizontal part of the line. Below a vertical part, the mark would cover the cards. */
function middle(points: Array<[number, number]>): { at: [number, number]; length: number } {
  let length = 0;
  let at: [number, number] = points[0];
  for (let k = 1; k < points.length; k++) {
    const [a, b] = [points[k - 1], points[k]];
    if (Math.abs(b[0] - a[0]) > length) {
      length = Math.abs(b[0] - a[0]);
      at = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
  }
  return { at, length };
}

export const Line = memo(function Line({ data }: EdgeProps) {
  const { edge, points, width, limits, active, selected, dim } = data as LineProps;
  const far = useViewportStore(isFar);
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
  const slow = slowLevel(edge, limits) > 0;
  const mark = edge.change?.errors
    ? `▲ ${shareText(edge)}`
    : slow
      ? `▲ ${slowerText(edge.change)}`
      : edge.change?.isNew
        ? 'new'
        : '';
  const markWidth = 10 + 6 * mark.length;
  const {
    at: [mx, my],
    length: space,
  } = middle(points);
  // At a small zoom, the text is too small to read.
  const marked = mark && !far && space >= markWidth + 24;
  return (
    <g opacity={dim ? 0.12 : 1}>
      {selected && (
        <path d={d} fill="none" stroke={theme.colors.primary.main} strokeOpacity={0.45} strokeWidth={w + 8} />
      )}
      <path d={d} fill="none" stroke={color} strokeWidth={w} strokeDasharray={edge.level === 2 ? '7 4' : undefined} />
      <path
        d={`M${x2},${y2}L${x2 - ux * size - uy * half},${y2 - uy * size + ux * half}L${x2 - ux * size + uy * half},${y2 - uy * size - ux * half}Z`}
        fill={color}
      />
      <path d={d} fill="none" stroke="transparent" strokeWidth={12} style={{ cursor: 'pointer' }} />
      {marked && (
        <g transform={`translate(${mx},${my})`}>
          <rect
            x={-markWidth / 2}
            y={-8}
            width={markWidth}
            height={16}
            rx={3}
            fill={planeColor(theme)}
            stroke={color}
          />
          <text textAnchor="middle" y={3.5} fontSize={11} fontWeight={500} fill={theme.colors.text.primary}>
            {mark}
          </text>
        </g>
      )}
    </g>
  );
});

const styles = (theme: GrafanaTheme2) => ({
  card: css({
    position: 'relative',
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
  problem: css({ borderWidth: 2, padding: '0 9px' }),
  context: css({ opacity: 0.55 }),
  // Grafana removes the outline of a button that has the focus of the browser.
  focused: css({ '&&, &&:focus': { outline: `2px solid ${theme.colors.primary.border}`, outlineOffset: 3 } }),
  // The colour of the border shows the severity, so the selection has its own outline and background.
  selected: css({
    '&&, &&:focus': { outline: `3px solid ${theme.colors.primary.main}`, outlineOffset: 2 },
    backgroundImage: `linear-gradient(${theme.colors.primary.transparent}, ${theme.colors.primary.transparent})`,
  }),
  middle: css({ display: 'flex', flex: 1, minWidth: 0, whiteSpace: 'pre' }),
  head: css({ overflow: 'hidden', textOverflow: 'ellipsis' }),
  tail: css({ flexShrink: 0 }),
  badges: css({ display: 'inline-flex', flexShrink: 0, gap: 3, color: theme.colors.text.secondary }),
  origin: css({
    position: 'absolute',
    top: -11,
    left: 8,
    padding: '0 6px',
    borderRadius: 3,
    fontSize: 10,
    fontWeight: 600,
    lineHeight: '16px',
    whiteSpace: 'nowrap',
    color: '#fff',
  }),
  originFar: css({ top: -22, fontSize: 18, lineHeight: '26px' }),
  place: css({
    display: 'flex',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 12,
    color: theme.colors.text.secondary,
  }),
  placeFar: css({ display: 'block', fontSize: 15, lineHeight: '18px' }),
  farText: css({ flex: 1, minWidth: 0 }),
  far: css({
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    fontSize: 18,
    fontWeight: 500,
    lineHeight: '20px',
  }),
  farIcons: css({ display: 'inline-flex', flexShrink: 0, gap: 4 }),
  handle: css({ opacity: 0, pointerEvents: 'none', minWidth: 0, minHeight: 0, width: 1, height: 1, border: 0 }),
  logo: css({ display: 'inline-flex', flexShrink: 0 }),
  text: css({ flex: 1, minWidth: 0, lineHeight: 1.3 }),
  title: css({ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 500 }),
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
    gap: 4,
    fontSize: 12,
    color: theme.colors.text.secondary,
    whiteSpace: 'nowrap',
  }),
  left: css({ overflow: 'hidden', textOverflow: 'ellipsis' }),
  slower: css({ flexShrink: 0 }),
  right: css({
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    gap: 4,
    marginLeft: 'auto',
    paddingLeft: 4,
  }),
  strong: css({ fontWeight: 600 }),
  // The lines of the calls look like borders, so a group does not have a border.
  plane: css({ width: '100%', height: '100%', borderRadius: 6, background: planeColor(theme) }),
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
  headerFar: css({ fontSize: 18, lineHeight: '22px' }),
  planeTitle: css({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  count: css({ fontWeight: 400, marginLeft: 4 }),
});
