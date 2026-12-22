import ELK, { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api';
import { GAP, gridOf, gridWidth, Item } from './model/placement';
import { Box, CardData, Direction, Layout, ServiceGraph, VisibleGraph } from './types';

export const CARD = { w: 212, h: 48 };
/** The height of the line with the group of the card. */
const PLACE = 16;
const PADDING = { top: 40, side: 12 };
/** The ID of the title above the cards without a line. */
export const LOOSE = 'loose';
const LOOSE_TITLE = 40;
const worker = new URL('elkjs/lib/elk-worker.min.js', import.meta.url).toString();
const OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.json.shapeCoords': 'ROOT',
  'elk.json.edgeCoords': 'ROOT',
  'elk.layered.nodePlacement.strategy': 'LINEAR_SEGMENTS',
  'elk.layered.considerModelOrder.strategy': 'PREFER_NODES',
  'elk.spacing.nodeNode': `${GAP}`,
  'elk.spacing.edgeNode': '12',
  'elk.spacing.edgeEdge': '7',
  'elk.layered.spacing.nodeNodeBetweenLayers': '26',
  'elk.layered.spacing.edgeNodeBetweenLayers': '12',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '7',
};

export const layoutKey = (visible: VisibleGraph, direction: Direction) =>
  JSON.stringify([
    direction,
    [...visible.cards.keys()].sort(),
    [...visible.open.keys()].sort(),
    visible.edges.map((e) => e.id).sort(),
    [...visible.first].sort(),
  ]);

/** A large map needs seconds for one layout, so it does not try both directions. */
const MANY_EDGES = 300;

/** Each panel has its own engine, because a new layout stops the layout that still runs. */
export class LayoutEngine {
  private elk?: InstanceType<typeof ELK>;
  private running?: { key: string; result: Promise<Layout> };
  /** The direction that the engine selected for this panel. */
  private direction?: 'LR' | 'TB';

  stop() {
    this.elk?.terminateWorker();
    this.elk = undefined;
    this.running = undefined;
  }

  /** The size of the panel decides the automatic direction. */
  run(
    graph: ServiceGraph,
    visible: VisibleGraph,
    direction: Direction,
    size: { width: number; height: number }
  ): Promise<Layout> {
    const key = layoutKey(visible, direction);
    if (this.running?.key === key) {
      return this.running.result;
    }
    if (this.running) {
      this.stop();
    }
    const elk = (this.elk = this.elk ?? new ELK({ workerUrl: worker }));
    const result = this.layout(elk, graph, visible, direction, size).finally(() => {
      if (this.running?.result === result) {
        this.running = undefined;
      }
    });
    this.running = { key, result };
    return result;
  }

  private async layout(
    elk: InstanceType<typeof ELK>,
    graph: ServiceGraph,
    visible: VisibleGraph,
    direction: Direction,
    size: { width: number; height: number }
  ): Promise<Layout> {
    if (direction !== 'auto') {
      return layout(elk, graph, visible, direction);
    }
    const key = layoutKey(visible, direction);
    if (this.direction) {
      return { ...(await layout(elk, graph, visible, this.direction)), key };
    }
    // The direction stays the same after this, because the user would not find a service again after a change.
    const choices = await Promise.all([
      layout(elk, graph, visible, 'LR'),
      ...(visible.edges.length > MANY_EDGES ? [] : [layout(elk, graph, visible, 'TB')]),
    ]);
    const zoom = ({ boxes }: Layout) => {
      const all = [...boxes.values()];
      const width = Math.max(1, ...all.map((b) => b.x + b.w));
      const height = Math.max(1, ...all.map((b) => b.y + b.h));
      return Math.min(1, size.width / width, size.height / height);
    };
    const down = choices.length > 1 && zoom(choices[1]) > zoom(choices[0]);
    this.direction = down ? 'TB' : 'LR';
    return { ...choices[down ? 1 : 0], key };
  }
}

async function layout(
  elk: InstanceType<typeof ELK>,
  graph: ServiceGraph,
  visible: VisibleGraph,
  direction: 'LR' | 'TB'
): Promise<Layout> {
  const loose = new Set(visible.loose);
  const column = new Map([
    ...visible.first.map((id) => [id, 'FIRST']),
    ...visible.last.map((id) => [id, 'LAST']),
  ] as Array<[string, string]>);
  const constraint = (id: string) => ({ 'elk.layered.layering.layerConstraint': column.get(id) ?? 'NONE' });
  // elk applies the column of a card only in the box around the card, so the box of an inner group has the same column.
  visible.cards.forEach((c) => {
    if (column.has(c.id) && visible.open.has(c.parent) && !graph.groups.get(c.parent)!.groups.length) {
      column.set(c.parent, column.get(c.id)!);
    }
  });
  const children = (parent: string): ElkNode[] => {
    const cards = [...visible.cards.values()]
      .filter((c) => c.parent === parent && !loose.has(c.id))
      .map((c) => ({
        id: c.id,
        title: c.title,
        width: CARD.w,
        height: heightOf(c),
        layoutOptions: constraint(c.id),
      }));
    const planes = [...visible.open.keys()]
      .map((id) => graph.groups.get(id)!)
      .filter((g) => !loose.has(g.id) && (g.parent && visible.open.has(g.parent) ? g.parent : '') === parent)
      .map((g) => ({
        id: g.id,
        title: g.title,
        layoutOptions: {
          ...constraint(g.id),
          'elk.padding': `[top=${PADDING.top},left=${PADDING.side},bottom=${PADDING.side},right=${PADDING.side}]`,
        },
        children: children(g.id),
      }));
    return [...cards, ...planes].sort((a, b) => a.title.localeCompare(b.title));
  };
  const inGrid = (id: string) => loose.has(id) || loose.has(visible.cards.get(id)!.parent);
  const result = await elk.layout({
    id: 'root',
    layoutOptions: { ...OPTIONS, 'elk.direction': direction === 'LR' ? 'RIGHT' : 'DOWN' },
    children: children(''),
    edges: visible.edges
      .filter((e) => !inGrid(e.source))
      .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  });
  const boxes = new Map<string, Box>();
  const walk = (node: ElkNode) =>
    node.children?.forEach((c) => {
      boxes.set(c.id, { x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? 0, h: c.height ?? 0 });
      walk(c);
    });
  walk(result);
  const routes = new Map<string, Array<[number, number]>>();
  (result.edges as ElkExtendedEdge[] | undefined)?.forEach((e) => {
    const s = e.sections?.[0];
    if (s) {
      routes.set(
        e.id,
        [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => [p.x, p.y])
      );
    }
  });
  if (loose.size) {
    addGrid(visible, boxes, routes);
  }
  return { key: layoutKey(visible, direction), boxes, routes };
}

const heightOf = (card: CardData) => CARD.h + (card.place ? PLACE : 0);

/** Puts the cards and the groups without a line below the map. */
function addGrid(visible: VisibleGraph, boxes: Map<string, Box>, routes: Layout['routes']) {
  const placed = [...boxes.values()];
  const points = [...routes.values()].flat();
  const right = [...placed.map((b) => b.x + b.w), ...points.map((p) => p[0])].reduce((a, b) => Math.max(a, b), 0);
  const bottom = [...placed.map((b) => b.y + b.h), ...points.map((p) => p[1])].reduce((a, b) => Math.max(a, b), 0);
  const left = placed.map((b) => b.x).reduce((a, b) => Math.min(a, b), placed.length ? Infinity : 0);
  const itemOf = (c: CardData): Item => ({ id: c.id, w: CARD.w, h: heightOf(c) });
  const inside = new Map(
    visible.loose
      .filter((id) => !visible.cards.has(id))
      .map((id) => {
        const cards = [...visible.cards.values()].filter((c) => c.parent === id).map(itemOf);
        return [id, gridOf(cards, gridWidth(cards))];
      })
  );
  const items = visible.loose.map((id): Item => {
    const grid = inside.get(id);
    return grid
      ? { id, w: grid.w + 2 * PADDING.side, h: grid.h + PADDING.top + PADDING.side }
      : itemOf(visible.cards.get(id)!);
  });
  const grid = gridOf(items, Math.max(right - left, gridWidth(items)));
  const top = placed.length ? bottom + 2 * GAP : 0;
  boxes.set(LOOSE, { x: left, y: top, w: grid.w, h: LOOSE_TITLE });
  const add = (from: Map<string, Box>, x: number, y: number) =>
    from.forEach((b, id) => boxes.set(id, { ...b, x: b.x + x, y: b.y + y }));
  add(grid.boxes, left, top + LOOSE_TITLE);
  inside.forEach((own, id) => {
    const box = boxes.get(id)!;
    add(own.boxes, box.x + PADDING.side, box.y + PADDING.top);
  });
  // A service without a relation can still call itself.
  visible.edges
    .filter((e) => e.source === e.target && !routes.has(e.id))
    .forEach((e) => {
      const { x, y, w } = boxes.get(e.source)!;
      const [from, to] = [x + w / 3, x + (2 * w) / 3];
      routes.set(e.id, [
        [from, y],
        [from, y - GAP / 2],
        [to, y - GAP / 2],
        [to, y],
      ]);
    });
}
