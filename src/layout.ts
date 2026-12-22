import ELK, { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api';
import { GAP, Grid, gridOf, gridWidth, Item } from './model/placement';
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
  /** The direction that the engine selected for this panel, and the map at that time. */
  private selected?: { direction: 'LR' | 'TB'; topic: string; final: boolean };

  stop() {
    this.elk?.terminateWorker();
    this.elk = undefined;
    this.running = undefined;
  }

  /**
   * The size of the panel decides the automatic direction. It stays the same until the topic changes.
   * @param final False when the map is not complete yet. The engine then selects the direction again for the final map.
   */
  run(
    graph: ServiceGraph,
    visible: VisibleGraph,
    direction: Direction,
    size: { width: number; height: number },
    topic: string,
    final: boolean
  ): Promise<Layout> {
    const key = JSON.stringify([layoutKey(visible, direction), topic, final]);
    if (this.running?.key === key) {
      return this.running.result;
    }
    if (this.running) {
      this.stop();
    }
    const elk = (this.elk = this.elk ?? new ELK({ workerUrl: worker }));
    const result = this.layout(elk, graph, visible, direction, size, topic, final).finally(() => {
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
    size: { width: number; height: number },
    topic: string,
    final: boolean
  ): Promise<Layout> {
    if (direction !== 'auto') {
      return layout(elk, graph, visible, direction);
    }
    const key = layoutKey(visible, direction);
    if (this.selected?.topic === topic && (this.selected.final || !final)) {
      return { ...(await layout(elk, graph, visible, this.selected.direction)), key };
    }
    // The direction stays the same for a topic, because the user would not find a service again after a change.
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
    this.selected = { direction: down ? 'TB' : 'LR', topic, final };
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
    // elk moves the caller of a card in the first column to a later column, except with a separate column.
    ...visible.clients.map((id) => [id, 'FIRST_SEPARATE']),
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
  /** The group with a box around the card or the group. */
  const boxed = (id: string) => {
    const parent = visible.cards.get(id)?.parent ?? graph.groups.get(id)!.parent;
    return parent && visible.open.has(parent) ? parent : '';
  };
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
      .filter((g) => !loose.has(g.id) && boxed(g.id) === parent)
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
  const inGrid = (id: string): boolean => loose.has(id) || (boxed(id) !== '' && inGrid(boxed(id)));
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
    addGrid(graph, visible, boxes, routes);
  }
  return { key: layoutKey(visible, direction), boxes, routes };
}

const heightOf = (card: CardData) => CARD.h + (card.place ? PLACE : 0);

/** Puts the cards and the groups without a line below the map. */
function addGrid(graph: ServiceGraph, visible: VisibleGraph, boxes: Map<string, Box>, routes: Layout['routes']) {
  const placed = [...boxes.values()];
  const points = [...routes.values()].flat();
  const right = [...placed.map((b) => b.x + b.w), ...points.map((p) => p[0])].reduce((a, b) => Math.max(a, b), 0);
  const bottom = [...placed.map((b) => b.y + b.h), ...points.map((p) => p[1])].reduce((a, b) => Math.max(a, b), 0);
  const left = placed.map((b) => b.x).reduce((a, b) => Math.min(a, b), placed.length ? Infinity : 0);
  const inside = new Map<string, Grid>();
  const itemOf = (id: string): Item => {
    const card = visible.cards.get(id);
    if (card) {
      return { id, w: CARD.w, h: heightOf(card) };
    }
    const items = [
      ...[...visible.cards.values()].filter((c) => c.parent === id).map((c) => c.id),
      ...graph.groups.get(id)!.groups.filter((g) => visible.open.has(g)),
    ].map(itemOf);
    const grid = gridOf(items, gridWidth(items));
    inside.set(id, grid);
    return { id, w: grid.w + 2 * PADDING.side, h: grid.h + PADDING.top + PADDING.side };
  };
  const items = visible.loose.map(itemOf);
  const grid = gridOf(items, Math.max(right - left, gridWidth(items)));
  const top = placed.length ? bottom + 2 * GAP : 0;
  boxes.set(LOOSE, { x: left, y: top, w: grid.w, h: LOOSE_TITLE });
  const add = (from: Grid, x: number, y: number) =>
    from.boxes.forEach((b, id) => {
      const box = { ...b, x: b.x + x, y: b.y + y };
      boxes.set(id, box);
      const own = inside.get(id);
      if (own) {
        add(own, box.x + PADDING.side, box.y + PADDING.top);
      }
    });
  add(grid, left, top + LOOSE_TITLE);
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
