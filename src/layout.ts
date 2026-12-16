import ELK, { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api';
import { Box, Direction, Layout, ServiceGraph, VisibleGraph } from './types';

export const CARD = { w: 212, h: 48 };
const worker = new URL('elkjs/lib/elk-worker.min.js', import.meta.url).toString();
const OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.json.shapeCoords': 'ROOT',
  'elk.json.edgeCoords': 'ROOT',
  'elk.layered.nodePlacement.strategy': 'LINEAR_SEGMENTS',
  'elk.layered.considerModelOrder.strategy': 'PREFER_NODES',
  'elk.spacing.nodeNode': '20',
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
  const children = (parent: string): ElkNode[] => {
    const cards = [...visible.cards.values()]
      .filter((c) => c.parent === parent)
      .map((c) => ({ id: c.id, title: c.title, width: CARD.w, height: CARD.h }));
    const planes = [...visible.open.keys()]
      .map((id) => graph.groups.get(id)!)
      .filter((g) => (g.parent ?? '') === parent)
      .map((g) => ({
        id: g.id,
        title: g.title,
        layoutOptions: { 'elk.padding': '[top=40,left=12,bottom=12,right=12]' },
        children: children(g.id),
      }));
    return [...cards, ...planes].sort((a, b) => a.title.localeCompare(b.title));
  };
  const result = await elk.layout({
    id: 'root',
    layoutOptions: { ...OPTIONS, 'elk.direction': direction === 'LR' ? 'RIGHT' : 'DOWN' },
    children: children(''),
    edges: visible.edges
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
  return { key: layoutKey(visible, direction), boxes, routes };
}
