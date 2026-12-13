// What a bankroll is worth per day, and how wide the day is.
//
// Nothing here is a published figure or a typed-in constant. The frequency of each true count is
// measured by dealing shoes, and the edge at each count is solved from the average composition
// actually seen at that count. The bet is whatever `adviseStake` would really bet, table minimum
// and chip rounding included, so the projection describes this app's behaviour rather than an
// idealised one.
//
// The honest caveat lives in the output: a day is so much wider than its mean that the expected
// figure says very little about any particular day, and the panel built on this reports both.

import { normalCdf } from './statistics.js';
import { CHIPS, MEASURED_VARIANCE, TABLE_MINIMUM, adviseStake } from './staking.js';
import { playerEV } from './edge.js';
import { freshShoe, type Composition, type Rules } from './types.js';
import { runningCount } from './trainer.js';

/** Deterministic generator, so a projection can be reproduced from its seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface CountBand {
  /** The band's true count, floored. The lowest and highest bands absorb the tails. */
  trueCount: number;
  /** Share of betting rounds that start at this count. */
  frequency: number;
  /** Player EV per unit staked, solved from the average composition seen at this count. */
  edge: number;
  rounds: number;
}

export interface BandOptions {
  shoes?: number;
  /** Share of the shoe dealt before the shuffle. */
  penetration?: number;
  /** Cards consumed per betting round at the table being modelled. */
  cardsPerRound?: number;
  seed?: number;
  minTrueCount?: number;
  maxTrueCount?: number;
}

/**
 * How often each true count comes up, and what it is worth.
 *
 * Counts are observed by dealing shoes card by card and reading the count at the start of each
 * betting round, which is the only moment a bet can be sized. Compositions are averaged within a
 * band and solved once, because solving every shoe state is far more work than the answer is worth.
 */
export function countBands(rules: Rules, options: BandOptions = {}): CountBand[] {
  const {
    shoes = 400, penetration = 0.75, cardsPerRound = 8, seed = 20261213,
    minTrueCount = -5, maxTrueCount = 6,
  } = options;
  const rng = mulberry32(seed);
  const band = (tc: number): number => Math.min(maxTrueCount, Math.max(minTrueCount, Math.floor(tc)));

  const sums = new Map<number, { comp: Composition; rounds: number }>();
  const total = rules.decks * 52;

  for (let s = 0; s < shoes; s += 1) {
    // A shoe as a bag of ranks, drawn without replacement.
    const comp = freshShoe(rules.decks);
    const seen: number[] = [];
    let left = total;
    const stop = Math.floor(total * penetration);

    while (seen.length + cardsPerRound <= stop) {
      const decksLeft = left / 52;
      const tc = decksLeft <= 0.25 ? 0 : runningCount(seen) / decksLeft;
      const key = band(tc);
      let entry = sums.get(key);
      if (!entry) { entry = { comp: new Array<number>(10).fill(0), rounds: 0 }; sums.set(key, entry); }
      for (let i = 0; i < 10; i += 1) entry.comp[i] += comp[i];
      entry.rounds += 1;

      for (let c = 0; c < cardsPerRound; c += 1) {
        let pick = rng() * left;
        let rank = 0;
        while (pick >= comp[rank]) { pick -= comp[rank]; rank += 1; }
        comp[rank] -= 1; left -= 1; seen.push(rank);
      }
    }
  }

  const rounds = [...sums.values()].reduce((n, e) => n + e.rounds, 0);
  return [...sums.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([trueCount, e]) => ({
      trueCount,
      frequency: e.rounds / rounds,
      rounds: e.rounds,
      edge: playerEV(e.comp.map((n) => n / e.rounds), rules),
    }));
}

export interface ProjectionInput {
  bankroll: number;
  kellyFraction?: number;
  handsPerDay?: number;
  chips?: readonly number[];
}

export interface Projection {
  bankroll: number;
  kellyFraction: number;
  handsPerDay: number;
  bands: Array<CountBand & { bet: number }>;
  averageBet: number;
  perHand: { ev: number; sd: number };
  daily: { expected: number; sd: number; profitableDayChance: number };
  /** Chance the bankroll is gone before the edge asserts itself, at this betting scheme. */
  riskOfRuin: number;
  /** Days before the expected profit is two standard deviations clear of zero. */
  daysToSignificance: number | null;
}

export function project(bands: readonly CountBand[], input: ProjectionInput): Projection {
  const { bankroll, kellyFraction = 0.5, handsPerDay = 309, chips = CHIPS } = input;
  let ev = 0;
  let variance = 0;
  let averageBet = 0;
  const priced = bands.map((b) => {
    const advice = adviseStake({ bankroll, edge: b.edge, kellyFraction, chips });
    // You cannot be dealt a hand without a bet on it, so a sit-out still costs the minimum.
    const bet = advice.stake > 0 ? advice.stake : Math.min(TABLE_MINIMUM, bankroll);
    ev += b.frequency * bet * b.edge;
    variance += b.frequency * bet * bet * MEASURED_VARIANCE;
    averageBet += b.frequency * bet;
    return { ...b, bet };
  });

  const sd = Math.sqrt(variance);
  const dailySd = sd * Math.sqrt(handsPerDay);
  const dailyExpected = ev * handsPerDay;

  return {
    bankroll,
    kellyFraction,
    handsPerDay,
    bands: priced,
    averageBet,
    perHand: { ev, sd },
    daily: {
      expected: dailyExpected,
      sd: dailySd,
      profitableDayChance: dailySd > 0 ? normalCdf(dailyExpected / dailySd) : 0,
    },
    riskOfRuin: ev <= 0 || sd <= 0 ? 1 : Math.min(1, Math.exp((-2 * ev * bankroll) / (sd * sd))),
    // n days: mean n*m, sd s*sqrt(n). Two sigma clear when n*m > 2*s*sqrt(n), i.e. n > (2s/m)^2.
    daysToSignificance: dailyExpected > 0 ? Math.ceil((2 * dailySd / dailyExpected) ** 2) : null,
  };
}

/** The smallest bankroll whose expected day reaches `target`, or null if none within `cap`. */
export function bankrollForDaily(
  bands: readonly CountBand[], target: number, input: Omit<ProjectionInput, 'bankroll'> & { cap?: number } = {},
): number | null {
  const { cap = 50_000_000, ...rest } = input;
  if (target <= 0) return 0;
  if (project(bands, { ...rest, bankroll: cap }).daily.expected < target) return null;
  let lo = 0;
  let hi = cap;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (project(bands, { ...rest, bankroll: mid }).daily.expected < target) lo = mid;
    else hi = mid;
  }
  return hi;
}
