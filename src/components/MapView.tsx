import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Icon, LoadingPlaceholder, useStyles2, useTheme2 } from '@grafana/ui';
import {
  ControlButton,
  Controls,
  Edge,
  MiniMap,
  Node,
  Position,
  ReactFlow,
  ViewportStore,
  useReactFlow,
  useViewportStore,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { LayoutEngine, layoutKey, LOOSE } from '../layout';
import { Limits, shownAs } from '../model/graph';
import { Logos } from '../model/logos';
import { labelTitles } from '../model/names';
import { matches } from '../model/scope';
import { Direction, EdgeData, Layout, Selection, ServiceGraph, VisibleGraph } from '../types';
import { Card, CardProps, Line, LineProps, Plane, PlaneProps, PlaneTitle } from './Elements';
import { Legend } from './Legend';
import { LooseTitle } from './LooseTitle';
import { problemColor } from './theme';
import { Hover, Tip } from './Tip';

/**
 * Without these positions, React Flow measures the ends of the lines in the page after each refresh. A browser does not
 * measure in a tab in the background, so the lines would be missing. The lines have their own routes from the layout, so
 * the positions do not matter.
 */
const HANDLES: Node['handles'] = [
  { type: 'target', position: Position.Left, x: 0, y: 0 },
  { type: 'source', position: Position.Right, x: 0, y: 0 },
];
/** About half a second. */
const MAX_FRAMES = 30;
const nodeTypes = { card: Card, plane: Plane, title: PlaneTitle, loose: LooseTitle };
const edgeTypes = { line: Line };
// Below this zoom, also the large names of the cards are too small to read. The overview map shows the other cards.
const MIN_FIT_ZOOM = 0.4;
/** The zoom for a card that the search or the side panel selects. */
const READ_ZOOM = 0.65;
const MIN_OVERVIEW_WIDTH = 560;
/** The row below the map contains the buttons, the text about the values, and the overview map. */
const STATUS_HEIGHT = 36;
const CONTROLS_WIDTH = 116;
const OVERVIEW_WIDTH = 160;
// Above this number of elements, React Flow draws only the visible part of the map.
const MANY_ELEMENTS = 400;

export interface MapHandle {
  /** Moves the map to the next service that matches the search. */
  findNext: () => void;
}

interface Props {
  /** Two maps on one page need different element IDs. */
  id: string;
  graph: ServiceGraph;
  visible: VisibleGraph;
  direction: Direction;
  /** The map shows all services again when this key changes. New values of the same services do not move the map. */
  fitKey: string;
  /** The automatic direction is selected again when this key changes. A group that opens does not change it. */
  topic: string;
  /** True while the panel searches the services of the focus. The map is then not complete. */
  searching: boolean;
  /** The group that the user opened or closed. */
  anchor?: string;
  /** The services in the focus. */
  focused: string[];
  logos: Logos;
  causeLabels: boolean;
  /** The text about the number of services and the time of the values. */
  status: string;
  /** The name of a service in the focus that is not on the map. */
  missing?: string;
  /** Removes the search, the filters, and the focus. It is undefined without them. */
  onReset?: () => void;
  search: string;
  /** The map contains only the matches of the search and their neighbours, so the search does not dim a card. */
  searchOnly: boolean;
  selected?: Selection;
  limits: Limits;
  width: number;
  height: number;
  handle: React.Ref<MapHandle>;
  onToggle: (id: string, open: boolean) => void;
  onSelect: (selection: Selection | undefined) => void;
  onError: (message: string) => void;
}

export function MapView(props: Props) {
  const {
    id: mapId,
    graph,
    visible,
    direction,
    fitKey,
    topic,
    searching,
    anchor,
    focused,
    logos,
    causeLabels,
    status,
    missing,
    onReset,
    search,
    searchOnly,
    selected,
    limits,
    width,
    height,
    handle,
    onToggle,
    onSelect,
    onError,
  } = props;
  const s = useStyles2(styles);
  const theme = useTheme2();
  const flow = useReactFlow();
  const container = useRef<HTMLDivElement>(null);
  const engine = useRef<LayoutEngine>(undefined);
  const last = useRef<{ layout: Layout; fitKey: string; topic: string; final: boolean }>(undefined);
  const found = useRef(-1);
  const size = useRef({ width, height });
  /** True after the user moved or zoomed the map. */
  const moved = useRef(false);
  const [placed, setPlaced] = useState<{ layout: Layout; visible: VisibleGraph; graph: ServiceGraph }>();
  const [pointer, setHover] = useState<Hover>();
  const [legend, setLegend] = useState(false);
  const [hint, setHint] = useState(false);
  const hintTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The position of the pointer at the last click. A card that moves below the pointer does not show its tooltip. */
  const clicked = useRef<{ x: number; y: number }>(undefined);

  useEffect(() => {
    engine.current = new LayoutEngine();
    return () => engine.current?.stop();
  }, []);
  useEffect(() => {
    size.current = { width, height };
  }, [width, height]);
  useEffect(() => () => clearTimeout(hintTimer.current), []);

  /** Shows the complete map. When the map is too large for the panel, shows the part around the card. */
  const fit = useCallback(
    (l: Layout, id?: string, minZoom = MIN_FIT_ZOOM) => {
      const w = size.current.width;
      const h = size.current.height - STATUS_HEIGHT;
      moved.current = false;
      const boxes = [...l.boxes.values()];
      const lines = [...l.routes.values()].flat();
      if (!boxes.length || !w || !h) {
        return;
      }
      const low = (a: number, b: number) => Math.min(a, b);
      const high = (a: number, b: number) => Math.max(a, b);
      const x0 = [...boxes.map((b) => b.x), ...lines.map((p) => p[0])].reduce(low);
      const y0 = [...boxes.map((b) => b.y), ...lines.map((p) => p[1])].reduce(low);
      const mapW = [...boxes.map((b) => b.x + b.w), ...lines.map((p) => p[0])].reduce(high) - x0;
      const mapH = [...boxes.map((b) => b.y + b.h), ...lines.map((p) => p[1])].reduce(high) - y0;
      const zoom = Math.max(minZoom, Math.min(1, (w - 16) / mapW, (h - 16) / mapH));
      const group = id ? l.boxes.get(id) : undefined;
      const place = (room: number, start: number, length: number, center?: number) => {
        if (length * zoom <= room - 16) {
          return (room - length * zoom) / 2 - start * zoom;
        }
        const wanted = center === undefined ? 8 - start * zoom : room / 2 - center * zoom;
        return Math.min(8 - start * zoom, Math.max(room - 8 - (start + length) * zoom, wanted));
      };
      flow.setViewport(
        {
          zoom,
          x: place(w, x0, mapW, group && group.x + group.w / 2),
          y: place(h, y0, mapH, group && group.y + group.h / 2),
        },
        { duration: 250 }
      );
    },
    [flow]
  );

  /** Shows an open group in a readable size. */
  const fitGroup = useCallback(
    (l: Layout, id: string) => {
      const box = l.boxes.get(id);
      const { width: w, height: h } = size.current;
      if (!box) {
        fit(l);
        return;
      }
      // The user selected this part of the map, so a change of the size does not show the complete map again.
      moved.current = true;
      // The calls of the group to its neighbours are in the space around it.
      const zoom = Math.max(READ_ZOOM, Math.min(1, (w - 160) / box.w, (h - 80) / box.h));
      flow.setViewport(
        {
          zoom,
          x: box.w * zoom > w - 16 ? 8 - box.x * zoom : w / 2 - (box.x + box.w / 2) * zoom,
          y: box.h * zoom > h - 16 ? 8 - box.y * zoom : h / 2 - (box.y + box.h / 2) * zoom,
        },
        { duration: 250 }
      );
    },
    [flow, fit]
  );
  const show = useCallback(
    (l: Layout, v: VisibleGraph, id?: string) => {
      // A closed group stays in the complete map. An open group or its only service is large enough to read.
      if (id && v.cards.get(id)?.kind !== 'group') {
        fitGroup(l, id);
        return;
      }
      const problem = [...v.cards.values()].filter((c) => c.marks.origin).sort((a, b) => b.level - a.level)[0];
      fit(l, id ?? problem?.id);
    },
    [fit, fitGroup]
  );

  const selectedId = selected && 'service' in selected ? selected.service : undefined;
  useEffect(() => {
    // The only outer group does not have a box. Then the map shows the service that the user selected.
    const target = anchor && (shownAs(graph, visible, anchor) ?? (selectedId && visible.cards.get(selectedId)?.id));
    const same = last.current?.topic === topic && (last.current.final || searching);
    if (last.current?.layout.key === layoutKey(visible, direction) && (same || direction !== 'auto')) {
      if (last.current.fitKey !== fitKey) {
        last.current.fitKey = fitKey;
        show(last.current.layout, visible, target);
      }
      setPlaced({ layout: last.current.layout, visible, graph });
      return;
    }
    let current = true;
    engine.current!.run(graph, visible, direction, size.current, topic, !searching).then(
      (layout) => {
        if (current) {
          const move = last.current?.fitKey !== fitKey;
          last.current = { layout, fitKey, topic, final: !searching || (same && last.current!.final) };
          setPlaced({ layout, visible, graph });
          onError('');
          if (move) {
            show(layout, visible, target);
          }
        }
      },
      (e) => current && onError(`The layout failed: ${e?.message ?? e}`)
    );
    return () => {
      current = false;
    };
    // The anchor and the selection belong to the fitKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, visible, direction, fitKey, topic, searching, show, onError]);

  // After a change of the size, the map shows all services again, except when the user selected another part.
  useEffect(() => {
    if (last.current && !moved.current) {
      fit(last.current.layout);
    }
  }, [width, height, fit]);

  // The group button does not exist after a click. The keyboard focus moves to the title or the card of the same group.
  const focusKey = useRef(fitKey);
  useEffect(() => {
    if (!anchor || !placed || focusKey.current === fitKey) {
      return;
    }
    let frame = 0;
    let tries = 0;
    // React Flow replaces the old button some frames later, and it hides a new element until it knows the size.
    const move = () => {
      const lost = document.activeElement === document.body;
      const target = container.current?.querySelector<HTMLElement>(`[data-group=${JSON.stringify(anchor)}]`);
      if (lost) {
        target?.focus({ preventScroll: true });
      }
      const active = document.activeElement;
      const isDone = lost ? active === target : active !== target;
      if (!isDone && ++tries < MAX_FRAMES) {
        frame = requestAnimationFrame(move);
      } else if (isDone || lost) {
        focusKey.current = fitKey;
      }
    };
    move();
    return () => cancelAnimationFrame(frame);
  }, [anchor, placed, fitKey]);

  const center = useCallback(
    (id: string, always: boolean) => {
      const box = last.current?.layout.boxes.get(id);
      const { x, y, zoom } = flow.getViewport();
      if (!box) {
        return;
      }
      const left = box.x * zoom + x;
      const top = box.y * zoom + y;
      const inside =
        left >= 0 && top >= 0 && left + box.w * zoom <= size.current.width && top + box.h * zoom <= size.current.height;
      if (always || !inside) {
        flow.setCenter(box.x + box.w / 2, box.y + box.h / 2, { zoom: Math.max(zoom, READ_ZOOM), duration: 250 });
      }
    },
    [flow]
  );
  // A service in a closed group is in the card of the group.
  const selectedCard =
    selectedId && placed ? [...placed.visible.cards.values()].find((c) => c.ids.includes(selectedId))?.id : undefined;
  useEffect(() => {
    if (selectedCard) {
      center(selectedCard, false);
    }
  }, [selectedCard, width, center]);

  const hits = useMemo(
    () =>
      placed && search.trim()
        ? [...placed.visible.cards.values()].filter((c) => matches(c.names, search)).map((c) => c.id)
        : undefined,
    [placed, search]
  );
  useEffect(() => {
    found.current = -1;
  }, [search]);
  useImperativeHandle(
    handle,
    () => ({
      findNext: () => {
        if (hits?.length) {
          found.current = (found.current + 1) % hits.length;
          center(hits[found.current], true);
        }
      },
    }),
    [hits, center]
  );

  const isSelected = useCallback(
    (e: EdgeData) =>
      !!selected &&
      'source' in selected &&
      [e, ...e.calls].some((c) => c.source === selected.source && c.target === selected.target),
    [selected]
  );

  // A card that disappears does not send an event for the end of the hover.
  const hover =
    pointer &&
    placed &&
    (pointer.card ? placed.visible.cards.has(pointer.card) : placed.layout.routes.has(pointer.edge ?? ''))
      ? pointer
      : undefined;
  const hoveredCard = hover?.card;
  const nodes = useMemo<Node[]>(() => {
    if (!placed) {
      return [];
    }
    const { boxes } = placed.layout;
    const near = new Set<string>();
    if (hoveredCard) {
      near.add(hoveredCard);
      placed.visible.edges
        .filter((e) => e.source === hoveredCard || e.target === hoveredCard)
        .forEach((e) => near.add(e.source).add(e.target));
    }
    const wanted = hits && !searchOnly ? new Set(hits) : undefined;
    const inFocus = new Set(focused);
    const common = (id: string) => {
      const b = boxes.get(id)!;
      return {
        id,
        position: { x: b.x, y: b.y },
        width: b.w,
        height: b.h,
        draggable: false,
        selectable: false,
        focusable: false,
      };
    };
    const titleOfLabel = labelTitles([...placed.graph.groups.values()].map((g) => g.label));
    const planes = [...placed.visible.open]
      .filter(([id]) => boxes.has(id))
      .flatMap(([id, count]): Node[] => {
        const g = placed.graph.groups.get(id)!;
        const data: PlaneProps = {
          id,
          title: g.title,
          parent:
            g.parent && !placed.visible.onlyOuter.includes(g.parent)
              ? placed.graph.groups.get(g.parent)?.title
              : undefined,
          logo: logos.get(id),
          label: g.label && titleOfLabel(g.label),
          size: count,
          nested: !!g.groups.length,
          // The first group with a box has the first shade.
          depth: Math.max(0, g.depth - placed.visible.onlyOuter.length),
          onToggle: () => onToggle(id, false),
        };
        const plane: Node = {
          ...common(id),
          type: 'plane',
          data,
          zIndex: g.depth - 10,
          style: { pointerEvents: 'none' },
        };
        // The title is above the lines, so that a line does not cross the text.
        return [plane, { ...plane, id: `title ${id}`, type: 'title', height: 28, zIndex: 8 }];
      });
    const cards = [...placed.visible.cards.values()]
      .filter((c) => boxes.has(c.id))
      .map((card): Node => {
        const data: CardProps = {
          card,
          logo: logos.get(card.id),
          causeLabel: causeLabels,
          limits,
          focused: card.ids.some((x) => inFocus.has(x)),
          dim: hoveredCard ? !near.has(card.id) : !!wanted && !wanted.has(card.id),
          selected: card.id === selectedCard,
          found: !!wanted?.has(card.id),
        };
        return { ...common(card.id), type: 'card', data, zIndex: 10, handles: HANDLES };
      });
    const title: Node[] = boxes.has(LOOSE)
      ? [{ ...common(LOOSE), type: 'loose', data: {}, style: { pointerEvents: 'none' } }]
      : [];
    return [...planes, ...title, ...cards];
  }, [placed, hoveredCard, hits, searchOnly, selectedCard, focused, logos, causeLabels, limits, onToggle]);

  const edges = useMemo<Edge[]>(() => {
    if (!placed) {
      return [];
    }
    const highest = placed.visible.edges.reduce((max, e) => Math.max(max, e.rate ?? 0), 0.01);
    return placed.visible.edges
      .filter((e) => placed.layout.routes.has(e.id))
      .map((edge): Edge => {
        const hovered =
          edge.id === hover?.edge || (!!hover?.card && (edge.source === hover.card || edge.target === hover.card));
        const chosen = isSelected(edge);
        const active = hovered || chosen;
        const data: LineProps = {
          edge,
          points: placed.layout.routes.get(edge.id)!,
          // The width shows the throughput on a logarithmic scale.
          width: 1 + Math.log10(1 + (99 * (edge.rate ?? 0)) / highest),
          limits,
          active,
          selected: chosen,
          dim: !active && (!!hover || (!!hits && !searchOnly)),
        };
        return {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          type: 'line',
          ariaLabel: `${placed.visible.cards.get(edge.source)?.title} to ${placed.visible.cards.get(edge.target)?.title}`,
          data,
          zIndex: active ? 5 : edge.level,
          selectable: false,
          focusable: false,
        };
      });
  }, [placed, hover, hits, searchOnly, limits, isSelected]);

  const at = (e: React.MouseEvent) => {
    const r = container.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  /** The browser sends events for an element that moves below a pointer that does not move. */
  const pointTo = (e: React.MouseEvent, target: { card?: string; edge?: string }) => {
    const c = clicked.current;
    if (c && Math.hypot(c.x - e.clientX, c.y - e.clientY) < 4) {
      return;
    }
    clicked.current = undefined;
    setHover((old) => (old && old.card === target.card && old.edge === target.edge ? old : { ...target, ...at(e) }));
  };
  const onClick = (e: React.MouseEvent) => {
    clicked.current = { x: e.clientX, y: e.clientY };
    setHover(undefined);
  };
  const empty = placed && !placed.visible.cards.size;
  const large = useViewportStore(
    useCallback(
      (state: ViewportStore) => {
        const boxes = placed ? [...placed.layout.boxes.values()] : [];
        const zoom = state.transform[2];
        return boxes.some((b) => {
          const left = b.x * zoom + state.transform[0];
          const top = b.y * zoom + state.transform[1];
          return left < -8 || top < -8 || left + b.w * zoom > width + 8 || top + b.h * zoom > height + 8;
        });
      },
      [placed, width, height]
    )
  );
  const overview = large && width >= MIN_OVERVIEW_WIDTH;

  return (
    <div
      className={s.map}
      ref={container}
      style={{ width, height }}
      onFocus={(e) => {
        const card = (e.target as HTMLElement).closest<HTMLElement>('.react-flow__node-card')?.dataset.id;
        if (card && e.target.matches(':focus-visible')) {
          center(card, false);
        }
      }}
      onWheel={(e) => {
        if (!e.ctrlKey && !e.metaKey && !(e.target as HTMLElement).closest('.react-flow__minimap')) {
          setHint(true);
          clearTimeout(hintTimer.current);
          hintTimer.current = setTimeout(() => setHint(false), 1200);
        }
      }}
    >
      {!placed && <LoadingPlaceholder text="Loading the service map" className={s.center} />}
      {empty && (
        <div className={cx(s.center, s.empty)}>
          <div>
            <p>
              {missing
                ? `${missing} is not on the map. It does not have calls in the time range, or its callers use another name for it.`
                : onReset
                  ? 'No service matches the filters in the time range.'
                  : 'No calls in the time range.'}
            </p>
            {onReset && (
              <Button variant="secondary" icon="times" onClick={onReset}>
                {missing ? 'Show all services' : 'Remove filters'}
              </Button>
            )}
          </div>
        </div>
      )}
      <ReactFlow
        id={mapId}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        className={theme.isDark ? 'dark' : 'light'}
        style={{ background: 'transparent' }}
        minZoom={0.05}
        maxZoom={1.5}
        zoomOnScroll={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        nodesDraggable={false}
        nodesConnectable={false}
        onlyRenderVisibleElements={nodes.length + edges.length > MANY_ELEMENTS}
        onNodeClick={(e, n) => {
          if (n.type === 'card') {
            const { card } = n.data as CardProps;
            onClick(e);
            if (card.kind === 'group') {
              onToggle(card.id, true);
            } else {
              onSelect({ service: card.id });
            }
          }
        }}
        onEdgeClick={(event, e) => {
          onClick(event);
          // The line between two closed groups can be one relation. The relation exists also after the groups open.
          const { calls } = (e.data as LineProps).edge;
          const { source, target } = calls.length === 1 ? calls[0] : e;
          onSelect({ source, target });
        }}
        onPaneClick={() => onSelect(undefined)}
        onMoveEnd={(event) => (moved.current = moved.current || !!event)}
        onNodeMouseEnter={(e, n) => n.type === 'card' && pointTo(e, { card: n.id })}
        onNodeMouseMove={(e, n) => n.type === 'card' && pointTo(e, { card: n.id })}
        onNodeMouseLeave={() => setHover(undefined)}
        onEdgeMouseEnter={(e, x) => pointTo(e, { edge: x.id })}
        onEdgeMouseMove={(e, x) => pointTo(e, { edge: x.id })}
        onEdgeMouseLeave={() => setHover(undefined)}
      >
        <Controls
          orientation="horizontal"
          showInteractive={false}
          showFitView={false}
          style={{ margin: '0 0 5px 8px' }}
        >
          <ControlButton
            title="Show the complete map"
            aria-label="Show the complete map"
            onClick={() => last.current && fit(last.current.layout, undefined, 0)}
          >
            <Icon name="expand-arrows" />
          </ControlButton>
          <ControlButton
            title="Legend"
            aria-label="Legend"
            aria-expanded={legend}
            onClick={() => setLegend((open) => !open)}
          >
            <Icon name="question-circle" />
          </ControlButton>
        </Controls>
        {overview && (
          <MiniMap
            pannable
            zoomable
            ariaLabel="Overview of the map"
            onClick={(_, { x, y }) => {
              moved.current = true;
              flow.setCenter(x, y, { zoom: flow.getZoom(), duration: 250 });
            }}
            style={{ width: OVERVIEW_WIDTH, height: 110 }}
            bgColor={theme.colors.background.secondary}
            maskColor={theme.isDark ? 'rgba(0, 0, 0, 0.5)' : 'rgba(0, 0, 0, 0.12)'}
            nodeStrokeWidth={0}
            nodeColor={(n) =>
              n.type === 'card'
                ? (problemColor(theme, (n.data as CardProps).card.level) ?? theme.colors.text.disabled)
                : 'transparent'
            }
          />
        )}
      </ReactFlow>
      {!empty && (
        <div
          className={s.status}
          style={{ maxWidth: width - CONTROLS_WIDTH - (overview ? OVERVIEW_WIDTH + 28 : 76) }}
          title={status}
        >
          {status}
        </div>
      )}
      {hint && <div className={s.hint}>Hold Ctrl and scroll to zoom. Drag to move the map.</div>}
      {legend && <Legend limits={limits} onClose={() => setLegend(false)} />}
      {hover && placed && (
        <Tip
          hover={hover}
          visible={placed.visible}
          graph={placed.graph}
          limits={limits}
          width={width}
          height={height}
        />
      )}
    </div>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  map: css({
    position: 'relative',
    overflow: 'hidden',
    '.react-flow__minimap': { cursor: 'pointer' },
    '.react-flow__controls-button': {
      background: theme.colors.background.secondary,
      borderColor: theme.colors.border.weak,
      color: theme.colors.text.primary,
    },
  }),
  status: css({
    position: 'absolute',
    left: CONTROLS_WIDTH,
    bottom: 7,
    zIndex: 5,
    padding: '2px 8px',
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.primary,
    fontSize: 12,
    color: theme.colors.text.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  hint: css({
    position: 'absolute',
    inset: 'auto 0 48px 0',
    zIndex: 20,
    width: 'fit-content',
    margin: '0 auto',
    padding: '6px 12px',
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.elevated,
    boxShadow: theme.shadows.z3,
    pointerEvents: 'none',
  }),
  empty: css({ zIndex: 6, textAlign: 'center' }),
  center: css({
    position: 'absolute',
    inset: 0,
    display: 'grid',
    placeItems: 'center',
    margin: 0,
    color: theme.colors.text.secondary,
  }),
});
