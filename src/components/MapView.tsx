import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, LoadingPlaceholder, useStyles2, useTheme2 } from '@grafana/ui';
import { ControlButton, Controls, Edge, Node, ReactFlow, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { LayoutEngine, layoutKey } from '../layout';
import { Limits } from '../model/graph';
import { matches } from '../model/scope';
import { Direction, EdgeData, Layout, Selection, ServiceGraph, VisibleGraph } from '../types';
import { Card, CardProps, Line, LineProps, Plane, PlaneProps, PlaneTitle } from './Elements';
import { Hover, Tip } from './Tip';

const nodeTypes = { card: Card, plane: Plane, title: PlaneTitle };
const edgeTypes = { line: Line };
// Below this zoom, the text is too small to read.
const MIN_FIT_ZOOM = 0.65;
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
  /** The group that the user opened or closed. */
  anchor?: string;
  search: string;
  selected?: Selection;
  limits: Limits;
  width: number;
  height: number;
  handle: React.Ref<MapHandle>;
  onToggle: (id: string, open: boolean) => void;
  onSelect: (selection: Selection) => void;
  onError: (message: string) => void;
}

export function MapView(props: Props) {
  const {
    id: mapId,
    graph,
    visible,
    direction,
    fitKey,
    anchor,
    search,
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
  const last = useRef<{ layout: Layout; fitKey: string }>(undefined);
  const found = useRef(-1);
  const size = useRef({ width, height });
  /** True after the user moved or zoomed the map. */
  const moved = useRef(false);
  const [placed, setPlaced] = useState<{ layout: Layout; visible: VisibleGraph; graph: ServiceGraph }>();
  const [pointer, setHover] = useState<Hover>();

  useEffect(() => {
    engine.current = new LayoutEngine();
    return () => engine.current?.stop();
  }, []);
  useEffect(() => {
    size.current = { width, height };
  }, [width, height]);

  /** Shows the complete map. When the map is too large for the panel, shows the group. */
  const fit = useCallback(
    (l: Layout, id?: string) => {
      const { width: w, height: h } = size.current;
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
      const zoom = Math.max(MIN_FIT_ZOOM, Math.min(1, (w - 16) / mapW, (h - 16) / mapH));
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

  useEffect(() => {
    if (last.current?.layout.key === layoutKey(visible, direction)) {
      if (last.current.fitKey !== fitKey) {
        last.current.fitKey = fitKey;
        fit(last.current.layout, anchor);
      }
      setPlaced({ layout: last.current.layout, visible, graph });
      return;
    }
    let current = true;
    engine.current!.run(graph, visible, direction).then(
      (layout) => {
        if (current) {
          const move = last.current?.fitKey !== fitKey;
          last.current = { layout, fitKey };
          setPlaced({ layout, visible, graph });
          onError('');
          if (move) {
            fit(layout, anchor);
          }
        }
      },
      (e) => current && onError(`The layout failed: ${e?.message ?? e}`)
    );
    return () => {
      current = false;
    };
    // The anchor belongs to the fitKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, visible, direction, fitKey, fit, onError]);

  // After a change of the size, the map shows all services again, except when the user selected another part.
  useEffect(() => {
    if (last.current && !moved.current) {
      fit(last.current.layout);
    }
  }, [width, height, fit]);

  // The group button does not exist after a click. The keyboard focus moves to the title or the card of the same group.
  useEffect(() => {
    if (anchor && placed && document.activeElement === document.body) {
      container.current
        ?.querySelector<HTMLElement>(`[data-group=${JSON.stringify(anchor)}]`)
        ?.focus({ preventScroll: true });
    }
  }, [anchor, placed]);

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
        flow.setCenter(box.x + box.w / 2, box.y + box.h / 2, { zoom: Math.max(zoom, MIN_FIT_ZOOM), duration: 250 });
      }
    },
    [flow]
  );
  // A service in a closed group is in the card of the group.
  const selectedId = selected && 'service' in selected ? selected.service : undefined;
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
    const wanted = hits && new Set(hits);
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
    const planes = [...placed.visible.open]
      .filter(([id]) => boxes.has(id))
      .flatMap(([id, count]): Node[] => {
        const g = placed.graph.groups.get(id)!;
        const data: PlaneProps = {
          id,
          title: g.title,
          label: g.label,
          size: count,
          nested: !!g.groups.length,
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
          dim: hoveredCard ? !near.has(card.id) : !!wanted && !wanted.has(card.id),
          selected: card.id === selectedCard,
          found: !!wanted?.has(card.id),
        };
        return { ...common(card.id), type: 'card', data, zIndex: 10 };
      });
    return [...planes, ...cards];
  }, [placed, hoveredCard, hits, selectedCard, onToggle]);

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
        const active = hovered || isSelected(edge);
        const data: LineProps = {
          edge,
          points: placed.layout.routes.get(edge.id)!,
          // The width shows the throughput on a logarithmic scale.
          width: 1 + Math.log10(1 + (99 * (edge.rate ?? 0)) / highest),
          active,
          dim: !active && (!!hover || !!hits),
        };
        return {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          type: 'line',
          data,
          zIndex: active ? 5 : edge.level,
          selectable: false,
          focusable: false,
        };
      });
  }, [placed, hover, hits, isSelected]);

  const at = (e: React.MouseEvent) => {
    const r = container.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const empty = placed && !placed.visible.cards.size;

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
    >
      {!placed && <LoadingPlaceholder text="Loading the service map" className={s.center} />}
      {empty && <div className={s.center}>No calls between services in the time range and the filters.</div>}
      <ReactFlow
        id={mapId}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        className={theme.isDark ? 'dark' : 'light'}
        style={{ background: 'transparent' }}
        minZoom={0.1}
        maxZoom={1.5}
        zoomOnScroll={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        nodesDraggable={false}
        nodesConnectable={false}
        onlyRenderVisibleElements={nodes.length + edges.length > MANY_ELEMENTS}
        onNodeClick={(_, n) => {
          if (n.type === 'card') {
            const { card } = n.data as CardProps;
            setHover(undefined);
            if (card.kind === 'group') {
              onToggle(card.id, true);
            } else {
              onSelect({ service: card.id });
            }
          }
        }}
        onEdgeClick={(_, e) => {
          // The line between two closed groups can be one relation. The relation exists also after the groups open.
          const { calls } = (e.data as LineProps).edge;
          const { source, target } = calls.length === 1 ? calls[0] : e;
          onSelect({ source, target });
        }}
        onMoveEnd={(event) => (moved.current = moved.current || !!event)}
        onNodeMouseEnter={(e, n) => n.type === 'card' && setHover({ card: n.id, ...at(e) })}
        onNodeMouseLeave={() => setHover(undefined)}
        onEdgeMouseEnter={(e, x) => setHover({ edge: x.id, ...at(e) })}
        onEdgeMouseLeave={() => setHover(undefined)}
      >
        <Controls showInteractive={false} showFitView={false}>
          <ControlButton
            title="Show the complete map"
            aria-label="Show the complete map"
            onClick={() => last.current && fit(last.current.layout)}
          >
            <Icon name="expand-arrows" />
          </ControlButton>
        </Controls>
      </ReactFlow>
      {hover && placed && <Tip hover={hover} visible={placed.visible} limits={limits} width={width} height={height} />}
    </div>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  map: css({
    position: 'relative',
    overflow: 'hidden',
    '.react-flow__controls-button': {
      background: theme.colors.background.secondary,
      borderColor: theme.colors.border.weak,
      color: theme.colors.text.primary,
    },
  }),
  center: css({
    position: 'absolute',
    inset: 0,
    display: 'grid',
    placeItems: 'center',
    margin: 0,
    color: theme.colors.text.secondary,
  }),
});
