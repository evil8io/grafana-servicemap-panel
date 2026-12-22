import { Box, CardData, EdgeData, Group, ServiceGraph } from '../types';

/**
 * The outer group that contains all inner groups. Its box would be around the complete map and its name would be on each
 * inner group. The count uses all groups, also those without a service in the focus, so that a focus on one of two
 * clusters does not remove the name of the cluster. Databases and external hosts have a group without a label.
 */
export function onlyOuterGroup(graph: ServiceGraph): string | undefined {
  const outer = [...graph.groups.values()].filter((g) => !g.parent && g.label);
  return outer.length === 1 && outer[0].groups.length ? outer[0].id : undefined;
}

type Drawn = { cards: Map<string, CardData>; open: Map<string, number>; edges: EdgeData[] };
const isRelation = (e: EdgeData) => e.source !== e.target;

/**
 * The cards and the open groups without a line to another card. A group with a line stays complete, so that all its
 * services are at one location. An outer group does not stay complete, because it can contain most of the map.
 */
export function withoutRelations(graph: ServiceGraph, { cards, open, edges }: Drawn): string[] {
  const linked = new Set(edges.filter(isRelation).flatMap((e) => [e.source, e.target]));
  const planes = [...open.keys()].map((id) => graph.groups.get(id)!);
  const inside = (parent: string) => [...cards.values()].filter((c) => c.parent === parent);
  const title = (id: string) => cards.get(id)?.title ?? graph.groups.get(id)!.title;
  const isInner = (g: Group) => !g.groups.length;
  const loose = [...cards.values()].filter(
    (c) => !linked.has(c.id) && !(open.has(c.parent) && isInner(graph.groups.get(c.parent)!))
  );
  const groups = planes.filter((g) => isInner(g) && inside(g.id).every((c) => !linked.has(c.id)));
  const sorted = (ids: string[]) => ids.sort((a, b) => title(a).localeCompare(title(b)));
  return [...sorted(loose.map((c) => c.id)), ...sorted(groups.map((g) => g.id))];
}

/** An entry point calls at least this number of services or groups. */
const MIN_CALLEES = 3;
/** An entry point has at least this number of callees for each caller. */
const CALLEES_PER_CALLER = 2;

/**
 * The cards for the first and the last column. The metrics do not show which service is an entry point, and health checks
 * also come from clients without spans. So an entry point also calls clearly more services than call it. The rule does not
 * use the rates, because the columns would change with the traffic.
 */
export function columnsOf(graph: ServiceGraph, { cards, open, edges }: Drawn): { first: string[]; last: string[] } {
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
  const related = new Set(
    edges.filter(isRelation).flatMap(({ source, target }) => {
      const blocks = [source, target].map((id) => blockOf(cards.get(id)!));
      return [`${source} ${target}`, ...(blocks[0] === blocks[1] ? [] : [blocks.join(' ')])];
    })
  );
  const areRelated = (a: string, b: string) => related.has(`${a} ${b}`) || related.has(`${b} ${a}`);
  // Two services or groups with a line between them cannot be in the same column.
  const isFirst = (c: CardData) =>
    entries.every(
      (other) =>
        other === c ||
        !(areRelated(c.id, other.id) || areRelated(blockOf(c), blockOf(other))) ||
        count(callees, c.id) > count(callees, other.id)
    );
  const ends = new Set(
    all
      .filter((c) => ['database', 'external'].includes(kindOf(c)) && count(callers, c.id) && !count(callees, c.id))
      .map((c) => c.id)
  );
  // The last column for a database in an open group would make the box of the group as wide as the map.
  const isAlone = ({ parent }: CardData) => !isInner(parent) || all.every((c) => c.parent !== parent || ends.has(c.id));
  return {
    first: entries.filter(isFirst).map((c) => c.id),
    last: all.filter((c) => ends.has(c.id) && isAlone(c)).map((c) => c.id),
  };
}

/** A closed group that contains only databases is at the same location as a database. */
const kindOf = (c: CardData) => (c.kind === 'group' ? (c.groupKind ?? 'service') : c.kind);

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
  const widest = Math.max(0, ...items.map((i) => i.w));
  return Math.ceil(Math.sqrt(items.length / 2)) * (widest + GAP) - GAP;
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
