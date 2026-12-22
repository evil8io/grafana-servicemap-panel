import { Direction } from './types';
import { LayoutEngine, LOOSE } from './layout';
import { buildServiceGraph, buildVisibleGraph, NO_TABLES, Row } from './model/graph';

// The tests do not have a web worker.
jest.mock('elkjs/lib/elk-api', () => {
  const Bundled = jest.requireActual('elkjs/lib/elk.bundled.js');
  return {
    __esModule: true,
    default: class {
      private elk = new Bundled();
      layout = (graph: unknown) => this.elk.layout(graph);
      terminateWorker() {}
    },
  };
});

const limits = { warning: 1, critical: 5, slow: 1.5, verySlow: 3 };
const row = (client: string, server: string, type = ''): Row => {
  const side = (name: string, path: string) => {
    const [service, namespace = '', cluster = ''] = path.split('/').reverse();
    return { [name]: service, [`${name}_service_namespace`]: namespace, [`${name}_cluster`]: cluster };
  };
  return { ...side('client', client), ...side('server', server), connection_type: type, value: 1 };
};
const place = async (total: Row[], direction: Direction = 'LR') => {
  const graph = buildServiceGraph({ ...NO_TABLES, total }, ['cluster', 'service_namespace']);
  const visible = buildVisibleGraph(graph, new Map(), 100, limits);
  const layout = await new LayoutEngine().run(graph, visible, direction, { width: 1000, height: 700 }, '', true);
  const box = (title: string) => {
    const card = [...visible.cards.values()].find((c) => c.title === title);
    const group = [...visible.open.keys()].find((id) => graph.groups.get(id)!.title === title);
    return layout.boxes.get(card?.id ?? group!)!;
  };
  return { layout, visible, box };
};

const chain = (...names: string[]) => names.slice(1).map((name, i) => row(`eu/a/${names[i]}`, `eu/a/${name}`));

describe('automatic direction', () => {
  const engine = new LayoutEngine();
  const run = async (total: Row[], topic: string, final = true) => {
    const graph = buildServiceGraph({ ...NO_TABLES, total }, ['cluster', 'service_namespace']);
    const visible = buildVisibleGraph(graph, new Map(), 100, limits);
    const { boxes } = await engine.run(graph, visible, 'auto', { width: 1000, height: 700 }, topic, final);
    const [first, last] = ['a', 'b'].map((name) => {
      const card = [...visible.cards.values()].find((c) => c.title === name)!;
      return boxes.get(card.id)!;
    });
    return last.y > first.y ? 'TB' : 'LR';
  };

  it('stays the same for a topic, and is selected again for another topic', async () => {
    const wide = chain('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h');
    expect(await run(chain('a', 'b'), 'all')).toBe('LR');
    expect(await run(wide, 'all')).toBe('LR');
    expect(await run(wide, 'focus')).toBe('TB');
    expect(await run(chain('a', 'b'), 'focus')).toBe('TB');
    // The map is not complete during a search. A search after a refresh does not change the direction.
    expect(await run(chain('a', 'b'), 'other', false)).toBe('LR');
    expect(await run(wide, 'other')).toBe('TB');
    expect(await run(chain('a', 'b'), 'other', false)).toBe('TB');
  });

  it('calculates the layout again when a search ends during the calculation', async () => {
    const searching = run(chain('a', 'b'), 'new', false).catch(() => undefined);
    expect(await run(chain('a', 'b'), 'new')).toBe('LR');
    await searching;
    expect(await run(chain('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'), 'new')).toBe('LR');
  });
});

describe('layout', () => {
  const calls = [
    ...['a', 'b', 'c'].map((x) => row('eu/gateway/gateway', `eu/${x}/${x}`)),
    row('eu/a/a', 'eu/gateway/gateway'),
    row('eu/a/a', 'orders', 'database'),
    row('user', 'eu/gateway/gateway', 'virtual_node'),
  ];

  it('puts the clients before the entry point and a database last', async () => {
    const { visible, box } = await place(calls);
    expect(visible.first).toHaveLength(1);
    expect(box('user').x).toBeLessThan(box('gateway').x);
    expect(box('gateway').x).toBeLessThan(Math.min(...['a', 'b', 'c'].map((x) => box(x).x)));
    expect(box('orders').x).toBeGreaterThan(box('a').x);
    const down = await place(calls, 'TB');
    expect(down.box('user').y).toBeLessThan(down.box('gateway').y);
  });

  it('puts the open group of an entry point in the first column', async () => {
    const { box } = await place([...calls, row('eu/gateway/gateway', 'eu/gateway/auth')]);
    expect(box('auth')).toBeDefined();
    expect(box('gateway').x).toBeLessThan(box('a').x);
  });

  it('puts a group without a line with all its content below the map', async () => {
    const us = ['us/x/x1', 'us/x/x2', 'us/y/y1'].map((x) => row(x, x));
    const { layout, visible, box } = await place([...calls, ...us]);
    const bottom = Math.max(...['gateway', 'a', 'b', 'c', 'orders'].map((x) => box(x).y + box(x).h));
    expect(layout.boxes.get(LOOSE)!.y).toBeGreaterThan(bottom);
    const outer = box('us');
    for (const title of ['x', 'x1', 'x2', 'y1']) {
      const { x, y, w, h } = box(title);
      expect(x).toBeGreaterThan(outer.x);
      expect(y).toBeGreaterThan(outer.y);
      expect(x + w).toBeLessThan(outer.x + outer.w);
      expect(y + h).toBeLessThan(outer.y + outer.h);
    }
    expect(visible.edges.every((e) => layout.routes.has(e.id))).toBe(true);
  });
});
