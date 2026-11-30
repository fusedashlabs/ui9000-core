import { describe, expect, it } from 'vitest';

import { ganttChartFits, ganttChartPayload } from './gantt-chart.js';

const rows = [
  { Task: 'Research', Phase: 'Discover', 'Start Date': '2026-11-02', 'End Date': '2026-11-13', Owner: 'Mihai', Done: 100 },
  { Task: 'Build', Phase: 'Develop', 'Start Date': '2026-11-16', 'End Date': '2026-12-04', Owner: 'Andrei', Done: 0 },
];

describe('ganttChartPayload', () => {
  it('maps the columns by position, with the phase as the group', () => {
    expect(ganttChartPayload({}, rows)).toEqual({
      chartType: 'ganttChart',
      name: 'gantt-chart',
      xAxe: ['Task', 'Start Date', 'End Date', '', 'Owner'],
      yAxe: ['Done'],
      groupBy: ['Phase'],
      axisDetails: {
        Task: { label: 'Task' },
        'Start Date': { label: 'Start Date' },
        'End Date': { label: 'End Date' },
        Phase: { label: 'Phase' },
        Owner: { label: 'Owner' },
        Done: { label: 'Done' },
      },
      data: rows,
    });
  });

  it('leaves out what it does not read, and the tail of positions nothing fills', () => {
    const payload = ganttChartPayload({}, [{ name: 'a', start: '2026-11-02', end: '2026-11-05', secret: 'x' }]) as {
      xAxe: string[];
      yAxe: string[];
      groupBy?: string[];
      data: Record<string, unknown>[];
    };
    expect(payload.xAxe).toEqual(['name', 'start', 'end']);
    expect(payload.yAxe).toEqual([]);
    expect(payload.groupBy).toBeUndefined();
    expect(payload.data).toEqual([{ name: 'a', start: '2026-11-02', end: '2026-11-05' }]);
  });

  it('is null without a task, a start and an end, or without a start it can read', () => {
    expect(ganttChartPayload({}, [])).toBeNull();
    expect(ganttChartPayload({}, [{ task: 'a', start: '2026-11-02' }])).toBeNull();
    expect(ganttChartPayload({}, [{ task: 'a', start: 'soon', end: 'later' }])).toBeNull();
  });
});

describe('ganttChartFits', () => {
  it('is true for the rows of a schedule and false for anything else', () => {
    expect(ganttChartFits(rows)).toBe(true);
    expect(ganttChartFits([{ team: 'a', score: 1 }])).toBe(false);
    expect(ganttChartFits('rows')).toBe(false);
  });
});
