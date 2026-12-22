import { describe, expect, it } from 'vitest';

import type { DataProfile } from '../spec/data-profile.js';
import {
  chartFamiliesFor,
  chartNamedByWords,
  discussChart,
  requestedChartFromUtterance,
  resolveChartName,
  utteranceNamesChart,
} from './discuss-chart.js';

const catalogIds = new Set(['bar-chart', 'map-chart', 'histogram-chart', 'kpi-widget', 'line-chart']);

const groups: DataProfile = {
  hasCategory: true,
  hasNumericMetric: true,
  categoryCardinality: 5,
  rowCount: 5,
  hasMapToken: true,
};

describe('discussChart', () => {
  it('resolves short names and chartType keys', () => {
    expect(resolveChartName('pie')).toBe('pie-chart');
    expect(resolveChartName('bar chart')).toBe('bar-chart');
    expect(resolveChartName('pieChart')).toBe('pie-chart');
    expect(resolveChartName('band utilization')).toBe('band-utilization-chart');
    expect(resolveChartName('bandUtilizationChart')).toBe('band-utilization-chart');
    expect(resolveChartName('not-a-chart')).toBeUndefined();
  });

  it('tells the multi-stage flow sankey apart from the two-column sankey', () => {
    expect(resolveChartName('flow sankey')).toBe('flow-sankey-chart');
    expect(resolveChartName('flowSankeyChart')).toBe('flow-sankey-chart');
    expect(resolveChartName('multiStageSankeyChart')).toBe('flow-sankey-chart');
    expect(resolveChartName('sankey')).toBe('sankey-chart');
    expect(chartNamedByWords('Trace the outages as a flow sankey.')).toBe('flow-sankey-chart');
    expect(chartNamedByWords('Show the moves as a sankey.')).toBe('sankey-chart');
    expect(requestedChartFromUtterance('Trace the outages as a flow sankey.', 'flow sankey')).toBe(
      'flow sankey',
    );
  });

  it('names the chord flow by its words and its chartType key', () => {
    expect(resolveChartName('chord flow')).toBe('chord-flow-chart');
    expect(resolveChartName('chordFlowChart')).toBe('chord-flow-chart');
    expect(chartNamedByWords('Show where each source ends up as a chord flow.')).toBe('chord-flow-chart');
    expect(chartNamedByWords('Show the moves as a sankey.')).toBe('sankey-chart');
    expect(resolveChartName('chord network')).toBe('chord-network-chart');
    expect(chartNamedByWords('Show who links to whom as a chord network.')).toBe('chord-network-chart');
  });

  it('names the advanced sankey by its words and its chartType keys, and leaves a plain sankey alone', () => {
    expect(resolveChartName('advanced sankey')).toBe('advanced-sankey-chart');
    expect(resolveChartName('advancedSankeyChart')).toBe('advanced-sankey-chart');
    expect(resolveChartName('columnSankeyChart')).toBe('advanced-sankey-chart');
    expect(chartNamedByWords('Show how accounts split by channel, plan and outcome as an advanced sankey.')).toBe(
      'advanced-sankey-chart',
    );
    expect(resolveChartName('sankey')).toBe('sankey-chart');
    expect(resolveChartName('flow sankey')).toBe('flow-sankey-chart');
  });

  it('names the heat strip by its words and its chartType key', () => {
    expect(resolveChartName('heat strip')).toBe('heat-strip-chart');
    expect(resolveChartName('heatStripChart')).toBe('heat-strip-chart');
    expect(chartNamedByWords('Show where each service latency falls as a heat strip.')).toBe('heat-strip-chart');
  });

  it('names the dot strip by its words and its chartType key', () => {
    expect(resolveChartName('dot strip')).toBe('dot-strip-chart');
    expect(resolveChartName('dotStripChart')).toBe('dot-strip-chart');
    expect(chartNamedByWords('Show which sectors rose and fell each month as a dot strip.')).toBe('dot-strip-chart');
  });

  it('names the arc diagram by its words and its chartType key', () => {
    expect(resolveChartName('arc diagram')).toBe('arc-diagram-chart');
    expect(resolveChartName('arcDiagramChart')).toBe('arc-diagram-chart');
    expect(chartNamedByWords('Show the imports between the layers as an arc diagram.')).toBe('arc-diagram-chart');
  });

  it('names the gantt chart by its words and its chartType key', () => {
    expect(resolveChartName('gantt')).toBe('gantt-chart');
    expect(resolveChartName('ganttChart')).toBe('gantt-chart');
    expect(chartNamedByWords('Lay the plan out as a gantt chart.')).toBe('gantt-chart');
  });

  it('offers the schedule family for a task with a start and an end, only when the host can draw it', () => {
    const profile: DataProfile = { hasCategory: true, hasTemporal: true, hasNumericMetric: true, rowCount: 6 };
    const columns = [
      { role: 'category', key: 'task' },
      { role: 'temporal', key: 'start_date' },
      { role: 'temporal', key: 'end_date' },
      { role: 'metric', key: 'progress' },
    ];
    const withGantt = new Set([...catalogIds, 'gantt-chart']);
    expect(chartFamiliesFor(profile, columns, 'comparison', withGantt)[0]?.id).toBe('schedule');
    expect(chartFamiliesFor(profile, columns, 'comparison', catalogIds).map((f) => f.id)).not.toContain('schedule');
    expect(
      chartFamiliesFor(profile, [{ role: 'category', key: 'task' }, { role: 'temporal', key: 'start_date' }], 'comparison', withGantt).map((f) => f.id),
    ).not.toContain('schedule');
  });

  it('keeps a named flow sankey in the flow group', () => {
    const discussion = discussChart({
      profile: { hasLinks: true, hasNodes: true, hasNumericMetric: true, rowCount: 6 },
      requestedChart: 'flow sankey',
      intent: 'graph',
      catalogIds: new Set([...catalogIds, 'sankey-chart', 'flow-sankey-chart']),
    });
    expect(discussion.drawId).toBe('flow-sankey-chart');
    expect(discussion.dataFamilies).toContain('flow');
    expect(discussion.poorFit).toBeUndefined();
    expect(discussion.chartWhy).toContain('is in this group, so it stays');
    expect(discussion.chartWhy).not.toContain('flow-sankey-chart');
  });

  it('opens the graph family to agents, their state and their goal, with or without links', () => {
    const profile: DataProfile = { hasCategory: true, rowCount: 10 };
    const agentColumns = [
      { role: 'category', key: 'agentid' },
      { role: 'geo', key: 'state' },
      { role: 'category', key: 'goal' },
    ];
    const drawable = new Set(['network-graph', 'goals-perimeter']);
    expect(chartFamiliesFor(profile, agentColumns, 'graph', drawable).map((family) => family.id)).toContain('graph');
    // Without the goal it is not agents around a goal, and without links not a graph.
    expect(
      chartFamiliesFor(profile, agentColumns.slice(0, 2), 'graph', drawable).map((family) => family.id),
    ).not.toContain('graph');
    // A host that cannot draw the perimeter keeps these columns out of the graph family.
    expect(chartFamiliesFor(profile, agentColumns, 'graph').map((family) => family.id)).not.toContain('graph');
    expect(
      chartFamiliesFor(profile, agentColumns, 'graph', new Set(['network-graph'])).map((family) => family.id),
    ).not.toContain('graph');
    // Goals against their groups, with the goals' agents by state, open it too.
    const boardColumns = [
      { role: 'category', key: 'goal' },
      { role: 'category', key: 'resourcegroup' },
      { role: 'metric', key: 'held' },
      { role: 'metric', key: 'healthy' },
    ];
    expect(chartFamiliesFor(profile, boardColumns, 'graph', drawable).map((family) => family.id)).toContain('graph');
    expect(
      chartFamiliesFor(profile, boardColumns.slice(0, 3), 'graph', drawable).map((family) => family.id),
    ).not.toContain('graph');
    // A node–link table still opens it through the profile, as before.
    expect(
      chartFamiliesFor({ hasNodes: true, hasLinks: true, rowCount: 4 }, undefined, 'graph').map((family) => family.id),
    ).toContain('graph');
  });

  it('opens the graph family to reasoning steps with a stage and an active path, when the host can draw them', () => {
    const profile: DataProfile = { hasCategory: true, hasNumericMetric: true, rowCount: 8 };
    const steps = [
      { role: 'category', key: 'stepid' },
      { role: 'category', key: 'parentid' },
      { role: 'category', key: 'stage' },
      { role: 'category', key: 'model' },
      { role: 'metric', key: 'score' },
      { role: 'category', key: 'active' },
    ];
    const drawable = new Set(['network-graph', 'reasoning-orchestration-graph']);
    const families = (columns: typeof steps, ids?: ReadonlySet<string>) =>
      chartFamiliesFor(profile, columns, 'graph', ids).map((family) => family.id);
    expect(families(steps, drawable)).toContain('graph');
    expect(families(steps, drawable)[0]).toBe('graph');
    // A depth works as well as a stage.
    expect(families(steps.map((c) => (c.key === 'stage' ? { ...c, key: 'depth' } : c)), drawable)).toContain('graph');
    // No active path, no stage or depth, or no link to a parent: not an orchestration.
    expect(families(steps.filter((c) => c.key !== 'active'), drawable)).not.toContain('graph');
    expect(families(steps.filter((c) => c.key !== 'stage'), drawable)).not.toContain('graph');
    expect(families(steps.filter((c) => c.key !== 'parentid'), drawable)).not.toContain('graph');
    // A host that cannot draw the orchestration keeps these columns out of the graph family.
    expect(families(steps)).not.toContain('graph');
    expect(families(steps, new Set(['network-graph']))).not.toContain('graph');
    // A node–link table still opens it through the profile, as before.
    expect(
      chartFamiliesFor({ hasNodes: true, hasLinks: true, rowCount: 4 }, undefined, 'graph').map((family) => family.id),
    ).toContain('graph');
  });

  it('opens the graph family to goals held on their resource groups when the host can draw the goals dependency graph', () => {
    const profile: DataProfile = { hasCategory: true, hasNumericMetric: true, rowCount: 8 };
    const columns = [
      { role: 'category', key: 'goal' },
      { role: 'category', key: 'resourcegroup' },
      { role: 'metric', key: 'agents' },
      { role: 'metric', key: 'held' },
    ];
    const drawable = new Set(['network-graph', 'goals-dependency-graph']);
    expect(chartFamiliesFor(profile, columns, 'graph', drawable).map((family) => family.id)).toContain('graph');
    // Without the agents held or the calls it is not goals against their groups.
    expect(
      chartFamiliesFor(profile, columns.slice(0, 3), 'graph', drawable).map((family) => family.id),
    ).not.toContain('graph');
    // A host that cannot draw the goals dependency graph keeps these columns out of the graph family.
    expect(chartFamiliesFor(profile, columns, 'graph').map((family) => family.id)).not.toContain('graph');
  });

  it('opens the graph family to goals against their resource groups when the host can draw the bipartite graph', () => {
    const profile: DataProfile = { hasCategory: true, hasNumericMetric: true, rowCount: 8 };
    const columns = [
      { role: 'category', key: 'goal' },
      { role: 'category', key: 'resource_group' },
      { role: 'metric', key: 'agents' },
      { role: 'metric', key: 'calls' },
    ];
    const drawable = new Set(['network-graph', 'bipartite-graph']);
    expect(chartFamiliesFor(profile, columns, 'graph', drawable).map((family) => family.id)).toContain('graph');
    // Without the calls or the agents held it is not goals against their groups.
    expect(
      chartFamiliesFor(profile, columns.slice(0, 3), 'graph', drawable).map((family) => family.id),
    ).not.toContain('graph');
    // A host that cannot draw the bipartite graph keeps these columns out of the graph family.
    expect(chartFamiliesFor(profile, columns, 'graph').map((family) => family.id)).not.toContain('graph');
    expect(
      chartFamiliesFor(profile, columns, 'graph', new Set(['network-graph', 'goals-perimeter'])).map((family) => family.id),
    ).not.toContain('graph');
  });

  it('opens the graph family to claims filed under goals when the host can draw goals and insights', () => {
    const profile: DataProfile = { hasCategory: true, hasNumericMetric: true, rowCount: 12 };
    const columns = [
      { role: 'label', key: 'claim' },
      { role: 'category', key: 'goal' },
      { role: 'metric', key: 'age' },
      { role: 'metric', key: 'sources' },
    ];
    const drawable = new Set(['network-graph', 'goals-insights']);
    expect(chartFamiliesFor(profile, columns, 'graph', drawable).map((family) => family.id)).toContain('graph');
    // Without the age it is not a column of evidence.
    expect(
      chartFamiliesFor(profile, [columns[0]!, columns[1]!, columns[3]!], 'graph', drawable).map((family) => family.id),
    ).not.toContain('graph');
    // A host that cannot draw goals and insights keeps these columns out of the graph family.
    expect(chartFamiliesFor(profile, columns, 'graph').map((family) => family.id)).not.toContain('graph');
  });

  it('names a chart only when the words contain that chart', () => {
    const research =
      'Do a research on Fairfax county real estate situation for last 3 months and create a list widgets to explain the demand, supply and prices, location best';
    expect(utteranceNamesChart(research, 'bar-chart')).toBe(false);
    expect(utteranceNamesChart('Show teams as a bar.', 'bar')).toBe(true);
    expect(utteranceNamesChart('Show a bar chart of sales.', 'bar-chart')).toBe(true);
    expect(utteranceNamesChart('Show a map.', 'map')).toBe(true);
    expect(utteranceNamesChart('Show the map.', 'map')).toBe(true);
    expect(utteranceNamesChart('Show the line.', 'line')).toBe(true);
    expect(utteranceNamesChart('Compare the bargain listings.', 'bar')).toBe(false);
    expect(utteranceNamesChart('Prices in the area for last quarter.', 'area-chart')).toBe(false);
    expect(requestedChartFromUtterance(research, 'bar-chart')).toBeUndefined();
    expect(requestedChartFromUtterance(undefined, 'bar-chart')).toBe('bar-chart');
    expect(requestedChartFromUtterance('Show a sankey.', 'not-a-chart')).toBe('not-a-chart');
    expect(requestedChartFromUtterance(research, 'line-chart', { followUp: true })).toBe('line-chart');
  });

  it('draws a pie when the share family matches and the catalog can render it', () => {
    const discussion = discussChart({
      profile: groups,
      requestedChart: 'pie',
      intent: 'comparison',
      catalogIds: new Set([...catalogIds, 'pie-chart']),
    });
    expect(discussion.awaitingUser).toBe(false);
    expect(discussion.drawId).toBe('pie-chart');
    expect(discussion.dataFamilies).toContain('part-to-whole');
  });

  it('suggests a line, not a histogram, for a monthly metric', () => {
    const discussion = discussChart({
      profile: {
        hasTemporal: true,
        hasNumericMetric: true,
        hasCategory: false,
        categoryCardinality: 0,
        rowCount: 8,
      },
      requestedChart: 'sankey',
      intent: 'comparison',
      catalogIds,
    });
    expect(discussion.suggestion).toBe('line-chart');
  });

  it('suggests the comparison main and does not substitute a chart it cannot draw', () => {
    const discussion = discussChart({
      profile: groups,
      requestedChart: 'sankey',
      intent: 'comparison',
      catalogIds,
    });
    expect(discussion.awaitingUser).toBe(true);
    expect(discussion.drawId).toBeUndefined();
    expect(discussion.suggestion).toBe('bar-chart');
    expect(discussion.dataFamilies).toContain('category-magnitude');
    expect(discussion.message).toContain('nothing was generated');
    expect(discussion.message).toContain('suggestion only');
  });

  it('draws an unfit chart the catalog can render and only suggests the closer one', () => {
    const discussion = discussChart({
      profile: groups,
      requestedChart: 'sankey',
      intent: 'comparison',
      catalogIds: new Set([...catalogIds, 'sankey-chart']),
    });
    expect(discussion.awaitingUser).toBe(false);
    expect(discussion.drawId).toBe('sankey-chart');
    expect(discussion.suggestion).toBe('bar-chart');
    expect(discussion.chartWhy).toContain('Drawing it');
    expect(discussion.chartWhy).toContain('stays sankey chart (show how much moves from a source category to a target category)');
    expect(discussion.chartWhy).not.toContain('sankey-chart');
    expect(discussion.poorFit).toBe(true);
  });

  it('draws a requested main that the catalog can render', () => {
    const discussion = discussChart({
      profile: groups,
      requestedChart: 'bar-chart',
      intent: 'summary',
      catalogIds,
    });
    expect(discussion.awaitingUser).toBe(false);
    expect(discussion.drawId).toBe('bar-chart');
    expect(discussion.chartWhy).toContain('discrete groups');
  });

  it('keeps a line when it is in the comparison group', () => {
    const discussion = discussChart({
      profile: groups,
      requestedChart: 'line',
      intent: 'comparison',
      catalogIds,
    });
    expect(discussion.awaitingUser).toBe(false);
    expect(discussion.drawId).toBe('line-chart');
    expect(discussion.suggestion).toBeUndefined();
  });

  it('does not offer a retry when the in-group chart cannot be drawn', () => {
    const discussion = discussChart({
      profile: groups,
      requestedChart: 'line',
      intent: 'comparison',
      catalogIds: new Set(['bar-chart', 'map-chart', 'kpi-widget']),
    });
    expect(discussion.awaitingUser).toBe(true);
    expect(discussion.drawId).toBeUndefined();
    expect(discussion.suggestion).toBeUndefined();
    expect(discussion.keepRequested).toBe(true);
    expect(discussion.message).toContain('stays line chart (show how a metric moves along an ordered axis)');
    expect(discussion.message).not.toContain('line-chart');
    expect(discussion.message).toContain('How do discrete groups compare');
    expect(discussion.message).not.toContain('category-magnitude');
    expect(discussion.message).toContain('Do not call again');
  });
});
