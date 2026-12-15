// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Platform model's schedule window (moved here from ask-agent's
 * model-window): where `now` sits, the sentence a user reads, and the instants
 * a picker times its edges by. Times are local to PLATFORM_MODEL_SCHEDULE_TIMEZONE.
 */

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { parsePlatformModelSchedule, platformModelScheduleNotice, platformModelWindow } from '../src/platform-model-window.js';

const KEYS = ['PLATFORM_MODEL_ENABLED', 'PLATFORM_MODEL_BACKEND', 'PLATFORM_MODEL_SCHEDULE_ENABLED', 'PLATFORM_MODEL_SCHEDULE_TIMEZONE', 'PLATFORM_MODEL_SCHEDULE_UP', 'PLATFORM_MODEL_SCHEDULE_DOWN'];

// 2026-12-14 is a Monday; New York is on EST (UTC-5).
const MON_0600_EST = new Date('2026-12-14T11:00:00Z');
const MON_1000_EST = new Date('2026-12-14T15:00:00Z');
const MON_1800_EST = new Date('2026-12-14T23:00:00Z');
const SAT_1000_EST = new Date('2026-12-19T15:00:00Z');

function schedule(up: string, down: string): void {
  process.env.PLATFORM_MODEL_ENABLED = 'true';
  process.env.PLATFORM_MODEL_BACKEND = 'self-hosted';
  process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'true';
  process.env.PLATFORM_MODEL_SCHEDULE_TIMEZONE = 'America/New_York';
  process.env.PLATFORM_MODEL_SCHEDULE_UP = up;
  process.env.PLATFORM_MODEL_SCHEDULE_DOWN = down;
}

beforeEach(() => { for (const k of KEYS) delete process.env[k]; });
afterEach(() => { for (const k of KEYS) delete process.env[k]; });

describe('platformModelWindow', () => {
  it('disabled: no model of its own, with the own-key sentence', () => {
    expect(platformModelWindow(MON_1000_EST)).toEqual({
      state: 'disabled',
      message: 'This platform has no model of its own — choose an AI provider and key.',
      resumesAt: null,
      closesAt: null,
    });
  });

  it('enabled with no schedule: always on', () => {
    process.env.PLATFORM_MODEL_ENABLED = 'true';
    process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'false';
    expect(platformModelWindow(MON_1000_EST)).toEqual({ state: 'always-on', message: null, resumesAt: null, closesAt: null });
  });

  it('inside the window: open, with the instant it closes', () => {
    schedule('45 7 * * 1-5', '0 17 * * 1-5');
    expect(platformModelWindow(MON_1000_EST)).toEqual({ state: 'open', message: null, resumesAt: null, closesAt: '2026-12-14T22:00:00.000Z' });
  });

  it('before the window: closed, back the same day — the scheduled-off sentence', () => {
    schedule('45 7 * * *', '0 17 * * *');
    expect(platformModelWindow(MON_0600_EST)).toEqual({
      state: 'closed',
      message: 'The platform model runs 07:45-17:00 EST and is off right now; back at 07:45',
      resumesAt: '2026-12-14T12:45:00.000Z',
      closesAt: null,
    });
  });

  it('after the window on a weekday schedule: names the days and the day it is back', () => {
    schedule('45 7 * * 1-5', '0 17 * * 1-5');
    expect(platformModelWindow(MON_1800_EST)).toMatchObject({
      state: 'closed',
      message: 'The platform model runs 07:45-17:00 EST, Monday to Friday, and is off right now; back Tuesday at 07:45',
      resumesAt: '2026-12-15T12:45:00.000Z',
    });
    expect(platformModelWindow(SAT_1000_EST)).toMatchObject({ state: 'closed', resumesAt: '2026-12-21T12:45:00.000Z' });
  });

  it('reads the clock in the zone, with the abbreviation in force (EDT in summer)', () => {
    schedule('45 7 * * *', '0 17 * * *');
    const summer0600 = new Date('2026-07-06T10:00:00Z');
    expect(platformModelWindow(summer0600)).toMatchObject({
      state: 'closed',
      message: 'The platform model runs 07:45-17:00 EDT and is off right now; back at 07:45',
      resumesAt: '2026-07-06T11:45:00.000Z',
    });
  });
});

describe('parsePlatformModelSchedule (the cron-shape rule)', () => {
  it('reads a plain window', () => {
    const r = parsePlatformModelSchedule('45 7 * * MON-FRI', '0 17 * * 1-5');
    expect(r).toMatchObject({ ok: true, schedule: { startMinute: 465, endMinute: 1020 } });
  });

  it('names what is wrong, and which setting', () => {
    expect(parsePlatformModelSchedule('*/5 7 * * *', '0 17 * * *')).toMatchObject({ ok: false, setting: 'PLATFORM_MODEL_SCHEDULE_UP' });
    expect(parsePlatformModelSchedule('45 7 * * 1-5', '0 17 * * *')).toMatchObject({ ok: false, setting: 'PLATFORM_MODEL_SCHEDULE_DOWN' });
    expect(parsePlatformModelSchedule('0 17 * * *', '45 7 * * *')).toMatchObject({ ok: false, setting: 'PLATFORM_MODEL_SCHEDULE_DOWN' });
  });
});

describe('platformModelScheduleNotice (a self-hosted call that failed at TCP)', () => {
  const REFUSED = 'Cannot connect to API: connect ECONNREFUSED 10.0.0.1:12434';

  it('says nothing for a cloud provider or a failure that is not a connection failure', () => {
    schedule('45 7 * * *', '0 17 * * *');
    expect(platformModelScheduleNotice('platform-bedrock', REFUSED, MON_0600_EST)).toBeUndefined();
    expect(platformModelScheduleNotice('openai-compatible', 'HTTP 404 model not found', MON_0600_EST)).toBeUndefined();
  });

  it('outside the window, the scheduled-off sentence', () => {
    schedule('45 7 * * *', '0 17 * * *');
    expect(platformModelScheduleNotice('openai-compatible', REFUSED, MON_0600_EST)).toBe('The platform model runs 07:45-17:00 EST and is off right now; back at 07:45');
  });

  it('inside the window, "may still be starting"', () => {
    schedule('45 7 * * *', '0 17 * * *');
    expect(platformModelScheduleNotice('openai-compatible', REFUSED, MON_1000_EST)).toMatch(/scheduled to be running now \(07:45-17:00 EST\).*starting up/);
  });

  it('with no schedule, "may be switched off" — never a guessed window', () => {
    process.env.PLATFORM_MODEL_ENABLED = 'true';
    process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'false';
    expect(platformModelScheduleNotice('openai-compatible', REFUSED, MON_1000_EST)).toMatch(/not responding\. It may be switched off/);
  });
});
