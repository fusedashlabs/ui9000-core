import { describe, expect, it } from 'vitest';
import { collectPortMetadata, type PortMetadata } from '@fusedashlabs/widgets/catalog';

import { CHART_FAMILIES, CHART_ROLES, chartLabel, drawingsFor, familiesForChart } from './chart-roles.js';

function chartTypeKeysOf(meta: PortMetadata): string[] {
  const keys = meta.chartTypeKeys;
  if (!Array.isArray(keys)) return [];
  return keys.filter((key): key is string => typeof key === 'string');
}

/** Charts the package can draw. Dispatcher and the custom-widget composer are not charts. */
function widgetChartIds(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const meta of collectPortMetadata()) {
    const keys = chartTypeKeysOf(meta);
    if (keys.length === 0 || keys.includes('*') || meta.id === 'custom-widget') continue;
    out.set(meta.id, keys);
  }
  return out;
}

/** Widgets charts core does not select yet. The PR that adds one to CHART_ROLES removes it here. */
const PENDING_IN_CORE: string[] = [];

describe('chart roles', () => {
  const widgets = widgetChartIds();
  const named = [...widgets.keys()].filter((id) => !PENDING_IN_CORE.includes(id));

  it('names every widgets chart or lists it as pending, and no chart that widgets does not have', () => {
    expect(
      Object.keys(CHART_ROLES).filter((id) => !widgets.has(id)),
      'core names a chart widgets does not have',
    ).toEqual([]);
    expect(
      PENDING_IN_CORE.filter((id) => id in CHART_ROLES),
      'core now names these, so remove them from PENDING_IN_CORE',
    ).toEqual([]);
    expect(
      [...widgets.keys()].filter((id) => !(id in CHART_ROLES)).sort(),
      'widgets charts core does not name must be listed in PENDING_IN_CORE',
    ).toEqual([...PENDING_IN_CORE].sort());
  });

  it('keeps each chartType key list aligned with widgets metadata', () => {
    for (const id of named) {
      expect([...CHART_ROLES[id as keyof typeof CHART_ROLES].chartTypeKeys], id).toEqual(widgets.get(id));
    }
  });

  it('puts every chart in a family, and every family member exists', () => {
    const seen = new Set<string>();
    for (const family of CHART_FAMILIES) {
      expect(CHART_ROLES[family.main as keyof typeof CHART_ROLES], family.id).toBeTruthy();
      seen.add(family.main);
      for (const alt of family.alternatives) {
        expect(CHART_ROLES[alt.id as keyof typeof CHART_ROLES], `${family.id} ${alt.id}`).toBeTruthy();
        expect(alt.when.trim().length, alt.id).toBeGreaterThan(0);
        seen.add(alt.id);
      }
    }
    expect([...seen].sort()).toEqual([...named].sort());
  });

  it('keeps the dial, the loss indicator, the power path card, the asset card, the incidents review card, the asset health overview, and the goal burst as headline alternatives, in that order', () => {
    const drawings = drawingsFor('kpi-widget');
    expect(drawings?.family.id).toBe('headline');
    expect(drawings?.alternatives.map((role) => role.id)).toEqual([
      'status-gauge-widget',
      'loss-indicator',
      'power-path-card',
      'component-asset-card',
      'incidents-review-card',
      'asset-health-overview',
      'goal-burst',
    ]);
    expect(drawings?.family.alternatives.map((alt) => alt.id)).toEqual([
      'status-gauge-widget',
      'loss-indicator',
      'power-path-card',
      'component-asset-card',
      'incidents-review-card',
      'asset-health-overview',
      'goal-burst',
    ]);
  });

  it('keeps pie as the part-to-whole main, with the band as a later alternative', () => {
    const drawings = drawingsFor('pie-chart');
    expect(drawings?.family.id).toBe('part-to-whole');
    expect(drawings?.family.main).toBe('pie-chart');
    expect(drawings?.alternatives.map((role) => role.id)).toEqual([
      'donut-chart',
      'treemap-chart',
      'band-utilization-chart',
    ]);
    expect(familiesForChart('band-utilization-chart').map((family) => family.id)).toEqual([
      'part-to-whole',
    ]);
    expect(chartLabel('band-utilization-chart')).toBe(
      'band utilization chart (show the same share breakdown once per entity)',
    );
  });

  it('treats bar as the comparison main, with lollipop, line, and area as the same data', () => {
    const drawings = drawingsFor('bar-chart');
    expect(drawings?.family.id).toBe('category-magnitude');
    expect(drawings?.alternatives.map((role) => role.id)).toEqual([
      'lollipop',
      'line-chart',
      'area-chart',
      'area-grouped-bar-chart',
      'radial-bar-chart',
      'polar-area-chart',
    ]);
    expect(familiesForChart('line-chart').map((family) => family.id).sort()).toEqual([
      'category-magnitude',
      'ordered-series',
    ]);
  });

  it('keeps the power path card in the headline family only, as an alternative to KPI', () => {
    expect(drawingsFor('power-path-card')).toBeUndefined();
    expect(familiesForChart('power-path-card').map((family) => family.id)).toEqual(['headline']);
    const headline = CHART_FAMILIES.find((family) => family.id === 'headline');
    const when = headline?.alternatives.find((alt) => alt.id === 'power-path-card')?.when;
    expect(when).toContain('already has a health score');
    expect(when).toContain('each with a status, a level, or a threshold');
    expect(when).toContain('Do not invent the score');
    expect(CHART_ROLES['power-path-card'].chartTypeKeys).toEqual(['powerPathCard']);
  });

  it('puts the component asset card in the headline family as an alternative, not a main', () => {
    expect(drawingsFor('component-asset-card')).toBeUndefined();
    expect(familiesForChart('component-asset-card').map((family) => family.id)).toEqual(['headline']);
    expect(CHART_FAMILIES.filter((family) => family.id === 'headline')).toHaveLength(1);
    const headline = CHART_FAMILIES.find((family) => family.id === 'headline');
    expect(headline?.main).toBe('kpi-widget');
    const when = headline?.alternatives.find((alt) => alt.id === 'component-asset-card')?.when;
    expect(when).toContain('One asset');
    expect(when).toContain('one primary metric');
    expect(when).toContain('quick status');
    expect(when).toContain('The image, the delta, and the trend are optional');
    expect(when).toContain('stays the power path card');
    expect(when).toContain('stays the loss indicator');
    expect(when).toContain('stays the KPI card');
    expect(CHART_ROLES['component-asset-card'].chartTypeKeys).toEqual(['componentAssetCard']);
    expect(chartLabel('component-asset-card')).toBe(
      'component asset card (give a quick status of one asset: its name, its id, and one primary metric)',
    );
  });

  it('keeps sankey as the flow main, with the multi-stage flow sankey and the chord flow as its alternatives', () => {
    const drawings = drawingsFor('sankey-chart');
    expect(drawings?.family.id).toBe('flow');
    expect(drawings?.alternatives.map((role) => role.id)).toEqual([
      'flow-sankey-chart',
      'advanced-sankey-chart',
      'chord-flow-chart',
      'chord-network-chart',
    ]);
    expect(drawingsFor('chord-flow-chart')).toBeUndefined();
    expect(familiesForChart('chord-network-chart').map((family) => family.id)).toEqual(['flow']);
    expect(CHART_ROLES['chord-network-chart'].chartTypeKeys).toEqual(['chordNetworkChart']);
    expect(familiesForChart('chord-flow-chart').map((family) => family.id)).toEqual(['flow']);
    expect(CHART_ROLES['chord-flow-chart'].chartTypeKeys).toEqual(['chordFlowChart']);
    expect(drawingsFor('flow-sankey-chart')).toBeUndefined();
    expect(familiesForChart('flow-sankey-chart').map((family) => family.id)).toEqual(['flow']);
    const flow = CHART_FAMILIES.find((family) => family.id === 'flow');
    expect(flow?.alternatives.find((alt) => alt.id === 'flow-sankey-chart')?.when).toContain(
      'three or more stages',
    );
    expect(CHART_ROLES['flow-sankey-chart'].chartTypeKeys).toEqual([
      'flowSankeyChart',
      'multiStageSankeyChart',
    ]);
  });

  it('puts the incidents review card in the headline family as an alternative, not a main', () => {
    expect(drawingsFor('incidents-review-card')).toBeUndefined();
    expect(familiesForChart('incidents-review-card').map((family) => family.id)).toEqual(['headline']);
    expect(CHART_FAMILIES.filter((family) => family.id === 'headline')).toHaveLength(1);
    const headline = CHART_FAMILIES.find((family) => family.id === 'headline');
    expect(headline?.main).toBe('kpi-widget');
    expect(drawingsFor('kpi-widget')?.alternatives.map((role) => role.id)).toContain('incidents-review-card');
    const when = headline?.alternatives.find((alt) => alt.id === 'incidents-review-card')?.when;
    expect(when).toContain('aggregated incident counts by state');
    expect(when).toContain('network, region, site, or area');
    expect(when).toContain('The filter and the lifecycle track are optional');
    expect(when).toContain('A plain set of headline numbers stays a KPI');
    expect(CHART_ROLES['incidents-review-card'].chartTypeKeys).toEqual(['incidentsReviewCard']);
    expect(chartLabel('incidents-review-card')).toBe(
      'incidents review card (summarise incidents for one scope: aggregated counts by state and a total)',
    );
  });

  it('puts the asset health overview in the headline family as an alternative, not a main', () => {
    expect(drawingsFor('asset-health-overview')).toBeUndefined();
    expect(familiesForChart('asset-health-overview').map((family) => family.id)).toEqual(['headline']);
    expect(CHART_FAMILIES.filter((family) => family.id === 'headline')).toHaveLength(1);
    const headline = CHART_FAMILIES.find((family) => family.id === 'headline');
    expect(headline?.main).toBe('kpi-widget');
    const when = headline?.alternatives.find((alt) => alt.id === 'asset-health-overview')?.when;
    expect(when).toContain('agent population');
    expect(when).toContain('asset categories with health');
    expect(when).toContain('environment health at a glance');
    expect(when).toContain('stays the status gauge');
    expect(when).toContain('stays the KPI');
    expect(when).toContain('stays the network graph');
    expect(CHART_ROLES['asset-health-overview'].chartTypeKeys).toEqual(['assetHealthOverview']);
    expect(chartLabel('asset-health-overview')).toBe(
      'asset health overview (show environment health at a glance: agent population plus asset categories with health)',
    );
  });

  it('puts the heat strip in the distribution family as an alternative, for a sample split by many categories', () => {
    expect(drawingsFor('heat-strip-chart')).toBeUndefined();
    expect(familiesForChart('heat-strip-chart').map((family) => family.id)).toEqual(['distribution']);
    expect(CHART_ROLES['heat-strip-chart'].chartTypeKeys).toEqual(['heatStripChart']);
    const when = CHART_FAMILIES.find((family) => family.id === 'distribution')?.alternatives.find(
      (alt) => alt.id === 'heat-strip-chart',
    )?.when;
    expect(when).toContain('many categories, one row each');
    expect(when).toContain('range and median');
  });

  it('puts the dot strip in the ordered-series family as an alternative, for changes counted per period', () => {
    expect(drawingsFor('dot-strip-chart')).toBeUndefined();
    expect(familiesForChart('dot-strip-chart').map((family) => family.id)).toEqual(['ordered-series']);
    expect(CHART_ROLES['dot-strip-chart'].chartTypeKeys).toEqual(['dotStripChart']);
    const when = CHART_FAMILIES.find((family) => family.id === 'ordered-series')?.alternatives.find(
      (alt) => alt.id === 'dot-strip-chart',
    )?.when;
    expect(when).toContain('how many rose against how many fell');
    expect(when).toContain('not one line per category');
  });

  it('puts the arc diagram in the graph family as an alternative, for nodes that keep an order', () => {
    expect(drawingsFor('arc-diagram-chart')).toBeUndefined();
    expect(familiesForChart('arc-diagram-chart').map((family) => family.id)).toEqual(['graph']);
    expect(CHART_ROLES['arc-diagram-chart'].chartTypeKeys).toEqual(['arcDiagramChart']);
    const when = CHART_FAMILIES.find((family) => family.id === 'graph')?.alternatives.find(
      (alt) => alt.id === 'arc-diagram-chart',
    )?.when;
    expect(when).toContain('an order of their own');
    expect(when).toContain('stay the network graph');
  });

  it('puts the advanced sankey in the flow family as an alternative, for steps that are columns of the same rows', () => {
    expect(drawingsFor('advanced-sankey-chart')).toBeUndefined();
    expect(familiesForChart('advanced-sankey-chart').map((family) => family.id)).toEqual(['flow']);
    expect(CHART_ROLES['advanced-sankey-chart'].chartTypeKeys).toEqual(['advancedSankeyChart', 'columnSankeyChart']);
    const when = CHART_FAMILIES.find((family) => family.id === 'flow')?.alternatives.find(
      (alt) => alt.id === 'advanced-sankey-chart',
    )?.when;
    expect(when).toContain('different columns of the same rows');
    expect(when).toContain('stay the flow sankey');
  });

  it('puts the goals perimeter in the graph family as an alternative, not a main or a new family', () => {
    expect(drawingsFor('goals-perimeter')).toBeUndefined();
    expect(familiesForChart('goals-perimeter').map((family) => family.id)).toEqual(['graph']);
    expect(CHART_FAMILIES.filter((family) => family.id === 'graph')).toHaveLength(1);
    const graph = CHART_FAMILIES.find((family) => family.id === 'graph');
    expect(graph?.main).toBe('network-graph');
    expect(drawingsFor('network-graph')?.alternatives.map((role) => role.id)).toEqual([
      'goals-perimeter',
      'goals-insights',
      'bipartite-graph',
      'goals-dependency-graph',
      'reasoning-orchestration-graph',
      'arc-diagram-chart',
    ]);
    const when = graph?.alternatives.find((alt) => alt.id === 'goals-perimeter')?.when;
    expect(when).toContain('Many agents (or resources) are arranged around one shared goal');
    expect(when).toContain('health states and an optional exception count');
    expect(when).toContain('not a free-form adjacency list');
    expect(when).toContain('A general node–link exploration stays the network graph');
    expect(CHART_ROLES['goals-perimeter'].chartTypeKeys).toEqual(['goalsPerimeter']);
    expect(chartLabel('goals-perimeter')).toBe(
      'goals perimeter (monitor many agents around a shared goal: their health states, their links, and how many need attention)',
    );
  });

  it('puts the goal burst in the headline family as an alternative, after the asset health overview', () => {
    expect(drawingsFor('goal-burst')).toBeUndefined();
    expect(familiesForChart('goal-burst').map((family) => family.id)).toEqual(['headline']);
    const when = CHART_FAMILIES.find((family) => family.id === 'headline')?.alternatives.find(
      (alt) => alt.id === 'goal-burst',
    )?.when;
    expect(when).toContain('how long its calls take to be answered (p50 / p95)');
    expect(when).toContain('Without answer times the same rows stay the asset health overview');
    expect(CHART_ROLES['goal-burst'].chartTypeKeys).toEqual(['goalBurst', 'burst']);
    expect(chartLabel('goal-burst')).toBe(
      "goal burst (show one goal's traffic: how long its calls to each resource group take to be answered, and where they are held up)",
    );
  });

  it('puts the goals dependency graph in the graph family as an alternative, after the goals perimeter', () => {
    expect(drawingsFor('goals-dependency-graph')).toBeUndefined();
    expect(familiesForChart('goals-dependency-graph').map((family) => family.id)).toEqual(['graph']);
    const when = CHART_FAMILIES.find((family) => family.id === 'graph')?.alternatives.find(
      (alt) => alt.id === 'goals-dependency-graph',
    )?.when;
    expect(when).toContain('Up to eight goals stand against the resource groups they draw on');
    expect(when).toContain("what holds each goal's agents and where");
    expect(when).toContain('Agents one by one stay the goals perimeter');
    expect(CHART_ROLES['goals-dependency-graph'].chartTypeKeys).toEqual(['goalsDependencyGraph']);
    expect(chartLabel('goals-dependency-graph')).toBe(
      "goals dependency graph (trace what holds each goal's agents: the resource groups the goals draw on, and the cause, rule and owner of each hold)",
    );
  });

  it('puts the bipartite graph in the graph family as an alternative, after the goals perimeter', () => {
    expect(drawingsFor('bipartite-graph')).toBeUndefined();
    expect(familiesForChart('bipartite-graph').map((family) => family.id)).toEqual(['graph']);
    const graph = CHART_FAMILIES.find((family) => family.id === 'graph');
    expect(graph?.main).toBe('network-graph');
    const when = graph?.alternatives.find((alt) => alt.id === 'bipartite-graph')?.when;
    expect(when).toContain('Goals stand against the resource groups they draw on');
    expect(when).toContain('how much each goal draws on each group');
    expect(when).toContain('Agents one by one stay the goals perimeter');
    expect(when).toContain('a general node–link exploration stays the network graph');
    expect(CHART_ROLES['bipartite-graph'].chartTypeKeys).toEqual(['bipartiteGraph', 'bipartite']);
    expect(chartLabel('bipartite-graph')).toBe(
      'bipartite graph (show how much each goal draws on each resource group: the calls between them, and where agents are held)',
    );
  });

  it('puts goals and insights in the graph family as an alternative, after the goals perimeter', () => {
    expect(drawingsFor('goals-insights')).toBeUndefined();
    expect(familiesForChart('goals-insights').map((family) => family.id)).toEqual(['graph']);
    const when = CHART_FAMILIES.find((family) => family.id === 'graph')?.alternatives.find(
      (alt) => alt.id === 'goals-insights',
    )?.when;
    expect(when).toContain('claims that agents filed under a few goals');
    expect(when).toContain('the evidence behind the goal with the most claims');
    expect(when).toContain('Agents and their health states stay the goals perimeter');
    expect(CHART_ROLES['goals-insights'].chartTypeKeys).toEqual(['goalsInsights', 'goalInsights', 'insights', 'evidenceColumn']);
    expect(chartLabel('goals-insights')).toBe(
      'goals insights (show the evidence behind one goal: the claims its agents filed, how each reads against the goal, and the goals it shares evidence with)',
    );
  });

  it('puts the reasoning orchestration graph in the graph family as an alternative, not a main or a new family', () => {
    expect(drawingsFor('reasoning-orchestration-graph')).toBeUndefined();
    expect(familiesForChart('reasoning-orchestration-graph').map((family) => family.id)).toEqual(['graph']);
    expect(CHART_FAMILIES.filter((family) => family.id === 'graph')).toHaveLength(1);
    const graph = CHART_FAMILIES.find((family) => family.id === 'graph');
    expect(graph?.main).toBe('network-graph');
    expect(drawingsFor('network-graph')?.alternatives.map((role) => role.id)).toContain(
      'reasoning-orchestration-graph',
    );
    const when = graph?.alternatives.find((alt) => alt.id === 'reasoning-orchestration-graph')?.when;
    expect(when).toContain('Reasoning stages, candidate paths, models, or refinement steps form an inspectable orchestration graph');
    expect(when).toContain('with an active path to highlight');
    expect(when).toContain('not a free-form adjacency list');
    expect(when).toContain('A general node–link exploration stays the network graph');
    expect(CHART_ROLES['reasoning-orchestration-graph'].chartTypeKeys).toEqual(['reasoningOrchestrationGraph']);
    expect(chartLabel('reasoning-orchestration-graph')).toBe(
      'reasoning orchestration graph (inspect a reasoning or inference process: its stages, candidate paths, models, and refinement steps, with the active path highlighted)',
    );
    const meta = collectPortMetadata().find((item) => item.id === 'reasoning-orchestration-graph');
    expect(meta && chartTypeKeysOf(meta)).toEqual(['reasoningOrchestrationGraph']);
  });

  it('names a chart by what it shows', () => {
    expect(chartLabel('bar-chart')).toBe('bar chart (compare discrete groups on one metric)');
    expect(chartLabel('map-chart')).toBe('map chart (place a metric on geography)');
    expect(chartLabel('flow-sankey-chart')).toBe(
      'flow sankey chart (trace how much flows through three or more stages, such as cause to impact)',
    );
    expect(chartLabel('not-a-chart')).toBe('this chart');
  });
});
