// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The one schedule-window implementation the Platform model and Ask share:
 * `parseSchedule` (the cron-shape rule, naming the settings of whichever schedule
 * it reads) and `scheduleWindow` (where `now` sits, the sentence, the instants).
 * It reads no environment: each caller hands it its own settings.
 */

import { describe, expect, it } from '@jest/globals';
import { parseSchedule, scheduleWindow, type ScheduleWindowSettings } from '../src/schedule-window.js';

// 2026-12-14 is a Monday; New York is on EST (UTC-5).
const MON_1000_EST = new Date('2026-12-14T15:00:00Z');
const WED_0700_EST = new Date('2026-12-16T12:00:00Z');
const WED_1000_EST = new Date('2026-12-16T15:00:00Z');
const FRI_1800_EST = new Date('2026-12-18T23:00:00Z');

const ask = (over: Partial<ScheduleWindowSettings> = {}): ScheduleWindowSettings => ({
  subject: 'Ask',
  prefix: 'ASK_AGENT_SCHEDULE',
  enabled: true,
  timeZone: 'America/New_York',
  up: '0 8 * * 3,5',
  down: '0 17 * * 3,5',
  ...over,
});

describe('scheduleWindow', () => {
  it('not enabled (false or unset): always on', () => {
    for (const enabled of [false, null]) {
      expect(scheduleWindow(ask({ enabled }), MON_1000_EST)).toEqual({ state: 'always-on', message: null, resumesAt: null, closesAt: null });
    }
  });

  it('inside the window: open, with the instant it closes', () => {
    expect(scheduleWindow(ask(), WED_1000_EST)).toEqual({ state: 'open', message: null, resumesAt: null, closesAt: '2026-12-16T22:00:00.000Z' });
  });

  it('outside it: closed, the sentence names its subject and days, back on the next window day', () => {
    expect(scheduleWindow(ask(), MON_1000_EST)).toEqual({
      state: 'closed',
      message: 'Ask runs 08:00-17:00 EST on Wednesday and Friday, and is off right now; back Wednesday at 08:00',
      resumesAt: '2026-12-16T13:00:00.000Z',
      closesAt: null,
    });
    expect(scheduleWindow(ask(), WED_0700_EST)).toMatchObject({ state: 'closed', message: expect.stringMatching(/; back at 08:00$/), resumesAt: '2026-12-16T13:00:00.000Z' });
    expect(scheduleWindow(ask(), FRI_1800_EST)).toMatchObject({ state: 'closed', resumesAt: '2026-12-23T13:00:00.000Z' });
  });

  it('the Platform model\'s sentence comes from the same code', () => {
    const platform = ask({ subject: 'The platform model', prefix: 'PLATFORM_MODEL_SCHEDULE', up: '45 7 * * 1-5', down: '0 17 * * 1-5' });
    expect(scheduleWindow(platform, new Date('2026-12-14T11:00:00Z')).message).toBe('The platform model runs 07:45-17:00 EST, Monday to Friday, and is off right now; back at 07:45');
  });

  it('an unreadable schedule or zone is not a window (a service refuses to start with one)', () => {
    expect(scheduleWindow(ask({ up: 'garbage' }), MON_1000_EST).state).toBe('always-on');
    expect(scheduleWindow(ask({ timeZone: 'Mars/Olympus' }), MON_1000_EST).state).toBe('always-on');
  });
});

describe('parseSchedule (the cron-shape rule)', () => {
  it('reads a plain window', () => {
    expect(parseSchedule('0 8 * * WED,FRI', '0 17 * * 3,5', 'ASK_AGENT_SCHEDULE')).toMatchObject({ ok: true, schedule: { startMinute: 480, endMinute: 1020 } });
  });

  it('names the setting of the schedule it reads', () => {
    expect(parseSchedule('*/5 8 * * 3,5', '0 17 * * 3,5', 'ASK_AGENT_SCHEDULE')).toMatchObject({ ok: false, setting: 'ASK_AGENT_SCHEDULE_UP', problem: expect.stringContaining('ASK_AGENT_SCHEDULE_UP="*/5 8 * * 3,5"') });
    expect(parseSchedule('0 8 * * 3,5', '0 17 * * 3', 'ASK_AGENT_SCHEDULE')).toMatchObject({
      ok: false, setting: 'ASK_AGENT_SCHEDULE_DOWN', problem: 'ASK_AGENT_SCHEDULE_DOWN must name the same days of week as ASK_AGENT_SCHEDULE_UP',
    });
    expect(parseSchedule('0 17 * * *', '0 8 * * *', 'ASK_AGENT_SCHEDULE')).toMatchObject({ ok: false, setting: 'ASK_AGENT_SCHEDULE_DOWN', problem: expect.stringContaining('later in the day than ASK_AGENT_SCHEDULE_UP') });
    expect(parseSchedule('', '0 17 * * *', 'PLATFORM_MODEL_SCHEDULE')).toMatchObject({ ok: false, setting: 'PLATFORM_MODEL_SCHEDULE_UP' });
  });
});

describe('scheduleWindow across a DST change (America/New_York)', () => {
  // 2026-11-01 (Sunday): 02:00 EDT falls back to 01:00 EST, so 01:00-02:00 happens twice.
  const fallBack = ask({ up: '0 0 * * *', down: '30 1 * * *' });

  it('fall-back: DOWN in the repeated hour closes the window at its FIRST 01:30, and the second 01:00-01:30 stays closed', () => {
    // 01:15 EDT, before the first 01:30: open, closing at the first 01:30 (05:30Z).
    expect(scheduleWindow(fallBack, new Date('2026-11-01T05:15:00Z'))).toMatchObject({ state: 'open', closesAt: '2026-11-01T05:30:00.000Z' });
    // 01:15 EST, the repeated hour (06:15Z): the window already closed today.
    const second = scheduleWindow(fallBack, new Date('2026-11-01T06:15:00Z'));
    expect(second.state).toBe('closed');
    expect(second.resumesAt).toBe('2026-11-02T05:00:00.000Z');
  });

  // 2026-03-08 (Sunday): 02:00 EST springs forward to 03:00 EDT, so 02:30 never happens that day.
  const springForward = ask({ up: '30 2 * * *', down: '0 17 * * *' });

  it('spring-forward: UP in the gap opens when the schedule says it fires (03:30 EDT), never earlier', () => {
    // 03:10 EDT (07:10Z): civilly past 02:30, but UP has not fired yet.
    const early = scheduleWindow(springForward, new Date('2026-03-08T07:10:00Z'));
    expect(early.state).toBe('closed');
    expect(early.resumesAt).toBe('2026-03-08T07:30:00.000Z');
    // 03:45 EDT: open, closing at 17:00 EDT (21:00Z).
    expect(scheduleWindow(springForward, new Date('2026-03-08T07:45:00Z'))).toMatchObject({ state: 'open', closesAt: '2026-03-08T21:00:00.000Z' });
  });

  it('an ordinary day is unchanged at both edges: open AT up, closed AT down', () => {
    expect(scheduleWindow(ask(), new Date('2026-12-16T13:00:00Z')).state).toBe('open');
    expect(scheduleWindow(ask(), new Date('2026-12-16T22:00:00Z')).state).toBe('closed');
  });
});
