import { Box, CardData, EdgeData, Group, ServiceGraph, VisibleGraph } from '../types';

/**
 * The outer groups that contain the complete map, for example one environment and its only cluster. Their boxes would be
 * around the complete map and their names would be on each inner group. The count uses all groups, also those without a
 * service in the focus, so that a focus on one of two clusters does not remove the name of the cluster. The groups of
 * databases and external hosts do not count, because they do not contain a part of the other services.
 */
export function onlyOuterGroups(graph: ServiceGraph): string[] {
  const only: Group[] = [];
  let level = [...graph.groups.values()].filter((g) => !g.parent && !g.kind);
  while (level.length === 1 && level[0].groups.length) {
    only.push(level[0]);
    level = level[0].services.length ? [] : level[0].groups.map((id) => graph.groups.get(id)!);
  }
  return only.map((g) => g.id);
}

type Drawn = { cards: Map<string, CardData>; open: Map<string, number>; edges: EdgeData[] };
const isRelation = (e: EdgeData) => e.source !== e.target;

/**
 * The cards and the open groups without a line to another card. An inner group with a line stays complete, so that all its
 * services are at one location. An outer group with a line does not stay complete, because it can contain most of the map.
 */
export function withoutRelations(graph: ServiceGraph, { cards, open, edges }: Drawn): string[] {
  const filled = new Set<string>();
  const fill = (id: string | null) => {
    if (id && !filled.has(id)) {
      filled.add(id);
      fill(cards.get(id)?.parent ?? graph.groups.get(id)?.parent ?? null);
    }
  };
  edges.filter(isRelation).forEach((e) => [e.source, e.target].forEach(fill));
  // The outer group moves to the grid with all its content, so its content does not move by itself.
  const moves = (id: string, parent: string) =>
    !filled.has(id) && (!open.has(parent) || (filled.has(parent) && !!graph.groups.get(parent)!.groups.length));
  const title = (id: string) => cards.get(id)?.title ?? graph.groups.get(id)!.title;
  const sorted = (ids: string[]) => ids.sort((a, b) => title(a).localeCompare(title(b)));
  return [
    ...sorted([...cards.values()].filter((c) => moves(c.id, c.parent)).map((c) => c.id)),
    ...sorted([...open.keys()].filter((id) => moves(id, graph.groups.get(id)!.parent ?? ''))),
  ];
}

/** An entry point calls at least this number of services or groups. */
const MIN_CALLEES = 3;
/** An entry point has at least this number of callees for each caller. */
const CALLEES_PER_CALLER = 2;

/**
 * The cards with a fixed column. The metrics do not show which service is an entry point, and health checks
 * also come from clients without spans. So an entry point also calls clearly more services than call it. The rule does not
 * use the rates, because the columns would change with the traffic.
 */
export function columnsOf(
  graph: ServiceGraph,
  { cards, open, edges }: Drawn
): Pick<VisibleGraph, 'clients' | 'first' | 'last'> {
  const callees = new Map<string, Set<string>>();
  const callers = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, id: string, other: string) =>
    map.set(id, (map.get(id) ?? new Set()).add(other));
  const count = (map: Map<string, Set<string>>, id: string) => map.get(id)?.size ?? 0;
  const fromClients = new Set([...cards.values()].filter((c) => c.marks.entry !== undefined).map((c) => c.id));
  edges.filter(isRelation).forEach(({ source, target }) => {
    if (kindOf(cards.get(source)!) === 'client') {
      fromClients.add(target);
      return;
    }
    add(callees, source, target);
    add(callers, target, source);
  });
  const all = [...cards.values()];
  const entries = all.filter(
    (c) =>
      kindOf(c) === 'service' &&
      fromClients.has(c.id) &&
      count(callees, c.id) >= Math.max(MIN_CALLEES, CALLEES_PER_CALLER * count(callers, c.id))
  );
  const isInner = (parent: string) => open.has(parent) && !graph.groups.get(parent)!.groups.length;
  // An open group moves to the first column together with its entry point.
  const blockOf = (c: CardData) => (isInner(c.parent) ? c.parent : c.id);
  const lines = new Set(
    edges.filter(isRelation).flatMap(({ source, target }) => {
      const blocks = [source, target].map((id) => blockOf(cards.get(id)!));
      return [`${source} ${target}`, ...(blocks[0] === blocks[1] ? [] : [blocks.join(' ')])];
    })
  );
  const calls = (a: CardData, b: CardData) =>
    lines.has(blockOf(a) === blockOf(b) ? `${a.id} ${b.id}` : `${blockOf(a)} ${blockOf(b)}`);
  // Two services or groups with a line between them cannot be in the same column. The caller is before the callee.
  const isFirst = (c: CardData) =>
    entries.every(
      (other) => other === c || !calls(other, c) || (calls(c, other) && count(callees, c.id) > count(callees, other.id))
    );
  const ends = new Set(
    all
      .filter((c) => ['database', 'external'].includes(kindOf(c)) && count(callers, c.id) && !count(callees, c.id))
      .map((c) => c.id)
  );
  // The last column for a database in an open group would make the box of the group as wide as the map.
  const isAlone = ({ parent }: CardData) => !isInner(parent) || all.every((c) => c.parent !== parent || ends.has(c.id));
  return {
    clients: all.filter((c) => kindOf(c) === 'client' && !count(callers, c.id)).map((c) => c.id),
    first: entries.filter(isFirst).map((c) => c.id),
    last: all.filter((c) => ends.has(c.id) && isAlone(c)).map((c) => c.id),
  };
}

/** A closed group that contains only databases is at the same location as a database, and a device of a user as a client. */
const kindOf = (c: CardData) => {
  if (c.device) {
    return 'client';
  }
  return c.calledAsDatabase ? 'database' : c.kind === 'group' ? (c.groupKind ?? 'service') : c.kind;
};

export const GAP = 20;
export interface Item {
  id: string;
  w: number;
  h: number;
}
export interface Grid {
  boxes: Map<string, Box>;
  w: number;
  h: number;
}

/** The width of a grid that has about the proportions of a panel. */
export const gridWidth = (items: Item[]) => {
  const widths = items.map((i) => i.w);
  const average = widths.reduce((sum, w) => sum + w, 0) / Math.max(1, items.length);
  return Math.max(0, ...widths, Math.ceil(Math.sqrt(items.length / 2)) * (average + GAP) - GAP);
};

/** Puts the items in rows from left to right. */
export function gridOf(items: Item[], width: number): Grid {
  const boxes = new Map<string, Box>();
  let [x, y, row, w] = [0, 0, 0, 0];
  items.forEach((i) => {
    if (x && x + i.w > width) {
      [x, y, row] = [0, y + row + GAP, 0];
    }
    boxes.set(i.id, { x, y, w: i.w, h: i.h });
    w = Math.max(w, x + i.w);
    x += i.w + GAP;
    row = Math.max(row, i.h);
  });
  return { boxes, w, h: items.length ? y + row : 0 };
}
