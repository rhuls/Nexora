import { describe, expect, it } from 'vitest';
import { bankrollForDaily, countBands, project, type CountBand } from '../src/blackjack/projection.js';
import { DEFAULT_RULES } from '../src/blackjack/types.js';
import { MEASURED_VARIANCE, TABLE_MINIMUM } from '../src/blackjack/staking.js';

// Dealing shoes is the slow part, so the bands are measured once and shared.
const bands = countBands(DEFAULT_RULES, { shoes: 120, seed: 7 });

describe('how often each count comes up', () => {
  it('is a distribution', () => {
    const total = bands.reduce((n, b) => n + b.frequency, 0);
    expect(total).toBeCloseTo(1, 10);
    for (const b of bands) expect(b.frequency).toBeGreaterThan(0);
  });

  it('is centred on zero, because a shoe is', () => {
    const mean = bands.reduce((n, b) => n + b.frequency * b.trueCount, 0);
    expect(Math.abs(mean)).toBeLessThan(0.6);
    const atOrBelowZero = bands.filter((b) => b.trueCount <= 0).reduce((n, b) => n + b.frequency, 0);
    expect(atOrBelowZero).toBeGreaterThan(0.5);
  });

  it('prices a higher count higher, which is the whole premise of counting', () => {
    const sorted = [...bands].sort((a, b) => a.trueCount - b.trueCount);
    for (let i = 1; i < sorted.length; i += 1) expect(sorted[i].edge).toBeGreaterThan(sorted[i - 1].edge);
  });

  it('puts the crossing from negative to positive near a true count of one', () => {
    const firstPositive = [...bands].sort((a, b) => a.trueCount - b.trueCount).find((b) => b.edge > 0);
    expect(firstPositive).toBeDefined();
    expect(firstPositive!.trueCount).toBeGreaterThanOrEqual(0);
    expect(firstPositive!.trueCount).toBeLessThanOrEqual(2);
  });

  it('reproduces exactly from the same seed, and differs from another', () => {
    const again = countBands(DEFAULT_RULES, { shoes: 40, seed: 11 });
    const same = countBands(DEFAULT_RULES, { shoes: 40, seed: 11 });
    expect(again).toEqual(same);
    expect(countBands(DEFAULT_RULES, { shoes: 40, seed: 12 })).not.toEqual(same);
  });
});

describe('what a bankroll is worth', () => {
  it('earns more the more there is, because the bet is a fraction of it', () => {
    const days = [20_000, 50_000, 100_000, 200_000].map((bankroll) => project(bands, { bankroll }).daily.expected);
    for (let i = 1; i < days.length; i += 1) expect(days[i]).toBeGreaterThan(days[i - 1]);
  });

  it('cannot bet its way out of a bankroll too small to matter', () => {
    const p = project(bands, { bankroll: 2000 });
    expect(p.daily.expected).toBeLessThanOrEqual(0);
    expect(p.riskOfRuin).toBe(1);
  });

  it('leaves the chance of a good day almost unchanged however big the bankroll', () => {
    // Kelly scales the bet with the bankroll, so the ratio of edge to swing barely moves. More
    // money buys bigger days, not better ones, and the panel exists to say so.
    const odds = [50_000, 100_000, 200_000, 400_000].map((b) => project(bands, { bankroll: b }).daily.profitableDayChance);
    for (const o of odds) expect(o).toBeGreaterThan(0.5);
    expect(Math.max(...odds) - Math.min(...odds)).toBeLessThan(0.02);
  });

  it('never claims a day is close to certain', () => {
    for (const b of [20_000, 100_000, 1_000_000]) {
      expect(project(bands, { bankroll: b }).daily.profitableDayChance).toBeLessThan(0.6);
    }
  });

  it('scales the day with the hands played', () => {
    const one = project(bands, { bankroll: 100_000, handsPerDay: 100 });
    const two = project(bands, { bankroll: 100_000, handsPerDay: 400 });
    expect(two.daily.expected / one.daily.expected).toBeCloseTo(4, 6);
    expect(two.daily.sd / one.daily.sd).toBeCloseTo(2, 6);
  });

  it('bets the table minimum where the edge does not justify a bet', () => {
    const p = project(bands, { bankroll: 100_000 });
    for (const b of p.bands) {
      expect(b.bet).toBeGreaterThanOrEqual(TABLE_MINIMUM);
      if (b.edge <= 0) expect(b.bet).toBe(TABLE_MINIMUM);
    }
  });

  it('uses the measured variance rather than one of its own', () => {
    const p = project(bands, { bankroll: 100_000 });
    const expected = Math.sqrt(p.bands.reduce((n, b) => n + b.frequency * b.bet * b.bet * MEASURED_VARIANCE, 0));
    expect(p.perHand.sd).toBeCloseTo(expected, 8);
  });
});

describe('the bankroll a daily target needs', () => {
  it('finds the smallest bankroll that reaches the target', () => {
    // The bet is rounded down to payable chips, so the expected day climbs in steps rather than
    // smoothly. The contract is the smallest bankroll that reaches the target, not one that lands
    // on it exactly — so the test is that it reaches it and that a shade less does not.
    for (const target of [100, 500, 1000]) {
      const needed = bankrollForDaily(bands, target);
      expect(needed).not.toBeNull();
      expect(project(bands, { bankroll: needed! }).daily.expected).toBeGreaterThanOrEqual(target);
      expect(project(bands, { bankroll: needed! * 0.98 }).daily.expected).toBeLessThan(target);
    }
  });

  it('asks for more as the target rises', () => {
    const a = bankrollForDaily(bands, 500)!;
    const b = bankrollForDaily(bands, 1000)!;
    expect(b).toBeGreaterThan(a);
  });

  it('returns nothing for a target no bankroll within the cap reaches', () => {
    expect(bankrollForDaily(bands, 1_000_000, { cap: 100_000 })).toBeNull();
  });

  it('needs nothing for a target of nothing', () => {
    expect(bankrollForDaily(bands, 0)).toBe(0);
  });
});
