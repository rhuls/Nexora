// How much to put on a hand, and when the answer is nothing.
//
// Blackjack is not a simple binary bet, so the odds form of Kelly does not apply. The usable form
// is f* = edge / variance: the fraction of a bankroll to stake when an edge of `edge` is available
// in a game whose per-hand variance is `variance`.
//
// On a fresh shoe the edge at these rules is negative, and Kelly's answer to a negative edge is to
// stake nothing. That is not a safety rail bolted on afterwards — it falls out of the arithmetic,
// and every function here reports it rather than rounding it up to the table minimum.

/** The chips available, smallest first. The smallest is also the table minimum. */
export const CHIPS: readonly number[] = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000];

export const TABLE_MINIMUM = CHIPS[0];

/**
 * Per-hand variance of optimal play, measured from this project's own simulator over 200,000 hands
 * at six decks, dealer standing on soft 17 (standard deviation 1.1462). It is a property of how the
 * game pays rather than of the count, so it is held fixed while the edge moves.
 */
export const MEASURED_VARIANCE = 1.3138;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * The largest amount payable in these chips that does not exceed `amount`.
 *
 * Rounding down matters: rounding up would stake more of the bankroll than the edge supports, and
 * at the bottom of the range it would turn "nothing" into a bet. Reachability is computed rather
 * than assumed, because a greedy pick is not correct for every set of denominations.
 */
export function largestPayableAtMost(amount: number, chips: readonly number[] = CHIPS): number {
  if (!Number.isFinite(amount) || amount <= 0 || chips.length === 0) return 0;
  const step = chips.reduce(gcd);
  const cap = Math.floor(amount / step);
  if (cap <= 0) return 0;
  const reachable = new Uint8Array(cap + 1);
  reachable[0] = 1;
  for (const chip of chips) {
    const units = chip / step;
    for (let i = units; i <= cap; i += 1) if (reachable[i - units]) reachable[i] = 1;
  }
  for (let i = cap; i >= 1; i -= 1) if (reachable[i]) return i * step;
  return 0;
}

/** The chips that make up an amount, largest first. Empty when the amount is not payable. */
export function chipsFor(amount: number, chips: readonly number[] = CHIPS): number[] {
  const out: number[] = [];
  let left = amount;
  for (const chip of [...chips].sort((a, b) => b - a)) {
    while (left >= chip && largestPayableAtMost(left - chip, chips) === left - chip) {
      out.push(chip);
      left -= chip;
    }
  }
  return left === 0 ? out : [];
}

export interface StakeInput {
  bankroll: number;
  /** Player edge per unit staked, as a fraction. Negative means the house has it. */
  edge: number;
  /** Portion of full Kelly to stake. Full Kelly is optimal only if the edge is known exactly. */
  kellyFraction?: number;
  variance?: number;
  chips?: readonly number[];
}

export interface StakeAdvice {
  edge: number;
  variance: number;
  /** Fraction of bankroll full Kelly would stake. Zero when the edge is not positive. */
  fullKelly: number;
  /** Fraction after applying kellyFraction. */
  appliedFraction: number;
  /** What that fraction is worth in money, before rounding to chips. */
  rawStake: number;
  /** The stake actually payable in chips. Zero when the edge is negative or the bankroll too small. */
  stake: number;
  chips: number[];
  minimum: number;
  /** Whether the bankroll can even cover the table minimum. */
  canCoverMinimum: boolean;
  /** What the edge is worth in money on a minimum bet: negative is the expected loss per hand. */
  minimumBetExpectation: number;
  /** What Kelly says. Not a prediction about this hand, which is not knowable. */
  verdict: 'BET' | 'SIT_OUT';
  reason: string;
}

/**
 * What to stake on the shoe as it currently stands.
 *
 * Both answers are always present: the stake Kelly supports, and whether the edge justifies betting
 * at all. When the edge is negative there is no stake that improves on not playing, and the figure
 * reported for a minimum bet is the expected loss rather than a suggestion.
 */
export function adviseStake({
  bankroll, edge, kellyFraction = 0.5, variance = MEASURED_VARIANCE, chips = CHIPS,
}: StakeInput): StakeAdvice {
  const minimum = Math.min(...chips);
  const canCoverMinimum = bankroll >= minimum;
  const minimumBetExpectation = minimum * edge;

  const fullKelly = variance > 0 && edge > 0 ? edge / variance : 0;
  const appliedFraction = fullKelly * Math.max(0, Math.min(1, kellyFraction));
  const rawStake = Math.max(0, bankroll * appliedFraction);
  const payable = largestPayableAtMost(Math.min(rawStake, bankroll), chips);

  if (edge <= 0) {
    return {
      edge, variance, fullKelly, appliedFraction, rawStake, stake: 0, chips: [],
      minimum, canCoverMinimum, minimumBetExpectation,
      verdict: 'SIT_OUT',
      reason: `The shoe is ${(edge * 100).toFixed(3)}% against you. No stake improves on not playing: a minimum bet of ${minimum} loses ${Math.abs(minimumBetExpectation).toFixed(2)} on average.`,
    };
  }
  if (!canCoverMinimum) {
    return {
      edge, variance, fullKelly, appliedFraction, rawStake, stake: 0, chips: [],
      minimum, canCoverMinimum, minimumBetExpectation,
      verdict: 'SIT_OUT',
      reason: `The edge is ${(edge * 100).toFixed(3)}% in your favour, but the bankroll cannot cover the ${minimum} minimum.`,
    };
  }
  if (payable < minimum) {
    return {
      edge, variance, fullKelly, appliedFraction, rawStake, stake: 0, chips: [],
      minimum, canCoverMinimum, minimumBetExpectation,
      verdict: 'SIT_OUT',
      reason: `The edge is ${(edge * 100).toFixed(3)}% in your favour, but at this bankroll Kelly supports only ${rawStake.toFixed(2)} — under the ${minimum} minimum. Betting the minimum here is over-betting the edge.`,
    };
  }
  return {
    edge, variance, fullKelly, appliedFraction, rawStake, stake: payable, chips: chipsFor(payable, chips),
    minimum, canCoverMinimum, minimumBetExpectation,
    verdict: 'BET',
    reason: `The shoe is ${(edge * 100).toFixed(3)}% in your favour. At ${(kellyFraction * 100).toFixed(0)}% Kelly that is ${appliedFraction === 0 ? '0' : (appliedFraction * 100).toFixed(3)}% of the bankroll.`,
  };
}

/**
 * The smallest bankroll at which the table minimum is not already more than the edge supports.
 *
 * This is the honest reading of "how much do I need": below it, every bet available is larger than
 * Kelly would choose, so the stake is set by the table rather than by the arithmetic.
 */
export function bankrollForMinimumBet({
  edge, kellyFraction = 0.5, variance = MEASURED_VARIANCE, minimum = TABLE_MINIMUM,
}: { edge: number; kellyFraction?: number; variance?: number; minimum?: number }): number | null {
  if (!(edge > 0) || variance <= 0 || kellyFraction <= 0) return null;
  return minimum / ((edge / variance) * kellyFraction);
}

/**
 * Chance of losing the whole bankroll before doubling it, for a fixed edge and flat bets.
 *
 * At a negative edge this is 1: ruin is not a risk but an outcome, delayed by the bankroll and no
 * more. Reporting that plainly is the point of having the function at all.
 */
export function riskOfRuin({
  bankroll, stake, edge, variance = MEASURED_VARIANCE,
}: { bankroll: number; stake: number; edge: number; variance?: number }): number {
  if (stake <= 0 || bankroll <= 0) return 0;
  if (edge <= 0) return 1;
  const units = bankroll / stake;
  return Math.exp((-2 * edge * units) / variance);
}

export type Settlement = 'win' | 'lose' | 'push';

/**
 * What a hand returns in money.
 *
 * A push returns the stake and nothing more. A win on a natural pays the table rate on the
 * original stake, and a natural is two cards so it can never also have been doubled. Any other win
 * pays what was at risk, which is twice the stake if the hand was doubled; a loss costs the same.
 */
export function settleMoney({
  stake, result, doubled = false, natural = false, blackjackPays = 1.5,
}: { stake: number; result: Settlement; doubled?: boolean; natural?: boolean; blackjackPays?: number }): number {
  if (stake <= 0 || result === 'push') return 0;
  if (result === 'win') return natural ? stake * blackjackPays : stake * (doubled ? 2 : 1);
  return -stake * (doubled ? 2 : 1);
}
