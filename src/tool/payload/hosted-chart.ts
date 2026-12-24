/**
 * FuseDash widget for a chart that is not one of the five engine builders.
 * The iframe dispatches on `chartType`. Rows stay out of the model context;
 * this object is what the data-link stores.
 */

import type { CatalogDataRole } from '../../spec/engine-catalog.js';
import { aggregatePoints } from './rows.js';

const TIME_X = new Set([
  'line-chart',
  'area-chart',
  'step-line-chart',
  'spark-line-chart',
  'spark-area-chart',
  'scatter-sparkline-chart',
]);

const LABEL_X = new Set([
  'lollipop',
  'radial-bar-chart',
  'polar-area-chart',
  'pie-chart',
  'donut-chart',
  'treemap-chart',
  'waterfall-chart',
  'area-grouped-bar-chart',
  'radar-chart',
  'violin-chart',
  'box-plot-chart',
]);

const POINTS = new Set(['scatter-plot-chart', 'bubble-chart']);
const GRID = new Set(['matrix-chart', 'punchcard-chart']);
const FLOW = new Set(['sankey-chart', 'flow-sankey-chart', 'chord-flow-chart', 'chord-network-chart']);
const ADVANCED_SANKEY = 'advanced-sankey-chart';
const ARC = 'arc-diagram-chart';
const DOT_STRIP = 'dot-strip-chart';
const HEAT_STRIP = 'heat-strip-chart';
/** A column that says how many fall at a value, not the value itself. */
const COUNT_NAME =
  /(^|[_\s-])(count|counts|n|freq|frequency|occurrences|tally)$|[a-z](Count|Counts|Freq|Frequency|Occurrences|Tally)$|^(count|number|num)[_\s-]?of[_\s-]/i;
/** A whole-number column that names a thing, not how many: never a count by shape. */
const NOT_A_COUNT = /(^|[_\s-])(id|code|status|year|zip)$|[a-z](Id|Code|Status|Year)$/i;
/** More cells than this (range over the smallest gap) would be hairlines: the values go onto equal steps. */
const HEAT_STRIP_MAX_CELLS = 100;
const HEAT_STRIP_STEPS = 30;
const TREEMAP = 'treemap-chart';
const MODEL = new Set([
  'partial-dependence-chart',
  'bias-variance-tradeoff-chart',
  'gini-impurity-entropy-chart',
]);

const RAW = new Set([
  ...POINTS,
  ...MODEL,
  'scatter-sparkline-chart',
  'violin-chart',
  'area-grouped-bar-chart',
  'radar-chart',
  'parallel-coordinates-chart',
]);

/**
 * Charts whose payload reads its own column names, not catalog binds. The
 * server instructions name them, so the model knows their columns matter.
 */
export const NAMED_COLUMN_CHARTS: ReadonlySet<string> = new Set([
  'status-gauge-widget',
  'loss-indicator',
  'power-path-card',
  'component-asset-card',
  'incidents-review-card',
  'asset-health-overview',
  'goal-burst',
  'goals-perimeter',
  'goals-dependency-graph',
  'bipartite-graph',
  'gantt-chart',
  'goals-insights',
  'reasoning-orchestration-graph',
]);

export function dataRolesForChart(id: string): CatalogDataRole[] {
  if (NAMED_COLUMN_CHARTS.has(id)) return [];
  if (id === 'band-utilization-chart') {
    return [
      { id: 'label', required: true },
      { id: 'y', required: true },
      { id: 'series', required: false },
    ];
  }
  if (POINTS.has(id) || MODEL.has(id)) {
    return [
      { id: 'mx', required: true },
      { id: 'my', required: true },
      { id: 'series', required: false },
    ];
  }
  if (FLOW.has(id) || id === ADVANCED_SANKEY) {
    return [
      { id: 'source', required: true },
      { id: 'target', required: true },
      { id: 'y', required: true },
    ];
  }
  if (id === ARC) {
    return [
      { id: 'source', required: true },
      { id: 'target', required: true },
      { id: 'y', required: false },
      { id: 'group', required: false },
    ];
  }
  if (id === HEAT_STRIP) {
    return [
      { id: 'label', required: true },
      { id: 'y', required: true },
    ];
  }
  if (id === DOT_STRIP) {
    return [
      { id: 'x', required: true },
      { id: 'series', required: true },
      { id: 'y', required: true },
    ];
  }
  if (GRID.has(id)) {
    return [
      { id: 'label', required: true },
      { id: 'series', required: true },
      { id: 'y', required: true },
    ];
  }
  if (id === 'parallel-coordinates-chart') {
    return [
      { id: 'y', required: true },
      { id: 'label', required: false },
    ];
  }
  if (TIME_X.has(id)) {
    return [
      { id: 'x', required: true },
      { id: 'y', required: true },
      { id: 'series', required: false },
    ];
  }
  if (LABEL_X.has(id)) {
    return [
      { id: 'label', required: true },
      { id: 'y', required: true },
      { id: 'series', required: false },
    ];
  }
  return [];
}

export function hostedChartPayload(
  id: string,
  chartType: string | undefined,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  if (rows.length === 0) return null;
  const type = resolveChartType(id, chartType, fields, rows);
  if (id === 'box-plot-chart') return boxPayload(type, fields, rows);
  if (id === 'parallel-coordinates-chart') return parallelPayload(type, fields, rows);
  if (id === ADVANCED_SANKEY) return advancedSankeyPayload(type, fields, rows);
  if (FLOW.has(id)) return flowPayload(type, fields, rows);
  if (id === ARC) return arcPayload(type, fields, rows);
  if (id === DOT_STRIP) return dotStripPayload(type, fields, rows);
  if (id === HEAT_STRIP) return heatStripPayload(type, fields, rows);
  if (id === TREEMAP) return treemapPayload(id, type, fields, rows);
  if (GRID.has(id)) return gridPayload(type, fields, rows);
  if (POINTS.has(id) || MODEL.has(id)) return pointPayload(type, fields, rows);
  return seriesPayload(id, type, fields, rows);
}

function seriesPayload(
  id: string,
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const x = present(rows, fields.x ?? fields.label) ?? inferAxis(rows, 'label');
  const y = present(rows, fields.y ?? fields.metric) ?? inferAxis(rows, 'number');
  if (!x || !y || x === y) return null;
  const series = present(rows, fields.series);
  if (!series && (id === 'line-chart' || id === 'area-chart')) {
    const melted = meltWideMetrics(id, x, y, rows);
    if (melted) return melted;
  }
  const data = RAW.has(id) ? rows : summed(rows, x, y, series);
  if (!data) return null;
  return {
    chartType,
    name: id,
    xAxe: [x],
    yAxe: [y],
    ...(series ? { groupBy: [series] } : {}),
    data,
  };
}

/**
 * Without a second category, one tile per label, as any labelled chart. With
 * one, a card per series value with a tile per label inside: the widget takes
 * the card from groupBy and nests tiles only by a subgroup field, so groupBy
 * alone would draw one tile per card and lose the labels.
 */
function treemapPayload(
  id: string,
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const series = present(rows, fields.series);
  const label = present(rows, fields.x ?? fields.label) ?? inferAxis(rows, 'label', series);
  if (!series || !label || series === label) return seriesPayload(id, chartType, fields, rows);
  const y = present(rows, fields.y ?? fields.metric) ?? inferAxis(rows, 'number');
  if (!y || y === label || y === series) return null;
  const data = summed(rows, label, y, series);
  if (!data) return null;
  return {
    chartType,
    name: id,
    xAxe: [series],
    yAxe: [y],
    groupBy: [series],
    subgroup: label,
    data,
  };
}

function pointPayload(
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const x = present(rows, fields.mx) ?? inferAxis(rows, 'number');
  const y = present(rows, fields.my) ?? inferAxis(rows, 'number', x);
  if (!x || !y || x === y) return null;
  const series = present(rows, fields.series);
  return {
    chartType,
    name: chartType,
    xAxe: [x],
    yAxe: [y],
    ...(series ? { groupBy: [series] } : {}),
    data: rows,
  };
}

function gridPayload(
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const x = present(rows, fields.label) ?? inferAxis(rows, 'label');
  const yKey = present(rows, fields.series) ?? inferAxis(rows, 'label', x);
  const value = present(rows, fields.y) ?? inferAxis(rows, 'number');
  if (!x || !yKey || !value) return null;
  return {
    chartType,
    name: chartType,
    xAxe: [x],
    yAxe: [value],
    groupBy: [yKey],
    data: rows,
  };
}

function flowPayload(
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const source = present(rows, fields.source) ?? inferAxis(rows, 'label');
  const target = present(rows, fields.target) ?? inferAxis(rows, 'label', source);
  const value = present(rows, fields.y) ?? inferAxis(rows, 'number');
  if (!source || !target || !value) return null;
  return {
    chartType,
    name: chartType,
    xAxe: [source],
    yAxe: [value],
    groupBy: [target],
    data: summed(rows, source, value, target) ?? rows,
  };
}

/** A step with more distinct values than this is an identifier, not a column of nodes. */
const ADVANCED_SANKEY_MAX_VALUES = 30;
/** The most columns drawn; the widget's header has room for about this many pickers. */
const ADVANCED_SANKEY_MAX_COLUMNS = 6;
/** Values the widget draws grey: the bucket that is not one of the named steps. */
const MUTED_VALUE = /^(other|others|unknown|n\/a)$/i;

/**
 * Every category column is a step, in the order the rows have them, and the value is the measure: the widget joins
 * each column to the next and sums repeated pairs itself. The bound source and target are always steps; other
 * category columns join them unless they hold too many distinct values to be nodes.
 */
function advancedSankeyPayload(
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const source = present(rows, fields.source) ?? inferAxis(rows, 'label');
  const target = present(rows, fields.target) ?? inferAxis(rows, 'label', source);
  const value = present(rows, fields.y) ?? inferAxis(rows, 'number');
  if (!source || !target || !value || source === target || value === source || value === target) return null;
  const numeric = new Set(numericKeys(rows));
  const bound = new Set([source, target]);
  // the bound steps always stay; the other category columns fill what is left of the cap, in row order
  let room = ADVANCED_SANKEY_MAX_COLUMNS - bound.size;
  const arrangeBy = Object.keys(rows[0]!).filter((key) => {
    if (key === value) return false;
    if (bound.has(key)) return true;
    if (room <= 0 || numeric.has(key) || distinct(rows, key) > ADVANCED_SANKEY_MAX_VALUES) return false;
    room -= 1;
    return true;
  });
  const muted = new Set<string>();
  for (const row of rows) {
    for (const key of arrangeBy) {
      const cell = String(row[key] ?? '').trim();
      if (MUTED_VALUE.test(cell)) muted.add(cell);
    }
  }
  return {
    chartType,
    name: chartType,
    arrangeBy,
    display: [value],
    ...(muted.size ? { mutedValues: [...muted] } : {}),
    data: rows,
  };
}

/**
 * Rows stay in their order: the widget lines the nodes up in the order the
 * rows first name them, and sums repeated pairs itself. Without a weight
 * every row counts once.
 */
function arcPayload(
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const source = present(rows, fields.source) ?? inferAxis(rows, 'label');
  const target = present(rows, fields.target) ?? inferAxis(rows, 'label', source);
  if (!source || !target || source === target) return null;
  const weight = present(rows, fields.y ?? fields.metric);
  const groups = sourceGroups(rows, source, present(rows, fields.group ?? fields.series));
  let data = rows;
  const xAxe = [source, target];
  if (groups) {
    // The widget gives a node the first group it is named with, and a target
    // takes its row's source group. Its own group keeps it in its place.
    const targetGroup = unusedKey(rows, `${groups.field}_target`);
    data = rows.map((row) => ({
      ...row,
      [targetGroup]: groups.of.get(String(row[target] ?? '').trim()) ?? '',
    }));
    xAxe.push(groups.field, targetGroup);
  }
  return {
    chartType,
    name: chartType,
    xAxe,
    ...(weight && weight !== source && weight !== target ? { yAxe: [weight] } : {}),
    data,
  };
}

/**
 * One row per category per period, sent as they came: the widget orders
 * dated periods in time and keeps labels in the order the rows give them.
 * A change is against the previous period, so changes are not summed.
 */
function dotStripPayload(
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const period = present(rows, fields.x ?? fields.label) ?? inferAxis(rows, 'label');
  const category = present(rows, fields.series ?? fields.group) ?? inferAxis(rows, 'label', period);
  const change = present(rows, fields.y ?? fields.metric) ?? inferAxis(rows, 'number');
  if (!period || !category || !change || new Set([period, category, change]).size < 3) return null;
  return {
    chartType,
    name: chartType,
    xAxe: [period, category],
    yAxe: [change],
    data: rows,
  };
}

/**
 * A category and a value per row, with a count when a column says how many
 * fall there: by its name, or by its shape when the rows are already counted.
 * The widget gives every distinct value a cell as wide as the smallest gap,
 * so values that would draw too many cells go onto equal steps first, with
 * their counts summed: decimals would otherwise draw thousands of hairlines.
 */
function heatStripPayload(
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const category = present(rows, fields.label ?? fields.category ?? fields.series) ?? inferAxis(rows, 'label');
  const numbers = numericKeys(rows).filter((key) => key !== category);
  const named = numbers.find((key) => COUNT_NAME.test(key.trim()));
  const bound = present(rows, fields.y ?? fields.metric);
  const value = bound && bound !== named && bound !== category ? bound : numbers.find((key) => key !== named);
  if (!category || !value) return null;
  const count = named ?? countByShape(rows, category, value, numbers);
  const data = onSteps(rows, category, value, count);
  const countKey = data === rows ? count : (count ?? unusedKey(rows, 'count'));
  return {
    chartType,
    name: chartType,
    xAxe: [category, value],
    ...(countKey ? { yAxe: [countKey] } : {}),
    data,
  };
}

/**
 * The one other number column, when the rows read as already counted: the
 * values sit on one even grid, each category and value comes once, and the
 * column holds whole numbers of zero or more. Raw samples fall off any grid or
 * repeat values within a category. Two such columns leave it open which one is
 * the count, and a name like `status` or `user_id` says it is not one, so
 * neither is taken.
 */
function countByShape(
  rows: Record<string, unknown>[],
  category: string,
  value: string,
  numbers: string[],
): string | undefined {
  const others = numbers.filter((key) => key !== value);
  if (others.length !== 1) return undefined;
  const candidate = others[0]!;
  if (NOT_A_COUNT.test(candidate.trim())) return undefined;
  const values = rows.map((row) => toNumber(row[value])).filter((n): n is number => n !== null);
  if (!onGrid(values)) return undefined;
  const pairs = new Set<string>();
  for (const row of rows) {
    const n = toNumber(row[candidate]);
    if (n === null || n < 0 || !Number.isInteger(n)) return undefined;
    const pair = `${String(row[category] ?? '').trim()}\0${toNumber(row[value])}`;
    if (pairs.has(pair)) return undefined;
    pairs.add(pair);
  }
  return candidate;
}

/** The distinct values in order and the smallest gap between two of them, the widget's cell width. */
function valueGrid(values: number[]): { sorted: number[]; gap: number } {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  let gap = Infinity;
  for (let index = 1; index < sorted.length; index += 1) gap = Math.min(gap, sorted[index]! - sorted[index - 1]!);
  return { sorted, gap };
}

/** How many cells the widget would draw: the range over the smallest gap between values. */
function cellCount(values: number[]): number {
  const { sorted, gap } = valueGrid(values);
  if (sorted.length < 2) return sorted.length;
  return Math.round((sorted[sorted.length - 1]! - sorted[0]!) / gap) + 1;
}

/** Every value a whole number of smallest gaps from the first, as counted bins are. */
function onGrid(values: number[]): boolean {
  const { sorted, gap } = valueGrid(values);
  if (sorted.length < 3) return true;
  const first = sorted[0]!;
  return sorted.every((n) => {
    const steps = (n - first) / gap;
    return Math.abs(steps - Math.round(steps)) < 1e-6;
  });
}

/** The rows as they came, or one row per category and step when there are too many values for a cell each. */
function onSteps(
  rows: Record<string, unknown>[],
  category: string,
  value: string,
  count: string | undefined,
): Record<string, unknown>[] {
  const values = rows.map((row) => toNumber(row[value])).filter((n): n is number => n !== null);
  if (cellCount(values) <= HEAT_STRIP_MAX_CELLS) return rows;
  // reduce, not spread: a spread of a very large column overflows the call stack
  const low = values.reduce((a, b) => Math.min(a, b), Infinity);
  const high = values.reduce((a, b) => Math.max(a, b), -Infinity);
  const step = niceStep((high - low) / HEAT_STRIP_STEPS);
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  const countKey = count ?? unusedKey(rows, 'count');
  const cells = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const name = String(row[category] ?? '').trim();
    const n = toNumber(row[value]);
    const weight = count ? toNumber(row[count]) : 1;
    if (!name || n === null || weight === null) continue;
    const snapped = Number((Math.round(n / step) * step).toFixed(decimals));
    const key = `${name}\0${snapped}`;
    const cell = cells.get(key);
    if (cell) cell[countKey] = (cell[countKey] as number) + weight;
    else cells.set(key, { [category]: name, [value]: snapped, [countKey]: weight });
  }
  return [...cells.values()];
}

/** 1, 2 or 5 times a power of ten, at least the raw step. */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 2, 5, 10].find((m) => m * power >= raw) ?? 10;
  return nice * power;
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * The group column, when it names one group per source: it then says where a
 * node sits on the line. A column that varies within a source describes the
 * link, not the node, so the arcs go ungrouped.
 */
function sourceGroups(
  rows: Record<string, unknown>[],
  source: string,
  field: string | undefined,
): { field: string; of: Map<string, string> } | undefined {
  if (!field || field === source) return undefined;
  const of = new Map<string, string>();
  for (const row of rows) {
    const node = String(row[source] ?? '').trim();
    const group = String(row[field] ?? '').trim();
    if (!node || !group) continue;
    const seen = of.get(node);
    if (seen !== undefined && seen !== group) return undefined;
    of.set(node, group);
  }
  return of.size > 0 ? { field, of } : undefined;
}

function boxPayload(
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const x = present(rows, fields.label) ?? inferAxis(rows, 'label');
  const y = present(rows, fields.y) ?? inferAxis(rows, 'number');
  if (!x || !y) return null;
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    const label = String(row[x] ?? '').trim();
    const value = Number(row[y]);
    if (!label || !Number.isFinite(value)) continue;
    const list = groups.get(label) ?? [];
    list.push(value);
    groups.set(label, list);
  }
  if (groups.size === 0) return null;
  const data = [...groups.entries()].map(([label, values]) => {
    const stats = fiveNumber(values);
    return { _id: { [x]: label }, ...stats };
  });
  return { chartType, name: 'box-plot-chart', xAxe: [x], yAxe: [y], data };
}

function parallelPayload(
  chartType: string,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): unknown | null {
  const label = present(rows, fields.label);
  const axes = numericKeys(rows).filter((key) => key !== label);
  if (axes.length === 0) return null;
  return {
    chartType,
    name: 'parallel-coordinates-chart',
    ...(label ? { xAxe: [label] } : {}),
    yAxe: [present(rows, fields.y) ?? axes[0]],
    uniqueValues: { axes },
    data: rows,
  };
}

function resolveChartType(
  id: string,
  chartType: string | undefined,
  fields: Record<string, string>,
  rows: Record<string, unknown>[],
): string {
  const series = present(rows, fields.series);
  const grouped = !!series && distinct(rows, series) > 1;
  if (!grouped) return chartType || id;
  if (id === 'line-chart') return 'lineGroupedChart';
  if (id === 'area-chart') return 'areaStackedChart';
  if (id === 'lollipop') return 'lollipopGroupedChart';
  if (id === 'radar-chart') return 'radarGroupedChart';
  return chartType || id;
}

function summed(
  rows: Record<string, unknown>[],
  x: string,
  y: string,
  series: string | undefined,
): Record<string, unknown>[] | null {
  if (!series) {
    const points = aggregatePoints(rows, x, y);
    if (!points) return null;
    return points.map((point) => ({ [x]: point.label, [y]: point.value }));
  }
  const sums = new Map<string, number>();
  const order: string[] = [];
  for (const row of rows) {
    const cat = String(row[x] ?? '').trim();
    const ser = String(row[series] ?? '').trim();
    const value = Number(row[y]);
    if (!cat || !ser || !Number.isFinite(value)) continue;
    const key = `${cat}\0${ser}`;
    if (!sums.has(key)) order.push(key);
    sums.set(key, (sums.get(key) ?? 0) + value);
  }
  if (order.length === 0) return null;
  return order.map((key) => {
    const split = key.indexOf('\0');
    return {
      [x]: key.slice(0, split),
      [series]: key.slice(split + 1),
      [y]: sums.get(key),
    };
  });
}

/** One row per measure, so two metric columns become two lines on the same axis. */
function meltWideMetrics(
  id: string,
  x: string,
  y: string,
  rows: Record<string, unknown>[],
): Record<string, unknown> | null {
  const metrics = numericKeys(rows).filter((key) => key !== x);
  if (!metrics.includes(y) || metrics.length < 2) return null;
  const measure = unusedKey(rows, 'measure');
  const value = unusedKey(rows, 'value');
  const data: Record<string, unknown>[] = [];
  for (const row of rows) {
    const label = String(row[x] ?? '').trim();
    if (!label) continue;
    for (const metric of metrics) {
      const raw = row[metric];
      const n = Number(raw);
      if (String(raw ?? '').trim() === '' || !Number.isFinite(n)) continue;
      data.push({ [x]: label, [measure]: metric, [value]: n });
    }
  }
  if (data.length === 0) return null;
  return {
    chartType: id === 'area-chart' ? 'areaStackedChart' : 'lineGroupedChart',
    name: id,
    xAxe: [x],
    yAxe: [value],
    groupBy: [measure],
    data,
  };
}

function unusedKey(rows: Record<string, unknown>[], base: string): string {
  const taken = new Set(Object.keys(rows[0] ?? {}));
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}${index}`)) index += 1;
  return `${base}${index}`;
}

function fiveNumber(values: number[]): Record<string, number> {
  const sorted = [...values].sort((a, b) => a - b);
  const q1 = quantile(sorted, 0.25);
  const median = quantile(sorted, 0.5);
  const q3 = quantile(sorted, 0.75);
  const min = sorted[0] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  return {
    min,
    q1,
    median,
    q3,
    max,
    smallestNonOutlier: q1,
    biggestNonOutlier: q3,
  };
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0] ?? 0;
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  if (lo === hi) return a;
  return a * (hi - index) + b * (index - lo);
}

function present(rows: Record<string, unknown>[], field: string | undefined): string | undefined {
  if (!field || !(field in rows[0]!)) return undefined;
  return field;
}

function inferAxis(
  rows: Record<string, unknown>[],
  kind: 'label' | 'number',
  skip?: string,
): string | undefined {
  for (const key of Object.keys(rows[0]!)) {
    if (key === skip) continue;
    const numeric = rows.some((row) => Number.isFinite(Number(row[key])) && row[key] !== '');
    if (kind === 'number' && numeric) return key;
    if (kind === 'label' && !numeric) return key;
  }
  return undefined;
}

function numericKeys(rows: Record<string, unknown>[]): string[] {
  return Object.keys(rows[0]!).filter((key) =>
    rows.some((row) => Number.isFinite(Number(row[key])) && String(row[key] ?? '') !== ''),
  );
}

function distinct(rows: Record<string, unknown>[], field: string): number {
  return new Set(rows.map((row) => String(row[field] ?? '').trim()).filter(Boolean)).size;
}
