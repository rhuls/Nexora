import { describe, expect, it } from 'vitest';
import {
  CHIPS, MEASURED_VARIANCE, TABLE_MINIMUM, adviseStake, bankrollForMinimumBet,
  chipsFor, largestPayableAtMost, riskOfRuin, settleMoney,
} from '../src/blackjack/staking.js';

describe('paying a stake in chips', () => {
  it('rounds down to what the chips can actually make', () => {
    expect(largestPayableAtMost(99)).toBe(90);
    expect(largestPayableAtMost(20)).toBe(20);
    expect(largestPayableAtMost(1234)).toBe(1230);
  });

  it('cannot make thirty from a twenty and a fifty, and does not pretend to', () => {
    // Twenty and fifty reach every multiple of ten from forty up, and twenty itself. Not thirty.
    expect(largestPayableAtMost(30)).toBe(20);
    expect(chipsFor(30)).toEqual([]);
    expect(chipsFor(40)).toEqual([20, 20]);
    expect(chipsFor(70)).toEqual([50, 20]);
  });

  it('never returns a stake below the table minimum', () => {
    expect(largestPayableAtMost(19)).toBe(0);
    expect(largestPayableAtMost(0)).toBe(0);
    expect(largestPayableAtMost(-50)).toBe(0);
  });

  it('breaks an amount into chips that add back up to it', () => {
    for (const amount of [20, 70, 350, 1230, 200000]) {
      const chips = chipsFor(amount);
      expect(chips.reduce((a, b) => a + b, 0)).toBe(amount);
      for (const chip of chips) expect(CHIPS).toContain(chip);
    }
  });
});

describe('what to stake', () => {
  const bankroll = 10_000;

  it('stakes nothing on a negative edge, whatever the bankroll', () => {
    // The fresh-shoe edge at these rules, measured by the project's own solver.
    const advice = adviseStake({ bankroll: 1_000_000, edge: -0.00456 });
    expect(advice.verdict).toBe('SIT_OUT');
    expect(advice.stake).toBe(0);
    expect(advice.fullKelly).toBe(0);
    // And it says what a minimum bet would cost rather than suggesting one.
    expect(advice.minimumBetExpectation).toBeCloseTo(20 * -0.00456, 10);
  });

  it('sizes a positive edge by Kelly and rounds down to chips', () => {
    // f* = 0.0129 / 1.3138 = 0.98% of bankroll; at half Kelly, 0.49% of 10,000 = 49.09 -> 40.
    const advice = adviseStake({ bankroll, edge: 0.0129, kellyFraction: 0.5 });
    expect(advice.verdict).toBe('BET');
    expect(advice.fullKelly).toBeCloseTo(0.0129 / MEASURED_VARIANCE, 10);
    expect(advice.rawStake).toBeCloseTo(bankroll * (0.0129 / MEASURED_VARIANCE) * 0.5, 8);
    expect(advice.stake).toBe(40);
    expect(advice.stake).toBeLessThanOrEqual(advice.rawStake);
    expect(advice.chips.reduce((a, b) => a + b, 0)).toBe(advice.stake);
  });

  it('scales the stake with the edge', () => {
    const stakes = [0.005, 0.01, 0.02, 0.04].map((edge) => adviseStake({ bankroll: 200_000, edge }).stake);
    for (let i = 1; i < stakes.length; i += 1) expect(stakes[i]).toBeGreaterThan(stakes[i - 1]);
  });

  it('refuses when the bankroll cannot cover the minimum', () => {
    const advice = adviseStake({ bankroll: 15, edge: 0.02 });
    expect(advice.verdict).toBe('SIT_OUT');
    expect(advice.canCoverMinimum).toBe(false);
  });

  it('refuses when the minimum would over-bet a real edge', () => {
    // A genuine edge, but a bankroll so small that 20 is more than Kelly supports.
    const advice = adviseStake({ bankroll: 500, edge: 0.005, kellyFraction: 0.5 });
    expect(advice.rawStake).toBeLessThan(TABLE_MINIMUM);
    expect(advice.verdict).toBe('SIT_OUT');
    expect(advice.stake).toBe(0);
    expect(advice.reason).toContain('over-betting');
  });

  it('never stakes more than the bankroll', () => {
    const advice = adviseStake({ bankroll: 100, edge: 0.9, kellyFraction: 1 });
    expect(advice.stake).toBeLessThanOrEqual(100);
  });

  it('halving the Kelly fraction halves the fraction staked', () => {
    const full = adviseStake({ bankroll, edge: 0.02, kellyFraction: 1 });
    const half = adviseStake({ bankroll, edge: 0.02, kellyFraction: 0.5 });
    expect(half.appliedFraction).toBeCloseTo(full.appliedFraction / 2, 12);
  });
});

describe('how much bankroll is needed', () => {
  it('is the point where the table minimum stops over-betting the edge', () => {
    const needed = bankrollForMinimumBet({ edge: 0.00412, kellyFraction: 0.5 })!;
    // Matches the figure quoted from the measured edge at a true count near +1.7.
    expect(needed).toBeGreaterThan(12_000);
    expect(needed).toBeLessThan(13_500);
    // At exactly that bankroll, Kelly supports the minimum and no more.
    expect(adviseStake({ bankroll: needed, edge: 0.00412, kellyFraction: 0.5 }).rawStake).toBeCloseTo(TABLE_MINIMUM, 6);
  });

  it('needs less as the edge grows', () => {
    const at = (edge: number): number => bankrollForMinimumBet({ edge })!;
    expect(at(0.0129)).toBeLessThan(at(0.00412));
    expect(at(0.034)).toBeLessThan(at(0.0129));
  });

  it('has no answer for an edge that is not positive', () => {
    expect(bankrollForMinimumBet({ edge: 0 })).toBeNull();
    expect(bankrollForMinimumBet({ edge: -0.00456 })).toBeNull();
  });
});

describe('risk of ruin', () => {
  it('is certain on a negative edge, however large the bankroll', () => {
    expect(riskOfRuin({ bankroll: 1_000_000, stake: 20, edge: -0.00456 })).toBe(1);
  });

  it('falls as the bankroll grows against a real edge', () => {
    const r = [1_000, 10_000, 100_000].map((bankroll) => riskOfRuin({ bankroll, stake: 20, edge: 0.01 }));
    expect(r[0]).toBeGreaterThan(r[1]);
    expect(r[1]).toBeGreaterThan(r[2]);
    expect(r[2]).toBeLessThan(0.01);
  });

  it('is nothing when nothing is staked', () => {
    expect(riskOfRuin({ bankroll: 1000, stake: 0, edge: 0.01 })).toBe(0);
  });
});

describe('what a hand returns', () => {
  it('returns the stake on a push and nothing more', () => {
    expect(settleMoney({ stake: 200, result: 'push' })).toBe(0);
    expect(settleMoney({ stake: 200, result: 'push', doubled: true })).toBe(0);
  });

  it('pays the table rate on a natural', () => {
    expect(settleMoney({ stake: 200, result: 'win', natural: true })).toBe(300);
    expect(settleMoney({ stake: 200, result: 'win', natural: true, blackjackPays: 1.2 })).toBe(240);
  });

  it('pays and costs twice on a doubled hand', () => {
    expect(settleMoney({ stake: 200, result: 'win', doubled: true })).toBe(400);
    expect(settleMoney({ stake: 200, result: 'lose', doubled: true })).toBe(-400);
  });

  it('pays and costs the stake otherwise', () => {
    expect(settleMoney({ stake: 200, result: 'win' })).toBe(200);
    expect(settleMoney({ stake: 200, result: 'lose' })).toBe(-200);
  });

  it('returns nothing when nothing was staked', () => {
    for (const result of ['win', 'lose', 'push'] as const) {
      expect(settleMoney({ stake: 0, result })).toBe(0);
    }
  });

  it('six-to-five costs a natural a quarter of its win', () => {
    const fair = settleMoney({ stake: 1000, result: 'win', natural: true, blackjackPays: 1.5 });
    const short = settleMoney({ stake: 1000, result: 'win', natural: true, blackjackPays: 1.2 });
    expect(fair - short).toBe(300);
  });
});
