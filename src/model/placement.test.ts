import { Marks, VisibleGraph } from '../types';
import { buildServiceGraph, buildVisibleGraph, NO_TABLES, Row, shownAs } from './graph';
import { gridOf, gridWidth } from './placement';
import { withDevices } from './marks';
import { focusOn } from './scope';

const limits = { warning: 1, critical: 5, slow: 1.5, verySlow: 3 };
/** The path is "cluster/namespace/service". A name without a path does not send spans. */
const row = (client: string, server: string, type = ''): Row => {
  const side = (name: string, path: string) => {
    const [service, namespace = '', cluster = '', env = ''] = path.split('/').reverse();
    return {
      [name]: service,
      [`${name}_service_namespace`]: namespace,
      [`${name}_cluster`]: cluster,
      [`${name}_env`]: env,
    };
  };
  return { ...side('client', client), ...side('server', server), connection_type: type, value: 1 };
};
const build = (total: Row[]) => buildServiceGraph({ ...NO_TABLES, total }, ['cluster', 'service_namespace']);
const show = (total: Row[], { collapseAbove = 100, entry = [] as string[], calls = 1 } = {}) => {
  const graph = build(total);
  const marks = new Map<string, Marks>(
    [...graph.services.values()].filter((s) => entry.includes(s.name)).map((s) => [s.id, { entry: calls }])
  );
  return { graph, visible: buildVisibleGraph(graph, new Map(), collapseAbove, limits, marks) };
};
const card = (v: VisibleGraph, title: string) => [...v.cards.values()].find((c) => c.title === title)!;
const titles = (v: VisibleGraph, ids: string[]) => ids.map((id) => v.cards.get(id)?.title ?? JSON.parse(id)[2]);

describe('a group with one service', () => {
  const calls = [
    row('eu/shop/web', 'eu/shop/cart'),
    row('eu/shop/web', 'eu/pay/api'),
    row('eu/shop/web', 'eu/keda/keda'),
  ];

  it('is one card with the name of the group', () => {
    const { visible } = show(calls);
    expect(titles(visible, [...visible.open.keys()])).toEqual(['shop']);
    expect(card(visible, 'api')).toMatchObject({ place: 'pay', parent: '' });
    expect(card(visible, 'cart').place).toBe('');
    expect(card(visible, 'api').names).toEqual(['api', 'eu', 'pay']);
  });

  it('does not repeat the name of the service', () => {
    expect(card(show(calls).visible, 'keda').place).toBe('');
  });

  it('finds the card of the group', () => {
    const { graph, visible } = show(calls);
    const id = (title: string) => [...graph.groups.values()].find((g) => g.title === title)!.id;
    expect(shownAs(graph, visible, id('pay'))).toBe(card(visible, 'api').id);
    expect(shownAs(graph, visible, id('shop'))).toBe(id('shop'));
    expect(shownAs(graph, visible, id('eu'))).toBeUndefined();
    expect(shownAs(graph, visible, 'unknown')).toBeUndefined();
  });
});

describe('a browser', () => {
  const calls = [
    row('eu/shop/app', 'eu/edge/gateway'),
    ...['web', 'cart', 'api'].map((x) => row('eu/edge/gateway', `eu/shop/${x}`)),
    row('eu/shop/web', 'eu/shop/cart'),
  ];
  const language = (telemetry_sdk_language: string, os_name = ''): Row => ({
    job: 'shop/app',
    cluster: 'eu',
    telemetry_sdk_language,
    os_name,
    value: 1,
  });
  const draw = (total: Row[], state = new Map<string, boolean>(), info = [language('webjs')]) => {
    const graph = withDevices(build(total), info);
    return { graph, visible: buildVisibleGraph(graph, state, 100, limits) };
  };

  it('is a client outside of the box of its namespace', () => {
    const { visible } = draw(calls);
    expect(card(visible, 'app')).toMatchObject({ parent: '', place: 'Browser, shop' });
    expect(titles(visible, visible.clients)).toEqual(['app']);
    expect(titles(visible, visible.first)).toEqual(['gateway']);
    expect([...visible.open.values()]).toEqual([3]);
  });

  it('stays visible when its namespace is closed', () => {
    const { graph } = draw(calls);
    const shop = [...graph.groups.values()].find((g) => g.title === 'shop')!.id;
    const { visible } = draw(calls, new Map([[shop, false]]));
    expect(visible.cards.get(shop)!.size).toBe(3);
    expect(card(visible, 'app').parent).toBe('');
  });

  const devices = ({ graph }: ReturnType<typeof draw>) =>
    [...graph.services.values()].filter((s) => s.device).map((s) => graph.groups.get(s.path[0])!.title);

  it('is not a service of the same name in another cluster', () => {
    expect(devices(draw([...calls, row('us/shop/app', 'us/edge/gateway')]))).toEqual(['eu']);
  });

  it('is not a service that gets calls', () => {
    expect(devices(draw([...calls, row('eu/edge/gateway', 'eu/shop/app')]))).toEqual([]);
  });

  it('is not a web server that has the same name as the code of its pages', () => {
    expect(devices(draw(calls, undefined, [language('webjs'), language('nodejs')]))).toEqual([]);
    expect(devices(draw(calls, undefined, [language('nodejs')]))).toEqual([]);
    expect(devices(draw(calls, undefined, [language('')]))).toEqual([]);
  });

  it.each([
    ['java', 'Android', 'Mobile app, shop'],
    ['kotlin', 'Android', 'Mobile app, shop'],
    ['swift', 'iOS', 'Mobile app, shop'],
    ['swift', 'iPadOS', 'Mobile app, shop'],
    ['webjs', 'Android', 'Mobile app, shop'],
    ['dart', '', 'Mobile app, shop'],
    ['webjs', '', 'Browser, shop'],
    ['java', 'Ubuntu', ''],
    ['swift', '', ''],
  ])('with the language "%s" on "%s" has the text "%s"', (name, system, place) => {
    const { visible } = draw(calls, undefined, [language(name, system)]);
    expect(card(visible, 'app').place).toBe(place);
    expect(titles(visible, visible.clients)).toEqual(place ? ['app'] : []);
  });

  it('is a mobile app when it is also a web page', () => {
    const { visible } = draw(calls, undefined, [language('webjs'), language('dart')]);
    expect(card(visible, 'app').place).toBe('Mobile app, shop');
  });

  it('shows its cluster when the map has two clusters', () => {
    const { visible } = draw([...calls, row('us/x/y', 'us/x/z')]);
    expect(card(visible, 'app')).toMatchObject({ parent: '', place: 'Browser, eu / shop' });
  });

  it('leaves one card for a namespace with one other service', () => {
    const { graph, visible } = draw([row('eu/shop/app', 'eu/shop/web'), row('eu/shop/web', 'eu/pay/api')]);
    const shop = [...graph.groups.values()].find((g) => g.title === 'shop')!.id;
    expect(visible.open.size).toBe(0);
    expect(shownAs(graph, visible, shop)).toBe(card(visible, 'web').id);
  });
});

describe('the only outer group', () => {
  const eu = [
    row('eu/shop/web', 'eu/shop/cart'),
    row('eu/shop/web', 'eu/pay/api'),
    row('eu/pay/api', 'orders', 'database'),
  ];

  it('does not have a box, also with a database outside of it', () => {
    const { visible } = show(eu);
    expect(titles(visible, visible.onlyOuter)).toEqual(['eu']);
    expect(titles(visible, [...visible.open.keys()])).toEqual(['shop']);
  });

  it('has a box when there is a second outer group', () => {
    const { graph, visible } = show([...eu, row('us/shop/web', 'us/shop/cart')]);
    expect(visible.onlyOuter).toEqual([]);
    expect(titles(visible, [...visible.open.keys()])).toEqual(['eu', 'shop', 'us', 'shop']);
    // The focus on a service in one of the clusters keeps the name of the cluster.
    const web = [...graph.services.values()].find((s) => s.name === 'api')!;
    const focus = buildVisibleGraph(focusOn(graph, [web.id], 1), new Map(), 100, limits);
    expect(focus.onlyOuter).toEqual([]);
  });

  it('has a box when other services do not have a group', () => {
    const { graph, visible } = show([...eu, row('eu/pay/api', 'plain1'), row('plain1', 'plain2')]);
    expect(visible.onlyOuter).toEqual([]);
    expect(titles(visible, [...visible.open.keys()])).toEqual(['eu', 'shop', 'Without a group']);
    // The focus on two services of the cluster keeps its name.
    const web = [...graph.services.values()].find((s) => s.name === 'web')!;
    const focus = buildVisibleGraph(focusOn(graph, [web.id], 1), new Map(), 100, limits);
    expect(focus.onlyOuter).toEqual([]);
  });

  it('can be more than one level', () => {
    const levels = (total: Row[]) => {
      const graph = buildServiceGraph({ ...NO_TABLES, total }, ['env', 'cluster', 'service_namespace']);
      return buildVisibleGraph(graph, new Map(), 100, limits);
    };
    const one = [row('prod/eu/a/a1', 'prod/eu/a/a2'), row('prod/eu/a/a1', 'prod/eu/b/b1')];
    expect(titles(levels(one), levels(one).onlyOuter)).toEqual(['prod', 'eu']);
    expect(titles(levels(one), [...levels(one).open.keys()])).toEqual(['a']);
    expect(card(levels(one), 'b1').place).toBe('b');
    const two = levels([...one, row('prod/eu/a/a1', 'prod/us/a/a1')]);
    expect(titles(two, two.onlyOuter)).toEqual(['prod']);
    expect(titles(two, [...two.open.keys()])).toEqual(['eu', 'a']);
    // A service that is directly in the environment is not in the cluster.
    const direct = levels([...one, row('prod/eu/a/a1', 'prod///x')]);
    expect(titles(direct, direct.onlyOuter)).toEqual(['prod']);
  });

  it('has a box when it does not contain other groups', () => {
    const graph = buildServiceGraph({ ...NO_TABLES, total: eu }, ['cluster']);
    const visible = buildVisibleGraph(graph, new Map(), 100, limits);
    expect(titles(visible, [...visible.open.keys()])).toEqual(['eu']);
  });

  it('has a box when it starts closed', () => {
    const many = Array.from({ length: 200 }, (_, i) => row('eu/shop/web', `eu/ns-${i}/service-${i}`));
    const { graph, visible } = show(many, { collapseAbove: 25 });
    expect(titles(visible, [...visible.cards.keys()])).toEqual(['eu']);
    const [eu] = visible.cards.keys();
    const open = buildVisibleGraph(graph, new Map([[eu, true]]), 25, limits);
    expect(open.cards.size).toBe(201);
    expect(titles(open, [...open.open.keys()])).toEqual(['eu']);
  });
});

describe('services without a relation', () => {
  const calls = [
    row('eu/shop/web', 'eu/shop/cart'),
    row('eu/shop/lonely', 'eu/shop/lonely'),
    row('eu/b/loop', 'eu/b/loop'),
    row('eu/a/one', 'eu/a/one'),
    row('eu/a/two', 'eu/a/two'),
  ];

  it('are in the grid, except in a group with a line', () => {
    const { visible } = show(calls);
    expect(titles(visible, visible.loose)).toEqual(['loop', 'a']);
    expect(card(visible, 'lonely').parent).toBe(card(visible, 'web').parent);
  });

  it('have the name of the cluster when the map has two clusters', () => {
    const { visible } = show([...calls, row('us/x/y', 'us/x/y')]);
    expect(titles(visible, visible.loose)).toEqual(['loop', 'y', 'a']);
    expect(card(visible, 'loop').place).toBe('eu / b');
    // The second cluster has one service, so it does not have a box.
    expect(titles(visible, [...visible.open.keys()])).toEqual(['eu', 'shop', 'a']);
  });

  it('can be a closed group', () => {
    const { visible } = show([...calls, row('eu/shop/web', 'eu/c/c'), row('us/x/y', 'us/x/y')], { collapseAbove: 1 });
    expect(titles(visible, visible.loose)).toEqual(['a', 'loop', 'y']);
    expect(card(visible, 'a').place).toBe('eu');
  });

  it('stay in the box of an outer group without a line, so that the user can close it', () => {
    const us = ['us/x/x1', 'us/x/x2', 'us/y/y1'].map((x) => row(x, x));
    const { graph, visible } = show([...calls, ...us]);
    expect(titles(visible, visible.loose)).toEqual(['loop', 'a', 'us']);
    const id = [...graph.groups.values()].find((g) => g.title === 'us')!.id;
    expect(visible.open.get(id)).toBe(3);
    expect(shownAs(graph, visible, id)).toBe(id);
    expect(card(visible, 'y1')).toMatchObject({ parent: id, place: 'y' });
  });
});

describe('the first and the last column', () => {
  const calls = [
    row('eu/gateway/gateway', 'eu/a/a'),
    row('eu/gateway/gateway', 'eu/b/b'),
    row('eu/gateway/gateway', 'eu/c/c'),
    row('eu/gateway/gateway', 'eu/grafana/grafana'),
    row('eu/grafana/grafana', 'eu/gateway/gateway'),
    row('eu/grafana/grafana', 'eu/metrics/metrics'),
    row('eu/grafana/grafana', 'eu/logs/logs'),
    row('eu/a/a', 'orders', 'database'),
    row('eu/a/a', 'api.example.com', 'virtual_node'),
  ];

  it('contain the entry point and the systems without spans', () => {
    const { visible } = show(calls, { entry: ['gateway', 'grafana', 'a'] });
    expect(titles(visible, visible.first)).toEqual(['gateway']);
    expect(titles(visible, visible.last).sort()).toEqual(['api.example.com', 'orders']);
  });

  it('knows the calls of a client that is on the map', () => {
    const { visible } = show([...calls, row('user', 'eu/gateway/gateway', 'virtual_node')]);
    expect(titles(visible, visible.first)).toEqual(['gateway']);
  });

  it('do not contain an entry point without calls from outside', () => {
    expect(show(calls).visible.first).toEqual([]);
  });

  it('keep a closed group of an entry point when its clients are quiet', () => {
    const total = [...calls, row('eu/gateway/gateway', 'eu/gateway/auth')];
    for (const rate of [1, 0]) {
      const { visible } = show(total, { entry: ['gateway'], calls: rate, collapseAbove: 1 });
      expect(titles(visible, visible.first)).toEqual(['gateway']);
      expect(card(visible, 'gateway').marks.entry).toBe(rate);
    }
    expect(card(show(total, { collapseAbove: 1 }).visible, 'gateway').marks.entry).toBeUndefined();
  });

  it('contain the caller when one entry point calls another one', () => {
    const more = ['x', 'y', 'z'].map((x) => row('eu/a/a', `eu/${x}/${x}`));
    const { visible } = show([...calls, ...more], { entry: ['gateway', 'a'] });
    // The callee calls more services than the gateway.
    expect(visible.edges.filter((e) => e.source === card(visible, 'a').id)).toHaveLength(5);
    expect(visible.edges.filter((e) => e.source === card(visible, 'gateway').id)).toHaveLength(4);
    expect(titles(visible, visible.first)).toEqual(['gateway']);
  });

  it('do not contain two services that call each other equally', () => {
    const { visible } = show([...calls, row('eu/grafana/grafana', 'eu/traces/traces')], {
      entry: ['gateway', 'grafana'],
    });
    expect(visible.first).toEqual([]);
  });

  it('do not contain a service with many callers', () => {
    const more = ['a', 'b', 'c'].map((x) => row(`eu/${x}/${x}`, 'eu/gateway/gateway'));
    expect(show([...calls, ...more], { entry: ['gateway'] }).visible.first).toEqual([]);
  });

  it('contain an entry point in an open group', () => {
    const { visible } = show([...calls, row('eu/gateway/gateway', 'eu/gateway/auth')], {
      entry: ['gateway', 'grafana'],
    });
    expect(card(visible, 'gateway').parent).not.toBe('');
    expect(titles(visible, visible.first)).toEqual(['gateway']);
  });

  it('contain only one of two open groups with a line between them', () => {
    const total = [
      ...['a', 'b', 'c', 'd'].map((x) => row('eu/one/web', `eu/${x}/${x}`)),
      ...['a', 'b', 'c'].map((x) => row('eu/two/app', `eu/${x}/${x}`)),
      row('eu/one/web', 'eu/one/worker'),
      row('eu/two/app', 'eu/two/job'),
    ];
    const entry = ['web', 'app'];
    expect(titles(show(total, { entry }).visible, show(total, { entry }).visible.first)).toEqual(['web', 'app']);
    const { visible } = show([...total, row('eu/one/worker', 'eu/two/job')], { entry });
    expect(titles(visible, visible.first)).toEqual(['web']);
  });

  it('do not stretch the box of a group', () => {
    const { visible } = show([...calls, row('eu/a/a', 'postgres.a.svc.cluster.local', 'database')]);
    expect(card(visible, 'postgres').kind).toBe('database');
    expect(titles(visible, visible.last)).not.toContain('postgres');
  });
});

describe('gridOf', () => {
  it('starts a new row at the width', () => {
    const items = [
      { id: 'a', w: 100, h: 48 },
      { id: 'b', w: 100, h: 64 },
      { id: 'c', w: 150, h: 48 },
    ];
    const grid = gridOf(items, 230);
    expect([...grid.boxes.values()].map(({ x, y }) => [x, y])).toEqual([
      [0, 0],
      [120, 0],
      [0, 84],
    ]);
    expect([grid.w, grid.h]).toEqual([220, 132]);
    expect(gridOf([], 100)).toMatchObject({ w: 0, h: 0 });
  });

  it('puts an item that is wider than the grid in its own row', () => {
    const wide = gridOf(
      [
        { id: 'a', w: 500, h: 10 },
        { id: 'b', w: 10, h: 10 },
      ],
      100
    );
    expect([...wide.boxes.values()].map((b) => b.y)).toEqual([0, 30]);
    expect(gridWidth(Array.from({ length: 8 }, (_, i) => ({ id: `${i}`, w: 100, h: 1 })))).toBe(220);
  });
});
