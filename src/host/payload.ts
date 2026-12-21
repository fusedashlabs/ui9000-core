/**
 * The widget payload served at /v1/payload/:id: the stored chart data over the
 * defaults the dashboard's widget builder expects (mcp-ui `handlePayload`).
 */

const SEQUENTIAL_CHART_TYPES = new Set(['matrixChart', 'punchcardChart', 'sankeyChart']);

export const DEFAULT_PAYLOAD_FIELDS: Record<string, unknown> = {
  createdAt: '',
  description: '',
  insights: '',
  updatedAt: '',
  name: '',
  pageId: '',
  userId: '',
  datasetId: '',
  layout: '',
  background: '',
  legend: false,
  tooltip: false,
  search: false,
  layers: [],
  arrangeBy: [],
  display: [],
  dataFormat: {},
  timeline: false,
  terrain: false,
  isCustom: true,
  id: '',
  arranging: { hasKpi: false, widgets: ['chartWidget'], direction: 'vertical' },
};

function uniqueValuesCount(uniqueValues: unknown, groupBy: unknown): number {
  if (!uniqueValues || typeof uniqueValues !== 'object' || Array.isArray(uniqueValues)) return 0;
  const field = Array.isArray(groupBy) && typeof groupBy[0] === 'string' ? groupBy[0] : null;
  if (!field) return 0;
  const values = (uniqueValues as Record<string, unknown>)[field];
  return Array.isArray(values) ? values.length : 0;
}

export function paletteForChart(chart: Record<string, unknown>): {
  paletteId: string;
  autoRange: boolean;
} {
  const chartType = typeof chart.chartType === 'string' ? chart.chartType : '';
  if (SEQUENTIAL_CHART_TYPES.has(chartType)) {
    return { paletteId: 'SequentialColors1', autoRange: true };
  }
  const count = uniqueValuesCount(chart.uniqueValues, chart.groupBy);
  if (count <= 2) return { paletteId: 'Qualitative2Colors1', autoRange: false };
  if (count <= 4) return { paletteId: 'Qualitative4Colors', autoRange: false };
  return { paletteId: 'Qualitative12Colors', autoRange: false };
}

/** Map `aggregationFunction` is avg|sum|min|max; a layer's `analytics` is disabled|median|average. */
function mapLayerAnalytics(value: string): string {
  if (value === 'disabled' || value === 'median' || value === 'average') return value;
  return value === 'avg' ? 'average' : 'disabled';
}

function coerceLayerAnalytics(payload: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(payload.layers)) return payload;
  return {
    ...payload,
    layers: payload.layers.map((layer: unknown) => {
      if (!layer || typeof layer !== 'object' || Array.isArray(layer)) return layer;
      const record = layer as Record<string, unknown>;
      if (typeof record.analytics !== 'string') return layer;
      return { ...record, analytics: mapLayerAnalytics(record.analytics) };
    }),
  };
}

/** A stored link that is not an object chart (or a failed lookup) is returned as it is. */
export function buildWidgetPayload(
  link: Record<string, unknown>,
  found: boolean,
): Record<string, unknown> {
  const data = link.data;
  if (!found || !data || typeof data !== 'object' || Array.isArray(data)) return link;
  const chart = data as Record<string, unknown>;
  return coerceLayerAnalytics({
    ...DEFAULT_PAYLOAD_FIELDS,
    palette: paletteForChart(chart),
    ...chart,
  });
}
