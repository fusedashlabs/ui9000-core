import { describe, expect, it } from 'vitest';

import type { EngineCatalog } from '../spec/engine-catalog.js';
import type { DataProfile } from '../spec/data-profile.js';
import { INTENTS } from '../spec/intent.js';
import { classifyColumns } from '../profiler/roles.js';
import { parseCsvTable } from '../profiler/table.js';
import {
  CALL_SERVER_TOOL,
  attachDataHandle,
  readViaHandle,
  type SignedLink,
} from './data-channel.js';
import { datasetFromPayload } from './ingest-table.js';
import { loadWorkspaceCatalog } from '../catalog/load-workspace.js';
import { requestedChartFromUtterance } from '../catalog/discuss-chart.js';
import { CHART_ROLES } from '../catalog/chart-roles.js';
import {
  SHOW_WORKSPACE_DESCRIPTION,
  SHOW_WORKSPACE_INPUT_SCHEMA,
  SHOW_WORKSPACE_NAME,
  handleShowWorkspace,
  isDatasetFollowUp,
  type ShowWorkspaceContext,
  type ShowWorkspaceOk,
  type ShowWorkspaceResult,
} from './show-workspace.js';

const catalog: EngineCatalog = [
  {
    id: 'map-chart',
    intents: ['spatial'],
    allowedActions: ['hover', 'pan', 'zoom', 'resize'],
    dataRoles: [
      { id: 'geo', required: true },
      { id: 'metric', required: false },
    ],
    eligibility: [
      {
        when: 'profile.hasGeo && profile.hasMapToken',
        reason: 'Map is eligible when the profile is spatial and a token is available.',
      },
    ],
  },
  {
    id: 'bar-chart',
    intents: ['comparison'],
    allowedActions: ['hover', 'resize'],
    dataRoles: [
      { id: 'category', required: true },
      { id: 'metric', required: true },
    ],
    eligibility: [
      {
        when: 'profile.hasCategory && profile.hasNumericMetric && profile.categoryCardinality <= 30',
        reason: 'Bar compares a handful of discrete groups on one metric.',
      },
    ],
  },
  {
    id: 'kpi-widget',
    intents: ['summary'],
    allowedActions: ['resize'],
    dataRoles: [{ id: 'metric', required: true }],
    eligibility: [
      {
        when: 'profile.hasNumericMetric && profile.categoryCardinality <= 12',
        reason: 'KPI summarises a small set of numeric headlines.',
      },
    ],
  },
  {
    id: 'form',
    intents: ['form'],
    allowedActions: ['submit'],
    dataRoles: [{ id: 'fields', required: true }],
    accessibility: { nameFrom: 'form label' },
    eligibility: [
      {
        when: 'profile.allControlsLabelled && profile.controlCount >= 1',
        reason: 'Form collects labelled fields.',
      },
    ],
  },
];

const profile: DataProfile = {
  hasCategory: true,
  hasNumericMetric: true,
  categoryCardinality: 5,
  hasGeo: true,
  hasMapToken: true,
  allControlsLabelled: true,
  controlCount: 2,
  rowCount: 3,
};

const secretRows = [
  { category: 'secret-north', metric: 99 },
  { category: 'secret-south', metric: 1 },
];

function memoryChannel() {
  const store = new Map<string, unknown>();
  let seq = 0;
  return {
    signDataLink(payload: unknown): SignedLink {
      const id = `link-${++seq}`;
      store.set(id, payload);
      return { dataUrl: `https://workspace.local/v1/data-links/${id}` };
    },
    readDataLink(link: SignedLink): unknown {
      const id = link.dataUrl.split('/').pop();
      return id ? store.get(id) : undefined;
    },
    loadDataset(id: string) {
      return datasetFromPayload(store.get(id));
    },
  };
}

function context(overrides: Partial<ShowWorkspaceContext> = {}): ShowWorkspaceContext {
  const channel = memoryChannel();
  return {
    catalog,
    profile,
    payload: secretRows,
    signDataLink: channel.signDataLink,
    loadDataset: channel.loadDataset,
    ...overrides,
  };
}

function columnSession(channel: ReturnType<typeof memoryChannel>) {
  let selected: readonly string[] | undefined;
  return () =>
    context({
      signDataLink: channel.signDataLink,
      loadDataset: channel.loadDataset,
      selectedColumns: selected,
      rememberColumns: (names) => {
        selected = names ? [...names] : undefined;
      },
    });
}

function isDrawn(result: ShowWorkspaceResult): result is ShowWorkspaceOk {
  return result.ok === true;
}

function hasRowObjects(value: unknown): boolean {
  const json = JSON.stringify(value);
  return json.includes('secret-north') || json.includes('"value":99');
}

describe('show_workspace', () => {
  it('is one tool with a closed intent schema and a 2–3 KB description', () => {
    expect(SHOW_WORKSPACE_NAME).toBe('show_workspace');
    expect(SHOW_WORKSPACE_INPUT_SCHEMA.properties.intent.enum).toEqual([...INTENTS]);
    expect(SHOW_WORKSPACE_INPUT_SCHEMA.properties).not.toHaveProperty('data');
    expect(SHOW_WORKSPACE_INPUT_SCHEMA.properties).toHaveProperty('csv');
    expect(SHOW_WORKSPACE_INPUT_SCHEMA.properties).toHaveProperty('datasetId');
    expect(SHOW_WORKSPACE_INPUT_SCHEMA.properties).toHaveProperty('columns');
    expect(SHOW_WORKSPACE_INPUT_SCHEMA.additionalProperties).toBe(false);
    const bytes = new TextEncoder().encode(SHOW_WORKSPACE_DESCRIPTION).length;
    expect(bytes).toBeGreaterThanOrEqual(2048);
    expect(bytes).toBeLessThanOrEqual(3072);
    expect(SHOW_WORKSPACE_DESCRIPTION.includes('bar-chart')).toBe(false);
    expect(SHOW_WORKSPACE_DESCRIPTION.includes('network-graph')).toBe(false);
    expect(SHOW_WORKSPACE_DESCRIPTION).toContain('which group is highest or lowest');
    expect(SHOW_WORKSPACE_DESCRIPTION).not.toContain('high and low');
    expect(SHOW_WORKSPACE_DESCRIPTION).toContain('A refusal is not awaitingUser');
    expect(SHOW_WORKSPACE_DESCRIPTION).toContain('Do not replace their chart with suggestion');
    const step1 = SHOW_WORKSPACE_DESCRIPTION.indexOf('1. Read the table');
    const step2 = SHOW_WORKSPACE_DESCRIPTION.indexOf('2. Classify the columns');
    const step3 = SHOW_WORKSPACE_DESCRIPTION.indexOf('3. Pass utterance');
    const step4 = SHOW_WORKSPACE_DESCRIPTION.indexOf('4. Draw the chart they named');
    const step5 = SHOW_WORKSPACE_DESCRIPTION.indexOf('5. If the named chart cannot be drawn');
    expect(step1).toBeGreaterThan(-1);
    expect(step1).toBeLessThan(step2);
    expect(step2).toBeLessThan(step3);
    expect(step3).toBeLessThan(step4);
    expect(step4).toBeLessThan(step5);
  });

  it('refuses args that smuggle data rows', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', data: secretRows },
      context(),
    );
    expect(result).toMatchObject({ ok: false, code: 'rows_in_args' });
    expect(hasRowObjects(result)).toBe(false);
  });

  it('draws a named bar when the groups sit in a region column', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'region,sales\nChina,12900000\nEurope,4300000\nNorth America,1800000\nRest of World,1700000',
        utterance: 'Compare 2025 EV sales by region as a bar chart.',
        requestedChart: 'bar chart',
      },
      context({
        signDataLink: channel.signDataLink,
        loadDataset: channel.loadDataset,
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.spec.binds).toEqual([
      { role: 'category', field: 'region' },
      { role: 'metric', field: 'sales' },
    ]);
    expect(result.suggestion).toBeUndefined();
    expect(result.suggestionWhy).toBeUndefined();
    expect(result.chartWhy).toContain('is the chart for this group');
    expect(result.chartWhy).not.toContain('Drawing it');
    expect(JSON.stringify(result)).not.toContain('China');
    expect(JSON.stringify(result)).not.toContain('awaitingUser');
    const widget = await readViaHandle(result.spec, channel.readDataLink);
    expect(widget).toMatchObject({
      chartType: 'barChart',
      xAxe: ['region'],
      yAxe: ['sales'],
      data: [
        { region: 'China', sales: 12900000 },
        { region: 'Europe', sales: 4300000 },
        { region: 'North America', sales: 1800000 },
        { region: 'Rest of World', sales: 1700000 },
      ],
    });
  });

  it('still maps a country column when the intent is spatial', async () => {
    const result = await handleShowWorkspace(
      { intent: 'spatial', csv: 'country,incidents\nFR,12\nDE,11\n' },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('map-chart');
    expect(result.spec.binds).toEqual([
      { role: 'geo', field: 'country' },
      { role: 'metric', field: 'incidents' },
    ]);
  });

  it('profiles a pasted csv instead of the server demo table', async () => {
    const remembered: string[] = [];
    const result = await handleShowWorkspace(
      { intent: 'comparison', csv: 'team,score\nAlpha,10\nBeta,20\nGamma,5\n' },
      context({
        rememberTable: (table) => {
          remembered.push(table.columns.map((column) => column.name).join(','));
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.spec.binds).toEqual([
      { role: 'category', field: 'team' },
      { role: 'metric', field: 'score' },
    ]);
    expect(result.datasetId).toBe('link-1');
    expect(result.rowCount).toBe(3);
    expect(result.columns).toEqual(['team', 'score']);
    expect(JSON.stringify(result)).not.toContain('Alpha');
    expect(remembered).toEqual(['team,score']);
  });

  it('reuses datasetId without the csv body', async () => {
    const ctx = context();
    const first = await handleShowWorkspace(
      { intent: 'comparison', csv: 'team,score\nAlpha,10\nBeta,20\n' },
      ctx,
    );
    expect(isDrawn(first)).toBe(true);
    if (!isDrawn(first)) return;
    const second = await handleShowWorkspace(
      { intent: 'summary', datasetId: first.datasetId },
      ctx,
    );
    expect(isDrawn(second)).toBe(true);
    if (!isDrawn(second)) return;
    expect(second.spec.component).toBe('kpi-widget');
    expect(second.columns).toEqual(['team', 'score']);
    expect(JSON.stringify(second)).not.toContain('Alpha');
  });

  it('draws a status gauge when a health score sits beside other measures', async () => {
    const result = await handleShowWorkspace(
      { intent: 'summary', csv: 'unitHealth,txPower,temp\n72.8,28,68\n' },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('status-gauge-widget');
  });

  it('keeps a KPI when the only number is not a health score', async () => {
    const result = await handleShowWorkspace(
      { intent: 'summary', csv: 'txPower,temp\n28,68\n' },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('kpi-widget');
  });

  it('still draws a loss indicator when Jev stopped on the KPI card', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'summary',
        utterance: 'Summarise electrical loss.',
        csv: 'label,value,unit,min,max,okTo,warningTo,trend\nElectrical Loss,24.3,%,0,30,10,20,down\n',
      },
      context({
        askJev: async () => ({
          answers: {
            chart: { type: 'choice', choice: 'kpi-widget', confidence: 0.9 },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('loss-indicator');
    expect(result.chartType).toBe('lossIndicator');
    expect(result.trace.chosen).toMatchObject({ by: 'engine' });
  });

  it('draws a loss indicator when one metric already has a scale and thresholds', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'summary',
        csv: 'label,value,unit,min,max,okTo,warningTo,trend\nElectrical Loss,24.3,%,0,30,10,20,down\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('loss-indicator');
    expect(result.chartType).toBe('lossIndicator');
  });

  it('draws a loss indicator when a health score has only its own scale', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'summary',
        csv: 'unitHealth,min,max,okTo\n72.8,0,100,80\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('loss-indicator');
    expect(result.chartType).toBe('lossIndicator');
  });

  it('keeps a dial when a health score sits beside other measures', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'summary',
        csv: 'unitHealth,txPower,min,max,okTo\n72.8,28,0,100,80\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('status-gauge-widget');
  });

  it('keeps a KPI for a plain number without a threshold scale', async () => {
    const result = await handleShowWorkspace(
      { intent: 'summary', csv: 'loss\n24.3\n' },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('kpi-widget');
  });

  it('draws status cards when the gauge is requested without a health score', async () => {
    const result = await handleShowWorkspace(
      { intent: 'summary', requestedChart: 'statusGaugeWidget', csv: 'txPower,temp\n28,68\n' },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('status-gauge-widget');
  });

  const POWER_PATH_CSV = [
    'asset,metric,value,unit,status,points,fault',
    '5G-TX-303,Electricity Health,69.9,%,Critical,72.8 74.3 70.8 69.9,Critical fault detected · Circuit L2',
    '5G-TX-303,Input Voltage,48.1,V,Stable,,',
    '5G-TX-303,Output Voltage,36.4,V,Critical,,',
    '5G-TX-303,Power Loss,24.3,%,High,,',
    '5G-TX-303,Connector Temperature,63,°C,Critical,,',
  ].join('\n');

  it('draws the power path card when a health score sits beside metrics that each have a status', async () => {
    const result = await handleShowWorkspace({ intent: 'summary', csv: POWER_PATH_CSV }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('power-path-card');
    expect(result.chartType).toBe('powerPathCard');
  });

  it('draws the power path card without a fault or points', async () => {
    const csv = [
      'asset,metric,value,unit,status',
      '5G-TX-303,Electricity Health,69.9,%,',
      '5G-TX-303,Input Voltage,48.1,V,Stable',
      '5G-TX-303,Output Voltage,36.4,V,Critical',
    ].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('power-path-card');
  });

  it('keeps the dial when the metrics beside the health score have no status', async () => {
    const csv = [
      'asset,metric,value,unit',
      '5G-TX-303,Electricity Health,69.9,%',
      '5G-TX-303,Input Voltage,48.1,V',
      '5G-TX-303,Output Voltage,36.4,V',
    ].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('status-gauge-widget');
  });

  it('keeps the dial when the health row asks for a gauge', async () => {
    const csv = [
      'metric,value,unit,status,role',
      'Electricity Health,69.9,%,,gauge',
      'Input Voltage,48.1,V,Stable,',
      'Output Voltage,36.4,V,Critical,',
    ].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('status-gauge-widget');
  });

  it('keeps a KPI when metrics have a status but no health score exists', async () => {
    const csv = [
      'metric,value,unit,status',
      'Input Voltage,48.1,V,Stable',
      'Output Voltage,36.4,V,Critical',
    ].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('kpi-widget');
  });

  it('draws a named power path card without inventing the health score', async () => {
    const csv = ['metric,value,unit,status', 'Input Voltage,48.1,V,Stable', 'Output Voltage,36.4,V,Critical'].join(
      '\n',
    );
    const result = await handleShowWorkspace(
      { intent: 'summary', requestedChart: 'powerPathCard', csv },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('power-path-card');
    expect(JSON.stringify(result)).not.toContain('"health"');
  });

  const COMPONENT_ASSET_CSV = [
    'name,asset_id,image,metric,value,unit,delta,reference,points',
    'Sector A1 Antenna,RTX-3090,https://assets.example/sector-antenna.png,Packet loss,1.02,%,0.8,vs 30m ago,2.4 1.9 1.4 1.02',
  ].join('\n');

  it('draws the component asset card for one asset with its id and one metric', async () => {
    const result = await handleShowWorkspace({ intent: 'summary', csv: COMPONENT_ASSET_CSV }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('component-asset-card');
    expect(result.chartType).toBe('componentAssetCard');
  });

  it('draws the component asset card without an image, a delta, or a trend', async () => {
    const csv = ['name,asset_id,metric,value,unit', 'Sector A1 Antenna,RTX-3090,Packet loss,1.02,%'].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('component-asset-card');
  });

  it('keeps a plain number as a KPI', async () => {
    const csv = ['id,packet_loss', '1,1.02'].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('kpi-widget');
  });

  it('keeps a KPI when one asset has several metrics and no health score', async () => {
    const csv = ['asset_id,metric,value,unit', 'RTX-3090,Packet loss,1.02,%', 'RTX-3090,Latency,14,ms'].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('kpi-widget');
  });

  it('keeps the dial when one asset has a health score beside other measures', async () => {
    const csv = [
      'asset_id,metric,value,unit',
      'RTX-3090,Electricity Health,69.9,%',
      'RTX-3090,Input Voltage,48.1,V',
    ].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('status-gauge-widget');
  });

  it('keeps the loss indicator when the asset metric sits on a scale with thresholds', async () => {
    const csv = [
      'asset_id,metric,value,unit,min,max,warning_to,critical_to',
      'RTX-3090,Packet loss,1.02,%,0,5,2,5',
    ].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('loss-indicator');
  });

  it('draws a named component asset card without inventing the id', async () => {
    const csv = ['metric,value,unit', 'Packet loss,1.02,%'].join('\n');
    const result = await handleShowWorkspace(
      { intent: 'summary', requestedChart: 'componentAssetCard', csv },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('component-asset-card');
    expect(JSON.stringify(result)).not.toContain('"assetId"');
  });

  const INCIDENTS_CSV = ['status,incidents,radius_km', 'Active,89,5', 'In progress,46,5', 'Total,102,5'].join('\n');

  it('draws the incidents review card for incident counts by state', async () => {
    const result = await handleShowWorkspace({ intent: 'summary', csv: INCIDENTS_CSV }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('incidents-review-card');
    expect(result.chartType).toBe('incidentsReviewCard');
    expect(result.spec.component).not.toMatch(/bar|pie|donut/);
  });

  it('draws the incidents review card from one row of incident columns, without a filter', async () => {
    const csv = ['active_incidents,in_progress_incidents,total_incidents', '89,46,102'].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('incidents-review-card');
  });

  it('draws the incidents review card for four states', async () => {
    const csv = ['incident_state,count', 'New,14', 'Active,89', 'In progress,46', 'Resolved,31'].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('incidents-review-card');
  });

  const BURST_CSV = [
    'resource_group,kind,agents,blocked,healthy,held,calls,p50_ms,p95_ms',
    'SYSTEM,system,842,94,1246,94,5400,240,700',
    'APP,app,,,8931,0,3300,,',
    'MODEL,model,,,40,0,900,900,2100',
  ].join('\n');

  it('draws the goal burst for one goal\'s resource groups with their calls and answer times', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'summary', csv: BURST_CSV },
      context({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('goal-burst');
    expect(result.chartType).toBe('goalBurst');
    expect(result.chartWhy).toContain('how long its calls take and where they are held up');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as {
      chartType: string;
      goal: unknown;
      categories: { name: string; latency?: unknown }[];
    };
    expect(widget.chartType).toBe('goalBurst');
    expect(widget.goal).toEqual({ total: 842, blocked: 94 });
    expect(widget.categories.map((category) => [category.name, category.latency])).toEqual([
      ['SYSTEM', { p50: '240ms', p95: '700ms' }],
      ['APP', undefined],
      ['MODEL', { p50: '900ms', p95: '2100ms' }],
    ]);
  });

  it('keeps the asset health overview for the same rows without answer times', async () => {
    const csv = BURST_CSV.split('\n')
      .map((line) => line.split(',').slice(0, 7).join(','))
      .join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('asset-health-overview');
  });

  it('keeps plain headline numbers as a KPI', async () => {
    for (const csv of [
      ['active,in_progress,total', '89,46,102'].join('\n'),
      ['status,count', 'Pending,12', 'Shipped,30'].join('\n'),
      ['incidents', '102'].join('\n'),
    ]) {
      const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
      expect(isDrawn(result), csv).toBe(true);
      if (!isDrawn(result)) return;
      expect(result.spec.component, csv).toBe('kpi-widget');
    }
  });

  it('keeps a KPI when incident counts split by another dimension', async () => {
    const csv = ['region,status,incidents', 'North,Active,10', 'South,Active,12', 'North,In progress,4'].join('\n');
    const result = await handleShowWorkspace({ intent: 'summary', csv }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).not.toBe('incidents-review-card');
  });

  it('still draws the dial for a health score beside other measures', async () => {
    const result = await handleShowWorkspace(
      { intent: 'summary', csv: 'unitHealth,txPower,temp\n72.8,28,68\n' },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('status-gauge-widget');
  });

  it('refuses csv and datasetId together', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', csv: 'a,b\n1,2\n', datasetId: 'x' },
      context(),
    );
    expect(result).toMatchObject({ ok: false, code: 'invalid_ingest' });
  });

  it('returns spec and summary without row objects', async () => {
    const result = await handleShowWorkspace({ intent: 'comparison' }, context());
    expect(result.ok).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartType).toBe('barChart');
    expect(result.spec.binds).toEqual([
      { role: 'category', field: 'category' },
      { role: 'metric', field: 'metric' },
    ]);
    expect(result.summary.includes('secret-north')).toBe(false);
    expect(hasRowObjects(result)).toBe(false);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('does not bind the category field again as series', async () => {
    const withSeries = catalog.map((entry) =>
      entry.id === 'bar-chart'
        ? {
            ...entry,
            dataRoles: [
              { id: 'category', required: true },
              { id: 'metric', required: true },
              { id: 'series', required: false },
            ],
          }
        : entry,
    );
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'pharmacy,compensated_sum\nA,10\nB,20\n',
      },
      context({ catalog: withSeries }),
    );
    expect(result.ok).toBe(true);
    if (!isDrawn(result)) return;
    const binds = result.spec.binds ?? [];
    const fields = Array.isArray(binds) ? binds.map((item) => item.field) : [];
    expect(new Set(fields).size).toBe(fields.length);
    expect(result.spec.binds).toEqual([
      { role: 'category', field: 'pharmacy' },
      { role: 'metric', field: 'compensated_sum' },
    ]);
  });

  it('refuses a required series role when the only category field is already the x axis', async () => {
    const withSeries = catalog.map((entry) =>
      entry.id === 'bar-chart'
        ? {
            ...entry,
            dataRoles: [
              { id: 'category', required: true },
              { id: 'series', required: true },
              { id: 'metric', required: true },
            ],
          }
        : entry,
    );
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'pharmacy,compensated_sum\nA,10\nB,20\n',
      },
      context({ catalog: withSeries }),
    );
    expect(result).toMatchObject({ ok: false, code: 'missing_binds' });
  });

  it('picks different components for four intents without an LLM', async () => {
    const winners = [];
    const countries = parseCsvTable('country,incidents\nFR,12\nDE,11\n');
    for (const intent of ['spatial', 'comparison', 'summary', 'form'] as const) {
      const result = await handleShowWorkspace(
        { intent },
        intent === 'spatial'
          ? context({
              fields: ['country', 'incidents'],
              classified: classifyColumns(countries).columns,
              payload: [
                { country: 'FR', incidents: '12' },
                { country: 'DE', incidents: '11' },
              ],
            })
          : context(),
      );
      expect(isDrawn(result)).toBe(true);
      if (isDrawn(result)) winners.push(result.spec.component);
    }
    expect(winners).toEqual(['map-chart', 'bar-chart', 'kpi-widget', 'form']);
    const form = await handleShowWorkspace({ intent: 'form' }, context());
    expect(isDrawn(form)).toBe(true);
    if (isDrawn(form)) expect(form.chartType).toBe('customWidget');
  });

  it('holds approval-bar and leaves spatial hover unheld', async () => {
    const approvalCatalog: EngineCatalog = [
      ...catalog,
      {
        id: 'approval-bar',
        intents: ['form'],
        allowedActions: ['approve', 'reject'],
        dataRoles: [{ id: 'proposal', required: true }],
        eligibility: [
          {
            when: 'profile.hasEntityId',
            reason: 'Approval bar proposes an action on an entity.',
          },
        ],
      },
    ];
    const held = await handleShowWorkspace(
      { intent: 'form' },
      context({
        catalog: approvalCatalog,
        profile: { ...profile, hasEntityId: true, allControlsLabelled: false, controlCount: 0 },
        fields: ['claim'],
      }),
    );
    expect(isDrawn(held)).toBe(true);
    if (!isDrawn(held)) return;
    expect(held.spec.component).toBe('approval-bar');
    expect(held.summary.startsWith('approval bar for form')).toBe(true);
    expect(held.summary).not.toContain('this chart');
    expect(held.trace.outcome).toBe('held');
    expect(held.proposal).toMatchObject({
      action: 'approve',
      preview: 'Preview approve. This is not an execution.',
    });
    expect(held.proposal?.id).toBe('proposal:approve');
    expect(held.trace.proposal).toEqual(held.proposal);
    expect(held.trace.proposals.map((item) => item.action)).toEqual(['approve', 'reject']);
    expect(JSON.stringify(held.trace)).not.toContain('secret-north');

    const countries = parseCsvTable('country,incidents\nFR,12\nDE,11\n');
    const spatial = await handleShowWorkspace(
      { intent: 'spatial' },
      context({
        fields: ['country', 'incidents'],
        classified: classifyColumns(countries).columns,
        payload: [
          { country: 'FR', incidents: '12' },
          { country: 'DE', incidents: '11' },
        ],
      }),
    );
    expect(isDrawn(spatial)).toBe(true);
    if (!isDrawn(spatial)) return;
    expect(spatial.spec.component).toBe('map-chart');
    expect(spatial.proposal).toBeUndefined();
    expect(spatial.trace.outcome).toBe('rendered');
    expect(spatial.trace.risk.map((item) => item.band)).toEqual(['low', 'low', 'low', 'low']);
  });
});

describe('data channel', () => {
  it('puts a handle on the spec instead of data rows', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({ signDataLink: channel.signDataLink, payload: secretRows }),
    );
    expect(result.ok).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.dataUrl).toMatch(/^https:\/\/workspace\.local\/v1\/data-links\//);
    expect(result.spec.callServerTool).toBe(CALL_SERVER_TOOL);
    expect(result.spec).not.toHaveProperty('data');
    expect(hasRowObjects(result)).toBe(false);

    const rows = await readViaHandle(result.spec, channel.readDataLink);
    expect(rows).toMatchObject({
      chartType: 'barChart',
      data: secretRows,
    });
  });

  it('does not copy payload onto the spec when attaching a handle', async () => {
    const channel = memoryChannel();
    const attached = await attachDataHandle(
      { component: 'bar-chart' },
      secretRows,
      channel.signDataLink,
    );
    expect(attached.ok).toBe(true);
    if (!attached.ok) return;
    expect(attached.spec.dataUrl).toBeTruthy();
    expect(attached.spec.callServerTool).toBe(CALL_SERVER_TOOL);
    expect(hasRowObjects(attached.spec)).toBe(false);
    expect(await readViaHandle(attached.spec, channel.readDataLink)).toEqual(secretRows);
  });

  it('refuses a dataUrl that embeds the payload', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({
        signDataLink: (payload) => ({
          dataUrl: `https://workspace.local/v1/data-links?payload=${encodeURIComponent(JSON.stringify(payload))}`,
        }),
      }),
    );
    expect(result).toMatchObject({ ok: false, code: 'leaky_handle' });
    expect(hasRowObjects(result)).toBe(false);
  });

  it('refuses a dataUrl with extra query keys even if they are not JSON', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({
        signDataLink: () => ({
          dataUrl: 'https://workspace.local/v1/data-links/abc?payload=YmFzZTY0',
        }),
      }),
    );
    expect(result).toMatchObject({ ok: false, code: 'leaky_handle' });
  });

  it('accepts an opaque handle with HMAC query keys', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({
        signDataLink: () => ({
          dataUrl: 'https://workspace.local/v1/data-links/abc?sig=deadbeef&exp=1',
        }),
      }),
    );
    expect(result.ok).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.dataUrl).toBe('https://workspace.local/v1/data-links/abc?sig=deadbeef&exp=1');
  });
});

describe('show_workspace fail-closed', () => {
  it('refuses an unknown intent', async () => {
    const result = await handleShowWorkspace({ intent: 'pie' }, context());
    expect(result).toMatchObject({ ok: false, code: 'unknown_intent' });
  });

  it('distinguishes a missing signer from a signer failure', async () => {
    const missing = await handleShowWorkspace(
      { intent: 'comparison' },
      context({ signDataLink: true as unknown as ShowWorkspaceContext['signDataLink'] }),
    );
    expect(missing).toMatchObject({ ok: false, code: 'missing_signer' });

    const failed = await handleShowWorkspace(
      { intent: 'comparison' },
      context({ signDataLink: async () => ({ dataUrl: '' }) }),
    );
    expect(failed).toMatchObject({ ok: false, code: 'signer_failed' });
  });

  it('refuses when required data roles have too few field names', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({ fields: ['severity'] }),
    );
    expect(result).toMatchObject({ ok: false, code: 'missing_binds' });
  });

  it('refuses non-string field names instead of throwing', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({ fields: [123, 'count'] as unknown as string[] }),
    );
    expect(result).toMatchObject({ ok: false, code: 'missing_binds' });
  });

  it('does not sign rows when the chosen chart cannot be built', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({
        fields: ['severity', 'count'],
        payload: [{ region: 'secret-north', value: 99 }],
      }),
    );
    expect(result).toMatchObject({ ok: false, code: 'chart_unbuilt' });
    expect(hasRowObjects(result)).toBe(false);
  });

  it('binds caller field names onto required catalog roles', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({
        fields: ['severity', 'count'],
        payload: [
          { severity: 'high', count: 3 },
          { severity: 'low', count: 1 },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.binds).toEqual([
      { role: 'category', field: 'severity' },
      { role: 'metric', field: 'count' },
    ]);
    expect(hasRowObjects(result)).toBe(false);
  });

  it('binds profiler columns onto catalog roles, not CSV order', async () => {
    const table = parseCsvTable('id,country,team,incidents\nINC-001,FR,Search,22\n');
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({
        fields: table.columns.map((column) => column.name),
        classified: classifyColumns(table).columns,
        payload: [{ id: 'INC-001', country: 'FR', team: 'Search', incidents: '22' }],
        profile: {
          ...profile,
          hasGeo: true,
          hasEntityId: true,
          categoryCardinality: 1,
          rowCount: 1,
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.binds).toEqual([
      { role: 'category', field: 'team' },
      { role: 'metric', field: 'incidents' },
    ]);
    expect(result.chartType).toBe('barChart');
  });

  it('binds optional map metric when the profiler found one', async () => {
    const table = parseCsvTable('country,incidents\nFR,12\nDE,11\n');
    const result = await handleShowWorkspace(
      { intent: 'spatial' },
      context({
        fields: table.columns.map((column) => column.name),
        classified: classifyColumns(table).columns,
        payload: [
          { country: 'FR', incidents: '12' },
          { country: 'DE', incidents: '11' },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('map-chart');
    expect(result.spec.binds).toEqual([
      { role: 'geo', field: 'country' },
      { role: 'metric', field: 'incidents' },
    ]);
  });

  it('refuses a choropleth whose regions match no boundary', async () => {
    const table = parseCsvTable('country,incidents\nNotACountry,12\nAlsoNo,11\n');
    const result = await handleShowWorkspace(
      { intent: 'spatial' },
      context({
        fields: table.columns.map((column) => column.name),
        classified: classifyColumns(table).columns,
        payload: [
          { country: 'NotACountry', incidents: '12' },
          { country: 'AlsoNo', incidents: '11' },
        ],
      }),
    );
    expect(result).toMatchObject({ ok: false, code: 'map_unrenderable' });
  });

  it('draws the next chart when a shaped map matches no region', async () => {
    const table = parseCsvTable('team,country,incidents\nAlpha,NotACountry,12\nBeta,AlsoNo,11\n');
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        utterance: 'Show a map of incidents.',
        requestedChart: 'map',
      },
      context({
        fields: table.columns.map((column) => column.name),
        classified: classifyColumns(table).columns,
        payload: [
          { team: 'Alpha', country: 'NotACountry', incidents: '12' },
          { team: 'Beta', country: 'AlsoNo', incidents: '11' },
        ],
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartWhy).toContain('map region');
    expect(result.chartWhy).toContain('bar chart (compare discrete groups on one metric)');
    expect(result.chartWhy).not.toMatch(/[a-z]-chart/);
  });

  it('binds histogram distribution to the profiler metric column', async () => {
    const table = parseCsvTable('score\n1\n4\n4\n8\n');
    const result = await handleShowWorkspace(
      { intent: 'comparison' },
      context({
        catalog: [
          {
            id: 'histogram-chart',
            intents: ['comparison'],
            allowedActions: ['hover', 'resize'],
            dataRoles: [{ id: 'distribution', required: true }],
            chartTypeKeys: ['histogramChart'],
            eligibility: [
              {
                when: 'profile.hasNumericMetric',
                reason: 'Histogram bins a numeric column.',
              },
            ],
          },
        ],
        fields: table.columns.map((column) => column.name),
        classified: classifyColumns(table).columns,
        payload: [{ score: '1' }, { score: '4' }, { score: '4' }, { score: '8' }],
        profile: {
          hasNumericMetric: true,
          rowCount: 4,
          hasCategory: false,
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('histogram-chart');
    expect(result.spec.binds).toEqual([{ role: 'distribution', field: 'score' }]);
    expect(result.chartType).toBe('histogramChart');
  });

  it('charts message data on the columns the user named', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'bar',
        csv: 'team,score,note\nAlpha,10,ignore\nBeta,4,ignore\n',
        columns: ['team', 'score'],
      },
      context({
        signDataLink: channel.signDataLink,
        loadDataset: channel.loadDataset,
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.columns).toEqual(['team', 'score']);
    expect(result.spec.binds).toEqual([
      { role: 'category', field: 'team' },
      { role: 'metric', field: 'score' },
    ]);
    expect(JSON.stringify(result)).not.toContain('ignore');
    expect(channel.loadDataset(result.datasetId ?? '')?.columns).toEqual(['team', 'score', 'note']);
    const widget = await readViaHandle(result.spec, channel.readDataLink);
    expect(JSON.stringify(widget)).not.toContain('ignore');
    expect(JSON.stringify(widget)).not.toContain('note');
  });

  it('keeps named columns when the next call reuses datasetId', async () => {
    const channel = memoryChannel();
    const session = columnSession(channel);
    const first = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'sankey',
        csv: 'team,score,note\nAlpha,10,ignore\nBeta,4,ignore\n',
        columns: ['team', 'score'],
      },
      session(),
    );
    expect(isDrawn(first)).toBe(true);
    if (!isDrawn(first)) return;
    expect(first.columns).toEqual(['team', 'score']);
    expect(first.spec.component).toBe('bar-chart');

    const second = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'bar',
        datasetId: first.datasetId,
      },
      session(),
    );
    expect(isDrawn(second)).toBe(true);
    if (!isDrawn(second)) return;
    expect(second.columns).toEqual(['team', 'score']);
    expect(second.spec.binds).toEqual([
      { role: 'category', field: 'team' },
      { role: 'metric', field: 'score' },
    ]);
    const widget = await readViaHandle(second.spec, channel.readDataLink);
    expect(JSON.stringify(widget)).not.toContain('ignore');
    expect(JSON.stringify(second)).not.toContain('ignore');
  });

  it('uses the whole table when a new csv omits columns', async () => {
    const channel = memoryChannel();
    const session = columnSession(channel);
    await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'team,score,note\nAlpha,10,x\nBeta,4,y\n',
        columns: ['team', 'score'],
      },
      session(),
    );
    const next = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'team,score,note\nAlpha,10,x\nBeta,4,y\n',
      },
      session(),
    );
    expect(isDrawn(next)).toBe(true);
    if (!isDrawn(next)) return;
    expect(next.columns).toEqual(['team', 'score', 'note']);
  });

  it('limits an already loaded table to the named columns', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', requestedChart: 'bar', columns: ['team', 'score'] },
      context({
        payload: [
          { team: 'Alpha', score: 10, note: 'secret-cell' },
          { team: 'Beta', score: 4, note: 'other' },
        ],
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.columns).toEqual(['team', 'score']);
    expect(result.spec.binds).toEqual([
      { role: 'category', field: 'team' },
      { role: 'metric', field: 'score' },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret-cell');
  });

  it('refuses a column the table does not have', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'region,sales\nNorth,10\n',
        columns: ['region', 'missing'],
      },
      context(),
    );
    expect(result).toMatchObject({ ok: false, code: 'invalid_args' });
    expect(JSON.stringify(result)).not.toContain('North');
  });

  it('refuses a name that matches two headers', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'Team,team,score\nA,B,1\nC,D,2\n',
        columns: ['TEAM'],
      },
      context(),
    );
    expect(result).toMatchObject({ ok: false, code: 'invalid_args' });
    if (result.ok) return;
    expect(result.reason).toContain('Team');
    expect(result.reason).toContain('team');
  });

  it('keeps the exact header when another header differs only by case', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'bar',
        csv: 'Team,team,score\nA,B,1\nC,D,2\n',
        columns: ['Team', 'score'],
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.columns).toEqual(['Team', 'score']);
    expect(result.spec.binds).toEqual([
      { role: 'category', field: 'Team' },
      { role: 'metric', field: 'score' },
    ]);
  });

  it('draws a band when the same shares repeat once per entity', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'sector,band,share\nA1,Low,22\nA1,Medium,48\nA1,High,30\nB1,Low,18\nB1,Medium,52\nB1,High,30\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('band-utilization-chart');
    expect(result.chartType).toBe('bandUtilizationChart');
    expect(result.spec.binds).toEqual([
      { role: 'label', field: 'sector' },
      { role: 'y', field: 'share' },
      { role: 'series', field: 'band' },
    ]);
  });

  it('draws the share column when an earlier number is not the whole', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'sector,band,weight,share\nA1,Low,1,22\nA1,Medium,2,48\nA1,High,3,30\nB1,Low,4,18\nB1,Medium,5,52\nB1,High,6,30\n',
      },
      context({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('band-utilization-chart');
    const widget = await readViaHandle(result.spec, channel.readDataLink);
    expect(widget).toMatchObject({
      chartType: 'bandUtilizationChart',
      yAxe: ['sector'],
      xAxe: ['share'],
      groupBy: ['band'],
    });
    expect(JSON.stringify(widget)).not.toContain('weight');
  });

  it('keeps a bar when the same categories do not sum to a whole', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'sector,band,count\nA1,Low,22\nA1,Medium,48\nA1,High,10\nB1,Low,18\nB1,Medium,40\nB1,High,30\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
  });

  it('draws the named band chart', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'band utilization',
        csv: 'sector,band,share\nA1,Low,22\nA1,Medium,48\nA1,High,30\nB1,Low,18\nB1,Medium,52\nB1,High,30\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('band-utilization-chart');
    expect(result.chartType).toBe('bandUtilizationChart');
  });

  it('draws a pie when the user asks for shares of a small category table', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'pie',
        csv: 'team,score\nAlpha,10\nBeta,4\nGamma,6\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('pie-chart');
    expect(result.chartType).toBe('pieChart');
    expect(result.spec.binds).toEqual([
      { role: 'label', field: 'team' },
      { role: 'y', field: 'score' },
    ]);
  });

  it('draws the chart the user named and only suggests a closer fit', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'sankey',
        csv: 'from_team,to_team,moves\nA,B,10\nB,C,4\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('sankey-chart');
    expect(result.suggestion).toBe('bar-chart');
    expect(result.chartWhy).toContain('Drawing it');
    expect(result.chartWhy).toContain('suggestion');
    expect(hasRowObjects(result)).toBe(false);
  });

  it('still draws the named chart when confirm is set', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'sankey',
        confirm: true,
        csv: 'from_team,to_team,moves\nA,B,10\nB,C,4\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('sankey-chart');
    expect(result.suggestion).toBe('bar-chart');
  });

  /** The real engine catalog, so network-graph is the graph family's main drawing. */
  const graphContext = (overrides: Partial<ShowWorkspaceContext> = {}) =>
    context({ catalog: loadWorkspaceCatalog(), ...overrides });

  const AGENTS_CSV = [
    'agent_id,goal,state,reason,blocker',
    'agent-01,Incident Response,healthy,,',
    'agent-02,Incident Response,healthy,,',
    'agent-03,Incident Response,failed,Pager integration returns 503,',
    'agent-04,Incident Response,healthy,,',
    'agent-05,Incident Response,blocked,Escalation needs on-call sign-off,human',
    'agent-06,Incident Response,degraded,Slow ticket enrichment,',
    'agent-07,Incident Response,healthy,,',
    'agent-08,Incident Response,healthy,,',
    'agent-09,Incident Response,failed,Pager integration returns 503,',
    'agent-10,Incident Response,healthy,,',
  ].join('\n');

  it('draws the goals perimeter for agents around a shared goal', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'graph', csv: AGENTS_CSV },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('goals-perimeter');
    expect(result.chartType).toBe('goalsPerimeter');
    expect(result.trace.chosen?.id).toBe('goals-perimeter');
    expect(result.chartWhy).toContain('perimeter and population health');
    expect(result.chartWhy).toContain('goals perimeter (monitor many agents around a shared goal');
    const widget = await readViaHandle(result.spec, channel.readDataLink);
    expect(widget).toMatchObject({
      chartType: 'goalsPerimeter',
      goals: [{ name: 'Incident Response' }],
      exceptionCount: 4,
    });
    const agents = (widget as { agents: { id: string; state: string }[] }).agents;
    expect(agents).toHaveLength(10);
    expect(agents.find((agent) => agent.id === 'agent-05')).toEqual({
      id: 'agent-05',
      state: 'blocked',
      goal: 'Incident Response',
      reason: 'Escalation needs on-call sign-off',
      blocker: 'human',
    });
  });

  /** The Agent operations board: one row per goal and resource group, every goal with its agents by state. */
  const BOARD_CSV = [
    'goal_code,goal,goal_status,agents,healthy,idle,awaiting,blocked,failed,degraded,progress,burn,resource_group,kind,state,calls,held,detail',
    'G-014,Perimeter Watch,on track,1108,1070,19,19,,,,88%,1.1,Camera,camera,degraded,14200,0,"7% of streams throttled, 2% blocked by R-047"',
    'G-014,Perimeter Watch,on track,1108,1070,19,19,,,,88%,1.1,System,system,healthy,2100,0,',
    'G-014,Perimeter Watch,on track,1108,1070,19,19,,,,88%,1.1,Model,model,awaiting,8800,19,Model gateway p95 at 2.1s against a 1.2s threshold',
    'G-007,Onboarding Velocity,blocked,842,645,22,33,94,27,21,41%,4.2,App,app,degraded,3300,0,12% of writes throttled',
    'G-007,Onboarding Velocity,blocked,842,645,22,33,94,27,21,41%,4.2,System,system,blocked,5400,94,Credential grant required',
    'G-007,Onboarding Velocity,blocked,842,645,22,33,94,27,21,41%,4.2,Tool,tool,failed,1800,27,Browser tool sandbox crash-loops on cold start',
    'G-007,Onboarding Velocity,blocked,842,645,22,33,94,27,21,41%,4.2,Model,model,awaiting,6200,33,Model gateway p95 at 2.1s against a 1.2s threshold',
    'G-007,Onboarding Velocity,blocked,842,645,22,33,94,27,21,41%,4.2,Human,human,degraded,14,0,The credential grant waits on Security on-call',
    'G-022,Maintain Verified Asset Visibility,at risk,612,586,11,4,,11,,66%,1.3,Camera,camera,degraded,9100,0,3% of streams blocked',
    'G-022,Maintain Verified Asset Visibility,at risk,612,586,11,4,,11,,66%,1.3,Tool,tool,failed,1300,11,Browser tool sandbox crash-loops on cold start',
    'G-022,Maintain Verified Asset Visibility,at risk,612,586,11,4,,11,,66%,1.3,Store,store,healthy,740,0,',
    'G-022,Maintain Verified Asset Visibility,at risk,612,586,11,4,,11,,66%,1.3,Model,model,awaiting,4600,4,Model gateway p95 at 2.1s against a 1.2s threshold',
    'G-045,Pipeline Quality,on track,318,315,3,,,,,92%,0.8,Tool,tool,healthy,2600,0,',
    'G-045,Pipeline Quality,on track,318,315,3,,,,,92%,0.8,Store,store,healthy,980,0,',
    'G-045,Pipeline Quality,on track,318,315,3,,,,,92%,0.8,Model,model,healthy,2400,0,',
    'G-052,Incident Response,at risk,144,137,2,5,,,,78%,1.6,System,system,healthy,1900,0,',
    'G-052,Incident Response,at risk,144,137,2,5,,,,78%,1.6,Model,model,healthy,1100,0,',
    'G-052,Incident Response,at risk,144,137,2,5,,,,78%,1.6,Human,human,awaiting,22,5,Access approval pending for 41 minutes',
    'G-061,Model Drift Watch,on track,96,94,2,,,,,90%,0.9,Model,model,healthy,3100,0,',
  ].join('\n');

  it('draws the goals perimeter for goals with their agents by state against their resource groups', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'graph', csv: BOARD_CSV },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('goals-perimeter');
    expect(result.chartType).toBe('goalsPerimeter');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as {
      goals: { name: string; resourceGroups: unknown[] }[];
    };
    expect(widget.goals.map((goal) => goal.name)).toEqual([
      'Perimeter Watch',
      'Onboarding Velocity',
      'Maintain Verified Asset Visibility',
      'Pipeline Quality',
      'Incident Response',
      'Model Drift Watch',
    ]);
    expect(widget.goals[1]).toEqual({
      name: 'Onboarding Velocity',
      code: 'G-007',
      agents: { total: 842, healthy: 645, idle: 22, awaiting: 33, blocked: 94, failed: 27, degraded: 21 },
      health: '41%',
      multiplier: 4.2,
      status: 'blocked',
      resourceGroups: [
        { name: 'App', kind: 'app', state: 'degraded', held: 0, calls: 3300, detail: '12% of writes throttled' },
        { name: 'System', kind: 'system', state: 'blocked', held: 94, calls: 5400, detail: 'Credential grant required' },
        { name: 'Tool', kind: 'tool', state: 'failed', held: 27, calls: 1800, detail: 'Browser tool sandbox crash-loops on cold start' },
        { name: 'Model', kind: 'model', state: 'awaiting', held: 33, calls: 6200, detail: 'Model gateway p95 at 2.1s against a 1.2s threshold' },
        { name: 'Human', kind: 'human', state: 'degraded', held: 0, calls: 14, detail: 'The credential grant waits on Security on-call' },
      ],
    });
  });

  it('draws goal rows that fit no graph drawing as they were drawn before, not as a failed graph', async () => {
    const nineGoals = [
      'goal,agents,healthy,blocked,resource_group,state,held',
      ...Array.from({ length: 9 }, (_, i) => `Goal ${i},10,9,1,Model,blocked,1`),
    ].join('\n');
    // No agent total on the goals.
    const uncounted = 'goal,healthy,blocked,resource_group,held\nA,30,10,Model,10\nB,20,2,System,2\n';
    for (const csv of [nineGoals, uncounted]) {
      const result = await handleShowWorkspace({ intent: 'graph', csv }, graphContext());
      expect(isDrawn(result), csv).toBe(true);
      if (!isDrawn(result)) return;
      expect(result.spec.component, csv).toBe('bar-chart');
    }
  });

  it('answers too few agents as any table of text columns, not as a network graph without nodes', async () => {
    const csv = ['agent_id,goal,state', ...Array.from({ length: 5 }, (_, i) => `agent-${i},Incident Response,healthy`)].join('\n');
    const asGraph = await handleShowWorkspace({ intent: 'graph', csv }, graphContext());
    const asComparison = await handleShowWorkspace({ intent: 'comparison', csv }, graphContext());
    expect(asGraph).toMatchObject({ ok: false, code: 'chart_unbuilt' });
    expect(asComparison).toMatchObject({ ok: false, code: 'chart_unbuilt' });
  });

  it('draws the goals perimeter when the agents also link to dependencies', async () => {
    const csv = [
      'source,target,goal,status',
      'a1,PagerDuty,Incident Response,healthy',
      'a2,a1,Incident Response,failed',
      'a3,a1,Incident Response,healthy',
      'a4,CMDB,Incident Response,blocked',
      'a5,a4,Incident Response,healthy',
      'a6,a2,Incident Response,degraded',
    ].join('\n');
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'graph', csv },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('goals-perimeter');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as {
      links: { source: string; target: string }[];
      exceptionCount: number;
    };
    expect(widget.links).toHaveLength(6);
    expect(widget.links[0]).toEqual({ source: 'a1', target: 'PagerDuty' });
    expect(widget.exceptionCount).toBe(3);
  });

  const HELD_CSV = [
    'goal,goal_code,agents,blocked,awaiting,progress,resource_group,state,held,calls,cause,rule,owner,since',
    'Perimeter Watch,G-014,1108,0,19,0.88,Camera,slowed,0,14200,,,,',
    'Perimeter Watch,G-014,1108,0,19,0.88,Model,waiting,19,8800,gateway p95 over threshold,,ML platform,14m',
    'Onboarding Velocity,G-007,842,94,0,41%,System,blocked,94,5400,writes need a credential grant,R-047,Identity team,2h',
    'Onboarding Velocity,G-007,842,94,0,41%,Camera,ok,0,2100,,,,',
    'Fraud Review,G-021,310,0,0,0.67,Model,ok,0,1900,,,,',
    'Fraud Review,G-021,310,0,0,0.67,System,ok,0,700,,,,',
  ].join('\n');

  const GOAL_GROUPS_CSV = [
    'goal,goal_code,agents,blocked,awaiting,progress,resource_group,state,held,calls',
    'Perimeter Watch,G-014,1108,0,19,0.88,Camera,slowed,0,14200',
    'Perimeter Watch,G-014,1108,0,19,0.88,Model,waiting,19,8800',
    'Onboarding Velocity,G-007,842,94,0,41%,System,blocked,94,5400',
    'Onboarding Velocity,G-007,842,94,0,41%,Camera,ok,0,2100',
    'Fraud Review,G-021,310,0,0,0.67,Model,ok,0,1900',
    'Fraud Review,G-021,310,0,0,0.67,System,ok,0,700',
  ].join('\n');

  it('draws the goals dependency graph for goals held on the resource groups they draw on', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'graph', csv: HELD_CSV },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('goals-dependency-graph');
    expect(result.chartType).toBe('goalsDependencyGraph');
    expect(result.chartWhy).toContain("what holds each goal's agents and where");
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as {
      chartType: string;
      goals: { name: string; resourceGroups: unknown[] }[];
    };
    expect(widget.chartType).toBe('goalsDependencyGraph');
    expect(widget.goals.map((goal) => goal.name)).toEqual(['Perimeter Watch', 'Onboarding Velocity', 'Fraud Review']);
    expect(widget.goals[1]).toEqual({
      name: 'Onboarding Velocity',
      code: 'G-007',
      agents: { total: 842, blocked: 94, awaiting: 0 },
      progress: '41%',
      resourceGroups: [
        { name: 'System', state: 'blocked', held: 94, calls: 5400, cause: 'writes need a credential grant', rule: 'R-047', owner: 'Identity team', since: '2h' },
        { name: 'Camera', state: 'healthy', held: 0, calls: 2100 },
      ],
    });
  });

  it('draws the bipartite graph for goals against the resource groups they draw on', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'graph', csv: GOAL_GROUPS_CSV },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bipartite-graph');
    expect(result.chartType).toBe('bipartiteGraph');
    expect(result.chartWhy).toContain('how much each goal draws on each group');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as {
      chartType: string;
      goals: { name: string; code: string; agents: unknown; health: unknown; resourceGroups: unknown[] }[];
    };
    expect(widget.chartType).toBe('bipartiteGraph');
    expect(widget.goals.map((goal) => goal.name)).toEqual(['Perimeter Watch', 'Onboarding Velocity', 'Fraud Review']);
    expect(widget.goals[1]).toEqual({
      name: 'Onboarding Velocity',
      code: 'G-007',
      agents: { total: 842, blocked: 94, awaiting: 0 },
      health: '41%',
      resourceGroups: [
        { name: 'System', state: 'blocked', held: 94, calls: 5400 },
        { name: 'Camera', state: 'healthy', held: 0, calls: 2100 },
      ],
    });
  });

  it('draws a named bipartite graph for goals against their groups', async () => {
    const result = await handleShowWorkspace(
      { intent: 'graph', requestedChart: 'bipartite-graph', utterance: 'show it as a bipartite graph', csv: GOAL_GROUPS_CSV },
      graphContext(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bipartite-graph');
    expect(result).not.toHaveProperty('chartColumns');
  });

  it('sends the columns of a named chart its table did not fit, and draws it once the table is rewritten', async () => {
    const guessed = ['source,target,value', 'Perimeter Watch,Camera,14200', 'Onboarding Velocity,System,5400'].join('\n');
    const words = { intent: 'graph', requestedChart: 'bipartite graph', utterance: 'show it as a bipartite graph' } as const;
    const missed = await handleShowWorkspace({ ...words, csv: guessed }, graphContext());
    expect(isDrawn(missed)).toBe(true);
    if (!isDrawn(missed)) return;
    expect(missed.spec.component).not.toBe('bipartite-graph');
    expect(missed.chartColumns).toBe(CHART_ROLES['bipartite-graph'].columns);
    expect(missed.chartWhy).toContain('bipartite graph reads columns like chartColumns');
    const rewritten = await handleShowWorkspace({ ...words, csv: missed.chartColumns }, graphContext());
    expect(isDrawn(rewritten)).toBe(true);
    if (!isDrawn(rewritten)) return;
    expect(rewritten.spec.component).toBe('bipartite-graph');
    expect(rewritten).not.toHaveProperty('chartColumns');
  });

  it('sends the columns of a named chart when nothing could be built from the table', async () => {
    const fewAgents = ['agent_id,goal,state', 'a1,Incident Response,healthy', 'a2,Incident Response,failed', 'a3,Incident Response,healthy'].join('\n');
    const result = await handleShowWorkspace(
      { intent: 'graph', requestedChart: 'goals perimeter', utterance: 'draw the goals perimeter', csv: fewAgents },
      graphContext(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('chart_unbuilt');
    expect(result.chartColumns).toBe(CHART_ROLES['goals-perimeter'].columns);
    expect(result.reason).toContain('call once more with the same requestedChart');
  });

  const CLAIMS_CSV = [
    'claim_id,goal,goal_name,confidence,claim,theme,type,polarity,state,sources,records,age',
    'INS-8822,G-014,Perimeter Watch,0.81,Firmware 4.2 cameras recover within 90 seconds,camera coverage,observation,confirming,corroborated,6,294,60.5',
    'INS-8824,G-022,Maintain Verified Asset Visibility,0.58,Decommissioned servers are still listed as live,asset inventory,gap,contradicting,corroborated,3,243,57.9',
    'INS-8827,G-014,Perimeter Watch,0.81,Gate 3 tailgating alerts down 40% week on week,perimeter patrol,observation,confirming,corroborated,5,310,52.3',
    'INS-8862,G-014,Perimeter Watch,0.81,Badge event at C-114 overlaps a camera outage,badge / access,correlation,contradicting,corroborated,4,152,9.1',
    'INS-8868,G-014,Perimeter Watch,0.81,Hall C aisle 07 has no motion coverage,camera coverage,gap,contradicting,corroborated,3,117,6.4',
    'INS-8870,G-022,Maintain Verified Asset Visibility,0.58,Hall C aisle 07 cameras are missing from the visibility map,camera feed,gap,contradicting,corroborated,3,207,5.8',
    'INS-8885,G-014,Perimeter Watch,0.81,Video triage lane p95 1.9s against a 1.2s threshold,gateway latency,observation,contradicting,new,3,111,0.6',
  ].join('\n');

  it('draws goals and insights for claims filed under goals', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'graph', csv: CLAIMS_CSV },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('goals-insights');
    expect(result.chartType).toBe('goalsInsights');
    expect(result.chartWhy).toContain('the evidence behind the goal with the most claims');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as {
      chartType: string;
      goal: unknown;
      connected: unknown[];
      claims: Record<string, unknown>[];
    };
    expect(widget.chartType).toBe('goalsInsights');
    expect(widget.goal).toEqual({ id: 'G-014', name: 'Perimeter Watch', confidence: 0.81 });
    expect(widget.connected).toEqual([{ id: 'G-022', name: 'Maintain Verified Asset Visibility', confidence: 0.58 }]);
    expect(widget.claims).toHaveLength(7);
    expect(widget.claims[1]).toEqual({
      id: 'INS-8824',
      goal: 'G-022',
      claim: 'Decommissioned servers are still listed as live',
      age: 57.9,
      theme: 'asset inventory',
      polarity: 'contradicting',
      state: 'corroborated',
      type: 'gap',
      sources: 3,
      records: 243,
    });
  });

  const PLAN_CSV = [
    'task,phase,start_date,end_date,depends_on,owner,progress,hours',
    'Research,Discover,2026-11-02,2026-11-13,,Mihai,100,40',
    'Wireframes,Design,2026-11-16,2026-11-27,Research,Julia,60,32',
    'Build,Develop,2026-11-30,2026-12-18,Wireframes,Andrei,0,120',
  ].join('\n');

  it('draws tasks with a start and an end as the gantt chart', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'comparison', csv: PLAN_CSV },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('gantt-chart');
    expect(result.chartType).toBe('ganttChart');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as {
      chartType: string;
      xAxe: string[];
      yAxe: string[];
      groupBy: string[];
      data: Record<string, unknown>[];
    };
    expect(widget.chartType).toBe('ganttChart');
    expect(widget.xAxe).toEqual(['task', 'start_date', 'end_date', 'depends_on', 'owner']);
    expect(widget.yAxe).toEqual(['progress', 'hours']);
    expect(widget.groupBy).toEqual(['phase']);
    expect(widget.data).toHaveLength(3);
  });

  it('draws a named gantt chart', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', requestedChart: 'gantt', utterance: 'show it as a gantt chart', csv: PLAN_CSV },
      graphContext(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('gantt-chart');
  });

  it('keeps a table with a date and no end off the gantt chart', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', csv: 'task,start_date,hours\nA,2026-11-02,4\nB,2026-11-03,6\nC,2026-11-04,2\n' },
      graphContext(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).not.toBe('gantt-chart');
  });

  it('does not draw a gantt chart for start and end columns that hold no dates', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', csv: 'task,start,end,hours\nA,soon,later,4\nB,now,never,6\nC,then,after,2\n' },
      graphContext(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).not.toBe('gantt-chart');
  });

  const MOVES_CSV = [
    'source,target,moves',
    'Paris,Berlin,12',
    'Paris,Rome,5',
    'Madrid,Berlin,7',
    'Madrid,Rome,9',
  ].join('\n');

  it('offers Jev the schedule class for a task with a start and an end, and draws the gantt chart it picks', async () => {
    const asked: string[][] = [];
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'comparison', utterance: 'Lay out the plan with its phases.', csv: PLAN_CSV },
      graphContext({
        signDataLink: channel.signDataLink,
        loadDataset: channel.loadDataset,
        askJev: async (request) => {
          asked.push(Object.keys(request.questions.chart.criteria));
          return { answers: { chart: { type: 'choice', choice: 'gantt-chart', confidence: 0.9 } } };
        },
      }),
    );
    expect(asked[0]).toContain('gantt-chart');
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('gantt-chart');
    expect(result.trace.chosen).toMatchObject({ id: 'gantt-chart', by: 'jev' });
    expect(result.chartWhy).toContain('Jev selected gantt chart');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as { chartType: string; data: unknown[] };
    expect(widget.chartType).toBe('ganttChart');
    expect(widget.data).toHaveLength(3);
  });

  it('does not offer Jev the schedule class for a table without start and end', async () => {
    const asked: string[][] = [];
    await handleShowWorkspace(
      { intent: 'comparison', utterance: 'Compare the teams.', csv: 'team,score\nAlpha,10\nBeta,20\nGamma,5\n' },
      graphContext({
        askJev: async (request) => {
          asked.push(Object.keys(request.questions.chart.criteria));
          return { answers: { chart: { type: 'choice', choice: 'bar-chart', confidence: 0.9 } } };
        },
      }),
    );
    expect(asked[0]).not.toContain('gantt-chart');
  });

  it('offers Jev both chord charts inside the flow class, and draws the one it picks', async () => {
    const marks: string[][] = [];
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'graph', utterance: 'Where does each source end up?', csv: MOVES_CSV },
      graphContext({
        signDataLink: channel.signDataLink,
        loadDataset: channel.loadDataset,
        askJev: async (request) => {
          const offered = Object.keys(request.questions.chart.criteria);
          if (offered.includes('chord-flow-chart')) {
            marks.push(offered);
            return { answers: { chart: { type: 'choice', choice: 'chord-flow-chart', confidence: 0.9 } } };
          }
          return { answers: { chart: { type: 'choice', choice: 'sankey-chart', confidence: 0.9 } } };
        },
      }),
    );
    expect(marks[0]).toEqual(expect.arrayContaining(['sankey-chart', 'chord-flow-chart', 'chord-network-chart']));
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('chord-flow-chart');
    expect(result.chartType).toBe('chordFlowChart');
    expect(result.trace.chosen).toMatchObject({ id: 'chord-flow-chart', by: 'jev' });
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as {
      chartType: string;
      xAxe: string[];
      yAxe: string[];
      groupBy: string[];
      data: unknown[];
    };
    expect(widget).toMatchObject({ chartType: 'chordFlowChart', xAxe: ['source'], yAxe: ['moves'], groupBy: ['target'] });
    expect(widget.data).toHaveLength(4);
  });

  it.each([
    ['chord flow', 'chord-flow-chart', 'chordFlowChart'],
    ['chord network', 'chord-network-chart', 'chordNetworkChart'],
  ])('draws a named %s', async (name, component, chartType) => {
    const result = await handleShowWorkspace(
      { intent: 'graph', requestedChart: name, utterance: `show it as a ${name}`, csv: MOVES_CSV },
      graphContext(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe(component);
    expect(result.chartType).toBe(chartType);
  });

  it('draws a named arc diagram with the groups and the weight it found in the columns', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        intent: 'graph',
        requestedChart: 'arc diagram',
        utterance: 'show the imports between the layers as an arc diagram',
        csv: CHART_ROLES['arc-diagram-chart'].columns,
      },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('arc-diagram-chart');
    expect(result.chartType).toBe('arcDiagramChart');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as Record<string, unknown>;
    expect(widget).toMatchObject({
      chartType: 'arcDiagramChart',
      xAxe: ['source', 'target', 'layer', 'layer_target'],
      yAxe: ['imports'],
    });
    expect(widget.data).toHaveLength(4);
  });

  it('keeps a free-form adjacency list on the network graph', async () => {
    for (const csv of [
      'source,target\nA,B\nB,C\nC,A\nA,D\nD,E\nE,F\n',
      // A goal column without health states is still a node–link list.
      'source,target,goal\nA,B,G\nB,C,G\nC,A,G\nA,D,G\nD,E,G\nE,F,G\n',
    ]) {
      const result = await handleShowWorkspace({ intent: 'graph', csv }, graphContext());
      expect(isDrawn(result), csv).toBe(true);
      if (!isDrawn(result)) return;
      expect(result.spec.component, csv).toBe('network-graph');
      expect(result.chartType, csv).toBe('networkGraphChart');
    }
  });

  it('moves a goals perimeter request back to the network graph when the rows are only nodes and links', async () => {
    const result = await handleShowWorkspace(
      { intent: 'graph', csv: 'source,target\nA,B\nB,C\nC,A\nA,D\n' },
      graphContext({
        askJev: async () => ({
          answers: { chart: { type: 'choice' as const, choice: 'goals-perimeter', confidence: 0.9 } },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('network-graph');
  });

  const FOUR_STAGE_FLOW = [
    'source,target,event_count,severity',
    'Power Loss,Cable Loss,58,medium',
    'Power Loss,Connector Loss,42,medium',
    'Cable Loss,Cable Damage,14,medium',
    'Connector Loss,Lose Connector,20,medium',
    'Cable Damage,Output Voltage Low,14,high',
    'Lose Connector,Output Voltage Low,20,high',
  ].join('\n');
  const TWO_STAGE_FLOW = 'source,target,event_count\nPower Loss,Cable Loss,58\nInput Voltage,AC Main Low,62\n';
  const jevChooses = (choice: string) => ({
    askJev: async () => ({ answers: { chart: { type: 'choice' as const, choice, confidence: 0.9 } } }),
  });

  it('draws a flow through three or more stages as the flow sankey', async () => {
    const result = await handleShowWorkspace({ intent: 'graph', csv: FOUR_STAGE_FLOW }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('flow-sankey-chart');
    expect(result.chartType).toBe('flowSankeyChart');
    expect(result.spec.binds).toEqual([
      { role: 'source', field: 'source' },
      { role: 'target', field: 'target' },
      { role: 'y', field: 'event_count' },
    ]);
    expect(result.chartWhy).toContain('flow sankey chart (trace how much flows through three or more stages');
    expect(result.chartWhy).not.toContain('flow-sankey-chart');
  });

  it('keeps a two-stage flow on the sankey', async () => {
    const result = await handleShowWorkspace({ intent: 'graph', csv: TWO_STAGE_FLOW }, context());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('sankey-chart');
    expect(result.chartType).toBe('sankeyChart');
  });

  it('draws the flow class as the flow sankey when Jev picks it for three or more stages', async () => {
    const result = await handleShowWorkspace(
      { intent: 'graph', utterance: 'Trace power loss from cause to impact.', csv: FOUR_STAGE_FLOW },
      context(jevChooses('sankey-chart')),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('flow-sankey-chart');
    expect(result.chartWhy).toContain('Jev selected sankey chart');
    expect(result.chartWhy).toContain('three or more stages, so it is drawn as flow sankey chart');
    expect(result.trace.chosen).toMatchObject({ id: 'flow-sankey-chart', by: 'jev' });
  });

  it('keeps the flow class on the sankey when Jev picks it for two stages', async () => {
    const result = await handleShowWorkspace(
      { intent: 'graph', utterance: 'Trace the moves.', csv: TWO_STAGE_FLOW },
      context(jevChooses('sankey-chart')),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('sankey-chart');
    expect(result.chartWhy).not.toContain('three or more stages');
  });

  it('draws a named flow sankey', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'graph',
        utterance: 'Show it as a flow sankey.',
        requestedChart: 'flow sankey',
        csv: FOUR_STAGE_FLOW,
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('flow-sankey-chart');
    expect(result.chartWhy).toContain('is in this group, so it stays');
    expect(result.trace.chosen).toMatchObject({ id: 'flow-sankey-chart', by: 'named' });
  });

  it('draws the sankey when a named flow sankey has only two stages', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'graph',
        utterance: 'Show it as a flow sankey.',
        requestedChart: 'flow sankey',
        csv: TWO_STAGE_FLOW,
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('sankey-chart');
    expect(result.chartWhy).toContain('did not fit these columns, so this is sankey chart');
  });

  it('keeps a named sankey on three or more stages', async () => {
    const result = await handleShowWorkspace(
      { intent: 'graph', utterance: 'Show it as a sankey.', requestedChart: 'sankey', csv: FOUR_STAGE_FLOW },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('sankey-chart');
  });

  it('draws a supported chart when the named chart is unknown', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', requestedChart: 'not-a-chart' },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
  });

  it('draws the chart the user asked for when it is the main fit', async () => {
    const result = await handleShowWorkspace(
      { intent: 'summary', requestedChart: 'bar' },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartWhy).toContain('discrete groups');
    expect(result.trace.chosen).toEqual({
      id: 'bar-chart',
      by: 'named',
      why: result.chartWhy,
    });
    expect(result.trace.tieBreak).toBe(result.chartWhy);
    expect(result.summary).toContain('bar chart (compare discrete groups on one metric)');
    expect(result.trace.candidates.map((item) => item.id)).toContain('kpi-widget');
    expect(result.trace.rejections.map((item) => item.id)).not.toContain('bar-chart');
    expect(result.proposal).toBeUndefined();
  });

  it('draws a lollipop when the user asks for that mark on a comparison', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'lollipop',
        csv: 'team,score\nAlpha,10\nBeta,4\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('lollipop');
    expect(result.chartType).toBe('lollipopChart');
    expect(result.spec.binds).toEqual([
      { role: 'label', field: 'team' },
      { role: 'y', field: 'score' },
    ]);
  });

  it('draws a line when the model invents a chart the user did not name', async () => {
    const result = await handleShowWorkspace(
      {
        csv: 'period,closed_sales\nJul 2026,1200\nAug 2026,1100\nSep 2026,1300\n',
        intent: 'comparison',
        requestedChart: 'bar-chart',
        utterance:
          'Do a research on Fairfax county real estate situation for last 3 months and create a list widgets to explain the demand, supply and prices, location best',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('line-chart');
    expect(JSON.stringify(result)).not.toContain('You asked for');
  });

  it('keeps the chart the user picked when the follow-up resends the old words', async () => {
    const channel = memoryChannel();
    const session = context({
      signDataLink: channel.signDataLink,
      loadDataset: channel.loadDataset,
    });
    const first = await handleShowWorkspace(
      {
        intent: 'comparison',
        csv: 'team,score\nAlpha,10\nBeta,4\nGamma,6\n',
        utterance: 'Compare the teams.',
      },
      session,
    );
    expect(isDrawn(first)).toBe(true);
    if (!isDrawn(first) || !first.datasetId) return;

    const second = await handleShowWorkspace(
      {
        intent: 'comparison',
        datasetId: first.datasetId,
        requestedChart: 'pie',
        utterance: 'Compare the teams.',
      },
      session,
    );
    expect(isDrawn(second)).toBe(true);
    if (!isDrawn(second)) return;
    expect(second.spec.component).toBe('pie-chart');
  });

  it('does not treat csv, url, or path plus datasetId as a follow-up', () => {
    const research =
      'Do a research on Fairfax county real estate situation for last 3 months and create a list widgets to explain the demand, supply and prices, location best';
    const withCsv = { datasetId: 'abc', csv: 'period,closed_sales\nJul,1\n' };
    expect(isDatasetFollowUp({ datasetId: 'abc' })).toBe(true);
    expect(isDatasetFollowUp({ datasetId: 'abc', csv: '' })).toBe(true);
    expect(isDatasetFollowUp(withCsv)).toBe(false);
    expect(isDatasetFollowUp({ datasetId: 'abc', url: 'https://example.test/fairfax.csv' })).toBe(false);
    expect(isDatasetFollowUp({ datasetId: 'abc', path: '/tmp/fairfax.csv' })).toBe(false);
    expect(isDatasetFollowUp({ csv: 'period,closed_sales\nJul,1\n' })).toBe(false);
    expect(requestedChartFromUtterance(research, 'bar-chart', { followUp: isDatasetFollowUp(withCsv) })).toBeUndefined();
  });

  it('refuses csv and datasetId in the same call', async () => {
    const result = await handleShowWorkspace(
      {
        csv: 'period,closed_sales\nJul 2026,1200\nAug 2026,1100\n',
        datasetId: 'already-stored',
        intent: 'comparison',
        requestedChart: 'bar-chart',
        utterance:
          'Do a research on Fairfax county real estate situation for last 3 months and create a list widgets to explain the demand, supply and prices, location best',
      },
      context(),
    );
    expect(result).toMatchObject({ ok: false, code: 'invalid_ingest' });
  });

  it('draws both measures over time when the engine has no comparison chart', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        csv: 'month,active_listings,pending_sales\nJul 2026,2035,1049\nAug 2026,1985,1002',
        intent: 'comparison',
        utterance: 'Fairfax County real estate supply: active listings vs pending sales, July and August',
      },
      context({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('line-chart');
    expect(result.chartType).toBe('lineGroupedChart');
    const widget = await readViaHandle(result.spec, channel.readDataLink);
    expect(widget).toMatchObject({
      chartType: 'lineGroupedChart',
      xAxe: ['month'],
      groupBy: ['measure'],
    });
    const data = (widget as { data: { measure: string; value: number }[] }).data;
    expect(data.map((row) => row.measure)).toEqual([
      'active_listings',
      'pending_sales',
      'active_listings',
      'pending_sales',
    ]);
    expect(data.map((row) => row.value)).toEqual([2035, 1049, 1985, 1002]);
  });

  it('draws a grouped line when the user asks for a line over time', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'line',
        csv: 'team,month,incidents\nAlpha,2024-01,10\nAlpha,2024-02,12\nBeta,2024-01,4\nBeta,2024-02,9\n',
      },
      context(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('line-chart');
    expect(result.chartType).toBe('lineGroupedChart');
    expect(result.spec.binds).toEqual([
      { role: 'x', field: 'month' },
      { role: 'y', field: 'incidents' },
      { role: 'series', field: 'team' },
    ]);
  });

  it('draws a named heat strip with the category and the value as xAxe and the count as yAxe', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'heat strip',
        utterance: 'show where each service latency falls as a heat strip',
        csv: CHART_ROLES['heat-strip-chart'].columns,
      },
      context({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('heat-strip-chart');
    expect(result.chartType).toBe('heatStripChart');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as Record<string, unknown>;
    expect(widget).toMatchObject({ chartType: 'heatStripChart', xAxe: ['service', 'latency_ms'], yAxe: ['count'] });
    expect(widget.data).toHaveLength(6);
  });

  it('draws a named dot strip with the period and the category as xAxe and the change as yAxe', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'dot strip',
        utterance: 'show which sectors rose and fell each month as a dot strip',
        csv: CHART_ROLES['dot-strip-chart'].columns,
      },
      context({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('dot-strip-chart');
    expect(result.chartType).toBe('dotStripChart');
    expect(result.spec.binds).toEqual([
      { role: 'x', field: 'month' },
      { role: 'series', field: 'sector' },
      { role: 'y', field: 'change' },
    ]);
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as Record<string, unknown>;
    expect(widget).toMatchObject({ chartType: 'dotStripChart', xAxe: ['month', 'sector'], yAxe: ['change'] });
    expect(widget.data).toHaveLength(6);
  });

  it('draws a named advanced sankey with every category column as a step and the value as the measure', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'advanced sankey',
        utterance: 'show how accounts split by channel, segment, plan and outcome as an advanced sankey',
        csv: CHART_ROLES['advanced-sankey-chart'].columns,
      },
      context({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('advanced-sankey-chart');
    expect(result.chartType).toBe('advancedSankeyChart');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as Record<string, unknown>;
    expect(widget).toMatchObject({
      chartType: 'advancedSankeyChart',
      arrangeBy: ['channel', 'segment', 'plan', 'outcome'],
      display: ['accounts'],
      mutedValues: ['Other'],
    });
    expect(widget.data).toHaveLength(4);
  });

  it('nests a named treemap by a place column once the category column is the tile label', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        requestedChart: 'treemap chart',
        utterance: 'draw a treemap of crop area',
        csv: 'crop_group,county,area_ha\nOpen field,Los Angeles,1985\nCucurbit,Los Angeles,1112\nCucurbit,Riverside,684\nTomato,Riverside,406\n',
      },
      context({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('treemap-chart');
    expect(result.spec.binds).toEqual([
      { role: 'label', field: 'crop_group' },
      { role: 'y', field: 'area_ha' },
      { role: 'series', field: 'county' },
    ]);
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as Record<string, unknown>;
    expect(widget).toMatchObject({ groupBy: ['county'], subgroup: 'crop_group', yAxe: ['area_ha'] });
  });

  it('draws the chart Jev selects when the user did not name one', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', utterance: 'Compare incident counts by team over months.' },
      context({
        profile: { ...profile, hasTemporal: true },
        askJev: async (request) => {
          const offered = Object.keys(request.questions.chart.criteria);
          const choice = offered.includes('lollipop') ? 'line-chart' : 'bar-chart';
          return {
            answers: {
              chart: { type: 'choice', choice, confidence: 0.9 },
            },
          };
        },
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('line-chart');
    expect(result.suggestion).toBeUndefined();
    expect(result.trace.chosen).toMatchObject({ id: 'line-chart', by: 'jev' });
    expect(result.trace.candidates.some((item) => item.id !== 'line-chart')).toBe(true);
    expect(result.chartWhy).toContain('Jev selected line chart (show how a metric moves along an ordered axis)');
    expect(result.chartWhy).not.toContain('line-chart');
    expect(result.chartWhy).toContain('because');
  });

  it('keeps the named chart when it sits in the class Jev chose', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        utterance: 'Show teams as a bar.',
        requestedChart: 'bar',
        csv: 'team,score\nAlpha,10\nBeta,4\n',
      },
      context({
        askJev: async () => ({
          answers: {
            chart: { type: 'choice', choice: 'bar-chart', confidence: 0.9 },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.suggestion).toBeUndefined();
    expect(result.chartWhy).toContain('same class');
    expect(result.chartWhy).toContain('stays');
    expect(result.trace.chosen).toMatchObject({ id: 'bar-chart', by: 'named' });
  });

  it('draws the named chart when it sits in another class', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        utterance: 'Show the moves as a sankey.',
        requestedChart: 'sankey',
        csv: 'from_team,to_team,moves\nA,B,10\nB,C,4\n',
      },
      context({
        askJev: async () => ({
          answers: {
            chart: { type: 'choice', choice: 'bar-chart', confidence: 0.9 },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('sankey-chart');
    expect(result.chartWhy).toContain('sankey chart (show how much moves from a source category to a target category)');
    expect(result.chartWhy).not.toContain('sankey-chart');
  });

  it('draws the class main when the mark call fails', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', utterance: 'Compare incident counts by team.' },
      context({
        askJev: async (request) => {
          if (Object.keys(request.questions.chart.criteria).includes('lollipop')) {
            throw new Error('mark down');
          }
          return {
            answers: {
              chart: { type: 'choice', choice: 'bar-chart', confidence: 0.9 },
            },
          };
        },
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartWhy).toContain('Jev selected bar chart (compare discrete groups on one metric)');
    expect(result.chartWhy).not.toContain('bar-chart');
    expect(result.chartWhy).not.toContain('Jev did not select');
    expect(result.trace.chosen).toMatchObject({ by: 'jev' });
  });

  it('draws the leading chart when Jev cannot separate two classes', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', utterance: 'Compare incidents by city.' },
      context({
        askJev: async () => ({
          answers: {
            chart: {
              type: 'choice',
              choice: 'bar-chart',
              confidence: 0.52,
              probabilities: { 'bar-chart': 0.52, 'map-chart': 0.48 },
            },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartWhy).toContain(
      'hesitated between bar chart (compare discrete groups on one metric) and map chart (place a metric on geography)',
    );
    expect(result.chartWhy).toContain('drew bar chart (compare discrete groups on one metric)');
    expect(result.chartWhy).not.toMatch(/[a-z]-chart/);
    expect(result.chartWhy).not.toContain('Nothing was generated');
  });

  it('draws with decide when Jev does not answer', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', utterance: 'Compare teams.' },
      context({
        askJev: async () => {
          throw new Error('down');
        },
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartWhy).toContain('Jev did not select');
    expect(result.chartWhy).toContain("not Jev's");
  });

  it('draws a chart when the utterance names one and requestedChart is missing', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', utterance: 'Compare incidents as a line, not a bar.' },
      context({
        askJev: async () => ({
          answers: {
            chart: { type: 'choice', choice: 'bar-chart', confidence: 0.99 },
            named_chart: { type: 'noul', noul: 0.98 },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartWhy).toContain('bar chart (compare discrete groups on one metric)');
    expect(result.chartWhy).not.toMatch(/[a-z]-chart/);
    expect(result.chartWhy).not.toContain('Nothing was generated');
  });

  it('draws Jev\'s chart when the named chart cannot be drawn', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', utterance: 'Show a sankey.', requestedChart: 'not-a-chart' },
      context({
        askJev: async () => ({
          answers: {
            chart: { type: 'choice', choice: 'bar-chart', confidence: 0.9 },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
  });

  it('draws another chart when Jev selects one this workspace cannot draw', async () => {
    const result = await handleShowWorkspace(
      { intent: 'comparison', utterance: 'Show incidents on a map.' },
      context({
        profile: { ...profile, hasMapToken: false },
        askJev: async () => ({
          answers: {
            chart: { type: 'choice', choice: 'map-chart', confidence: 0.99 },
            named_chart: { type: 'noul', noul: 0.1 },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartWhy).toContain('bar chart (compare discrete groups on one metric)');
    expect(result.chartWhy).not.toMatch(/[a-z]-chart/);
  });

  it('draws Jev\'s chart when an undrawable named chart is outside Jev\'s class', async () => {
    const result = await handleShowWorkspace(
      { intent: 'spatial', utterance: 'Show a map.', requestedChart: 'map' },
      context({
        profile: { ...profile, hasMapToken: false },
        askJev: async () => ({
          answers: {
            chart: { type: 'choice', choice: 'bar-chart', confidence: 0.9 },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
  });

  it('draws a supported chart when the named chart shares Jev\'s class but cannot be drawn', async () => {
    const result = await handleShowWorkspace(
      { intent: 'spatial', utterance: 'Show a map.', requestedChart: 'map' },
      context({
        profile: { ...profile, hasMapToken: false },
        askJev: async () => ({
          answers: {
            chart: { type: 'choice', choice: 'map-chart', confidence: 0.9 },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartWhy).toContain('bar chart (compare discrete groups on one metric)');
    expect(result.chartWhy).not.toMatch(/[a-z]-chart/);
  });

  it('draws a supported chart when the named chart does not fit the columns', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'comparison',
        utterance: 'Show a sankey of team scores.',
        requestedChart: 'sankey',
        csv: 'team,score\nAlpha,10\nBeta,4\n',
      },
      context({
        askJev: async () => ({
          answers: {
            chart: { type: 'choice', choice: 'bar-chart', confidence: 0.9 },
          },
        }),
      }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('bar-chart');
    expect(result.chartWhy).toContain('columns');
    expect(result.chartWhy).toContain('bar chart (compare discrete groups on one metric)');
    expect(result.chartWhy).not.toMatch(/[a-z]-chart/);
    // The sankey is named only as the chart to rewrite the table for, not as the drawing.
    const [drawn, hint] = result.chartWhy!.split('sankey chart reads columns like chartColumns');
    expect(drawn).not.toContain('sankey');
    expect(hint).toBeDefined();
    expect(result.chartColumns).toBe(CHART_ROLES['sankey-chart'].columns);
  });
});

describe('show_workspace graph family: reasoning orchestration', () => {
  /** The real engine catalog, so network-graph is the graph family's main drawing. */
  const graphContext = (overrides: Partial<ShowWorkspaceContext> = {}) =>
    context({ catalog: loadWorkspaceCatalog(), ...overrides });

  const STEPS_CSV = [
    'step_id,parent_id,stage,model,status,score,active',
    'q,,Prompt,,verified,1,yes',
    's1,q,Sample,Astra,candidate,0.4,no',
    's2,q,Sample,Astra,candidate,0.7,yes',
    's3,q,Sample,Astra,pruned,0.2,no',
    'v1,s2,Verify,Opus,verified,0.8,yes',
    'v2,s1,Verify,Opus,pruned,0.3,no',
    'r1,v1,Repair,Opus,refined,0.9,yes',
  ].join('\n');

  it('draws the reasoning orchestration graph for reasoning steps with an active path', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      { intent: 'graph', csv: STEPS_CSV },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('reasoning-orchestration-graph');
    expect(result.chartType).toBe('reasoningOrchestrationGraph');
    expect(result.trace.chosen?.id).toBe('reasoning-orchestration-graph');
    expect(result.chartWhy).toContain('with an active path to highlight');
    expect(result.chartWhy).toContain('reasoning orchestration graph (inspect a reasoning or inference process');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as {
      chartType: string;
      stages: { label: string }[];
      nodes: unknown[];
      links: unknown[];
      activePath: unknown;
    };
    expect(widget.chartType).toBe('reasoningOrchestrationGraph');
    expect(widget.stages.map((stage) => stage.label)).toEqual(['Prompt', 'Sample', 'Verify', 'Repair']);
    expect(widget.nodes).toHaveLength(7);
    expect(widget.links).toHaveLength(6);
    expect(widget.activePath).toEqual(['q', 's2', 'v1', 'r1']);
  });

  it('draws it from a link table that carries a depth and a selected flag', async () => {
    const csv = [
      'source,target,depth,model,selected',
      'q,a,1,Astra,no',
      'q,b,1,Astra,yes',
      'b,c,2,Opus,yes',
      'a,d,2,Opus,no',
      'c,e,3,Opus,yes',
      'd,f,3,Opus,no',
    ].join('\n');
    const result = await handleShowWorkspace({ intent: 'graph', csv }, graphContext());
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('reasoning-orchestration-graph');
  });

  it('draws a named arc diagram with the groups and the weight it found in the columns', async () => {
    const channel = memoryChannel();
    const result = await handleShowWorkspace(
      {
        intent: 'graph',
        requestedChart: 'arc diagram',
        utterance: 'show the imports between the layers as an arc diagram',
        csv: CHART_ROLES['arc-diagram-chart'].columns,
      },
      graphContext({ signDataLink: channel.signDataLink, loadDataset: channel.loadDataset }),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('arc-diagram-chart');
    expect(result.chartType).toBe('arcDiagramChart');
    const widget = (await readViaHandle(result.spec, channel.readDataLink)) as Record<string, unknown>;
    expect(widget).toMatchObject({
      chartType: 'arcDiagramChart',
      xAxe: ['source', 'target', 'layer', 'layer_target'],
      yAxe: ['imports'],
    });
    expect(widget.data).toHaveLength(4);
  });

  it('keeps a free-form adjacency list on the network graph', async () => {
    for (const csv of [
      'source,target\nA,B\nB,C\nC,A\nA,D\nD,E\nE,F\n',
      // A stage without an active path is still a node–link list.
      'source,target,stage\nA,B,S1\nB,C,S1\nC,D,S2\nA,D,S2\nD,E,S3\nE,F,S3\n',
    ]) {
      const result = await handleShowWorkspace({ intent: 'graph', csv }, graphContext());
      expect(isDrawn(result), csv).toBe(true);
      if (!isDrawn(result)) return;
      expect(result.spec.component, csv).toBe('network-graph');
    }
  });

  it('moves a named orchestration graph on an adjacency list back to the network graph', async () => {
    const result = await handleShowWorkspace(
      {
        intent: 'graph',
        requestedChart: 'reasoning-orchestration-graph',
        csv: 'source,target\nA,B\nB,C\nC,A\nA,D\n',
      },
      graphContext(),
    );
    expect(isDrawn(result)).toBe(true);
    if (!isDrawn(result)) return;
    expect(result.spec.component).toBe('network-graph');
    expect(result.chartWhy).toContain('did not fit these columns');
  });
});
