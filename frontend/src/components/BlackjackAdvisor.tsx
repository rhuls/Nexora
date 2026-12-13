import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError, api,
  type BlackjackAction, type BlackjackDecision, type BlackjackRules,
  type RecordedDecision, type StakeAdvice, type StandOutcomes,
} from '../services/api';
import { ErrorBox } from './ui';
import { StakePanel } from './StakePanel';

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
const card = (rank: number): string => RANKS[rank] ?? '?';
const cardList = (cards: readonly number[]): string => cards.map(card).join(' ');
const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;
const signed = (v: number, d = 4): string => (v >= 0 ? '+' : '') + v.toFixed(d);
const money = (v: number): string => `R${Math.round(Math.abs(v)).toLocaleString()}`;
const WAGER_BUTTONS = [20, 100, 500, 2000, 10000];

/** Display only; every figure the advice rests on is solved on the server. */
function handTotal(cards: readonly number[]): { total: number; soft: boolean } {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c === 0) { aces += 1; total += 11; } else total += Math.min(c + 1, 10);
  }
  while (total > 21 && aces > 0) { total -= 10; aces -= 1; }
  return { total, soft: aces > 0 };
}

/** The dealer has no choices: they draw to 17, and on soft 17 do whatever the table says. */
function dealerIsFinished(cards: readonly number[], hitSoft17: boolean): boolean {
  if (cards.length < 2) return false;
  const { total, soft } = handTotal(cards);
  if (total > 21) return true;
  if (total > 17) return true;
  if (total === 17) return !(soft && hitSoft17);
  return false;
}

export type Reported = 'win' | 'lose' | 'push';

export interface PlayedHand {
  id: number;
  playerCards: number[];
  dealerUpcard: number;
  playerFinal: number[];
  /** Both final hands when the pair was split, so the session record keeps what one column cannot. */
  splitHands?: number[][];
  dealerFinal: number[];
  reported: Reported;
  computed: Reported | null;
  wager: number;
  moneyNet: number;
  decisions: RecordedDecision[];
  openingForecast: StandOutcomes | null;
  recorded: 'yes' | 'unauthorised' | 'failed' | 'not-sent';
}

const ACTION_LABEL: Record<BlackjackAction, string> = {
  Hit: 'Hit', Stand: 'Stand', Double: 'Double', Split: 'Split', Surrender: 'Surrender',
};

const supply = (decks: number, rank: number): number => decks * (rank === 9 ? 16 : 4);

function RankPicker({ label, onPick, remaining }: { label: string; onPick: (rank: number) => void; remaining: number[] }) {
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">{label}</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {RANKS.map((r, i) => (
          <button
            key={r}
            type="button"
            disabled={remaining[i] <= 0}
            onClick={() => onPick(i)}
            aria-label={`${r === 'A' ? 'ace' : r}, ${remaining[i]} left in the shoe`}
            title={`${remaining[i]} left in the shoe`}
            className="rounded-md border border-slate-700 px-3 py-1.5 font-mono text-sm text-slate-200 hover:border-emerald-500 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-30"
          >
            {r}<span className="ml-1 text-[9px] text-slate-500">{remaining[i]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Chips({ cards, onRemove }: { cards: number[]; onRemove?: (index: number) => void }) {
  if (cards.length === 0) return <span className="text-xs text-slate-600">none yet</span>;
  return (
    <span className="flex flex-wrap gap-1.5">
      {cards.map((c, i) => (
        <button
          key={i}
          type="button"
          onClick={() => onRemove?.(i)}
          disabled={!onRemove}
          title={onRemove ? 'Remove this card' : undefined}
          className="inline-flex h-11 w-8 items-center justify-center rounded-md border-2 border-slate-300 bg-gradient-to-br from-white to-slate-200 font-mono text-base font-bold text-slate-900 enabled:hover:border-rose-400"
        >
          {card(c)}
        </button>
      ))}
    </span>
  );
}

export function BlackjackAdvisor({
  rules, onHandRecorded, bankroll, onBankrollChange, kellyFraction, onKellyFractionChange,
}: {
  rules: BlackjackRules;
  onHandRecorded: (hand: PlayedHand) => void;
  bankroll: number;
  onBankrollChange: (v: number) => void;
  kellyFraction: number;
  onKellyFractionChange: (v: number) => void;
}) {
  const [seen, setSeen] = useState<number[]>([]);
  /** Your hands: one, until you split a pair, and then two. */
  const [hands, setHands] = useState<number[][]>([[]]);
  /** Which of your hands the next card joins. */
  const [active, setActive] = useState(0);
  /** The pair as it was dealt. A split hand no longer carries it, and the record needs it. */
  const [openingPair, setOpeningPair] = useState<number[] | null>(null);
  /** The dealer's hand, upcard first. */
  const [dealer, setDealer] = useState<number[]>([]);
  const [wager, setWager] = useState(0);
  const [wagerTouched, setWagerTouched] = useState(false);
  /** Where the next tapped card goes once both opening hands are in. */
  const [target, setTarget] = useState<'me' | 'dealer' | 'table'>('me');
  /** Results you declared rather than worked out from the cards, one per hand. */
  const [manualOutcomes, setManualOutcomes] = useState<(Reported | null)[]>([null]);
  const [trail, setTrail] = useState<RecordedDecision[]>([]);
  const [analysis, setAnalysis] = useState<(BlackjackDecision & { standOutcomes: StandOutcomes }) | null>(null);
  const [advice, setAdvice] = useState<StakeAdvice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [handId, setHandId] = useState(1);
  /** The bankroll change already applied for this hand, so changing the wager can correct it. */
  const [applied, setApplied] = useState<number | null>(null);
  const [lastChange, setLastChange] = useState<number | null>(null);
  const recordedFor = useRef<number | null>(null);
  /** What was written to the server for this hand, so an undo never writes a second row for it. */
  const sentFor = useRef<{ id: number; status: PlayedHand['recorded'] } | null>(null);

  const isSplit = hands.length > 1;
  const totals = hands.map(handTotal);
  const busts = hands.map((h, i) => h.length >= 2 && totals[i].total > 21);
  const theirs = handTotal(dealer);
  const dealerDone = dealerIsFinished(dealer, rules.hitSoft17);
  const allDealt = hands.every((h) => h.length >= 2);
  const allBust = busts.every(Boolean);
  const openingIn = allDealt && dealer.length >= 1;
  // The cards settle a hand when it has gone bust or the dealer can draw no more. Saying how it went
  // settles it too, so you need not enter the dealer's draws when you already know the result. After
  // a split each hand settles on its own: one can win while the other loses.
  const autoSettled = openingIn && (allBust || (dealer.length >= 2 && dealerDone));

  const computedOutcomes: (Reported | null)[] = hands.map((_, i) => {
    if (!autoSettled) return null;
    if (busts[i]) return 'lose';
    if (theirs.total > 21 || totals[i].total > theirs.total) return 'win';
    if (totals[i].total < theirs.total) return 'lose';
    return 'push';
  });

  // What you said wins, because you were at the table and the app was not.
  const outcomes: (Reported | null)[] = hands.map((_, i) => manualOutcomes[i] ?? computedOutcomes[i] ?? null);
  const settled = hands.length > 0 && outcomes.every((o) => o !== null);

  const remaining = useMemo(() => {
    const used = [...seen, ...hands.flat(), ...dealer];
    return RANKS.map((_, rank) => Math.max(0, supply(rules.decks, rank) - used.filter((c) => c === rank).length));
  }, [seen, hands, dealer, rules.decks]);

  /**
   * What one hand is worth. A natural pays the table rate; twenty-one on two cards after a split is
   * an ordinary twenty-one and pays even money, which is the rule at every table that deals one.
   */
  const handNet = (i: number): number => {
    const o = outcomes[i];
    if (o === null || o === 'push') return 0;
    if (o === 'lose') return -wager;
    const natural = !isSplit && hands[i].length === 2 && totals[i].total === 21;
    return natural ? wager * rules.blackjackPays : wager;
  };
  const moneyNet = hands.reduce((sum, _, i) => sum + handNet(i), 0);
  /** A split puts the wager on each hand, so twice as much is at risk. */
  const atRisk = wager * hands.length;

  const activeHand = hands[active] ?? [];
  const canAdvise = activeHand.length >= 2 && dealer.length >= 1 && !settled;
  const refresh = useCallback(async () => {
    if (!canAdvise) { setAnalysis(null); return; }
    try {
      setAnalysis(await api.blackjackEvaluate({ hand: activeHand, upcard: dealer[0], seen, rules, afterSplit: isSplit }));
      setError(null);
    } catch (e) {
      setAnalysis(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [canAdvise, activeHand, dealer, seen, rules, isSplit]);

  useEffect(() => { void refresh(); }, [refresh]);

  // What the app puts on by itself. Kelly's answer to a shoe that is against you is to stake
  // nothing, which is true but unplayable: you cannot be dealt a hand without a bet on it. So the
  // sized bet is used when the edge supports one, and the table minimum otherwise — the smallest
  // bet that keeps you at the table. Either way it is capped at what the bankroll can pay in chips.
  const autoWager = useMemo(() => {
    if (!advice) return 0;
    const affordable = Math.floor(bankroll / advice.minimum) * advice.minimum;
    const sized = advice.stake > 0 ? advice.stake : advice.minimum;
    return Math.max(0, Math.min(sized, affordable));
  }, [advice, bankroll]);

  // The bet goes on before the cards and is frozen the moment one is dealt, exactly as at a table.
  // Freezing matters for more than realism: the sized bet is a fraction of the bankroll, so without
  // it settling a hand would move the bankroll, resize the wager, and settle the same hand again at
  // the new figure. It re-arms when the table is cleared, and the auto button hands control back.
  const handStarted = hands.some((h) => h.length > 0) || dealer.length > 0;
  useEffect(() => {
    if (wagerTouched || handStarted) return;
    setWager(autoWager);
  }, [autoWager, wagerTouched, handStarted]);

  // Settling moves the money. Changing the wager afterwards corrects what was applied rather than
  // adding to it, so a hand can be fixed up without the bankroll drifting.
  useEffect(() => {
    if (!settled) return;
    if (applied === moneyNet) return;
    onBankrollChange(Math.max(0, bankroll - (applied ?? 0) + moneyNet));
    setApplied(moneyNet);
    setLastChange(moneyNet);
  }, [settled, moneyNet, applied, bankroll, onBankrollChange]);

  useEffect(() => {
    if (settled || applied === null) return;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    onBankrollChange(Math.max(0, bankroll - applied));
    setApplied(null);
    setLastChange(null);
  }, [settled, applied, bankroll, onBankrollChange]);

  const remember = (chosen: BlackjackAction): void => {
    if (!analysis) return;
    setTrail((t) => [...t, {
      cards: [...hands[active]],
      total: totals[active].total,
      soft: totals[active].soft,
      available: analysis.actions.map((a) => a.action),
      actionEvs: analysis.actions.map((a) => ({ action: a.action, ev: a.ev })),
      recommended: analysis.best.action,
      chosen,
      standOutcomes: analysis.standOutcomes,
      unseenCards: analysis.unseenCards,
    }]);
  };

  const addCard = (rank: number): void => {
    if (target === 'table') { setSeen((sn) => [...sn, rank]); return; }
    if (!isSplit && hands[0].length < 2) { setHands([[...hands[0], rank]]); return; }
    if (dealer.length === 0) { setDealer([rank]); return; }
    if (target === 'dealer') { setDealer((d) => [...d, rank]); return; }
    // A split hand needs a second card before anything it takes counts as a hit.
    if (hands[active].length >= 2) remember('Hit');
    setHands((hs) => hs.map((h, i) => (i === active ? [...h, rank] : h)));
  };

  /** A pair can be split while it is still the pair you were dealt. */
  const canSplit = !isSplit && hands[0].length === 2 && hands[0][0] === hands[0][1] && !settled;
  const doSplit = (): void => {
    remember('Split');
    setOpeningPair([hands[0][0], hands[0][1]]);
    setHands([[hands[0][0]], [hands[0][1]]]);
    setManualOutcomes([null, null]);
    setActive(0);
    setTarget('me');
  };

  const undoTableCard = (): void => setSeen((sn) => sn.slice(0, -1));

  const declare = (i: number, result: Reported): void =>
    setManualOutcomes((m) => m.map((v, j) => (j === i ? result : v)));

  const nextHand = (): void => {
    setSeen((s) => [...s, ...hands.flat(), ...dealer]);
    setHands([[]]);
    setManualOutcomes([null]);
    setActive(0);
    setOpeningPair(null);
    setDealer([]);
    setTrail([]);
    setAnalysis(null);
    setTarget((t) => (t === 'table' ? 'table' : 'me'));
    setWagerTouched(false);
    setApplied(null);
    setHandId((n) => n + 1);
    recordedFor.current = null;
    sentFor.current = null;
    setError(null);
  };

  // Undoing a declared result reopens the hand. The session entry is rewritten when it settles
  // again, so the record shows how the hand actually ended rather than what was first called.
  const declared = manualOutcomes.some((o) => o !== null);
  const undoDeclared = (): void => {
    setManualOutcomes(hands.map(() => null));
    recordedFor.current = null;
  };

  // A settled hand is recorded once, with the advice that preceded it. A split is still one dealt
  // hand against one dealer, so it is one observation: the pair as it was dealt, flagged as split,
  // with the cards drawn counted explicitly because the final hands no longer continue the opening.
  useEffect(() => {
    if (!settled || recordedFor.current === handId) return;
    recordedFor.current = handId;
    const opening = openingPair ?? hands[0].slice(0, 2);
    const drawn = hands.reduce((n, h) => n + h.length, 0) - 2;
    // One figure for the session: a split can win one hand and lose the other, and the money is
    // what it came to. Without a split the two readings agree.
    const verdict = (net: number): Reported => (net > 0 ? 'win' : net < 0 ? 'lose' : 'push');
    const reported: Reported = isSplit ? verdict(moneyNet) : outcomes[0]!;
    const computedAll = computedOutcomes.every((o) => o !== null)
      ? (isSplit ? verdict(computedOutcomes.reduce((n, _, i) => n + (computedOutcomes[i] === 'win' ? wager : computedOutcomes[i] === 'lose' ? -wager : 0), 0)) : computedOutcomes[0]!)
      : null;
    void (async () => {
      let recorded: PlayedHand['recorded'] = 'not-sent';
      if (sentFor.current?.id === handId) {
        // Already written. The observation stores the cards, which an undo does not change.
        recorded = sentFor.current.status;
      } else if (dealer.length >= 2 && !allBust) {
        try {
          await api.recordObservation({
            rules,
            seen,
            playerCards: opening,
            dealerUpcard: dealer[0],
            dealerFinalCards: dealer,
            playerFinalCards: hands[0],
            stake: 1,
            surrendered: false,
            split: isSplit,
            cardsDrawn: drawn,
            decisions: trail,
          });
          recorded = 'yes';
        } catch (e) {
          recorded = e instanceof ApiError && e.status === 401 ? 'unauthorised' : 'failed';
        }
        sentFor.current = { id: handId, status: recorded };
      }
      onHandRecorded({
        id: handId,
        playerCards: opening,
        dealerUpcard: dealer[0],
        playerFinal: [...hands[0]],
        splitHands: isSplit ? hands.map((h) => [...h]) : undefined,
        dealerFinal: [...dealer],
        reported,
        computed: computedAll,
        wager: atRisk,
        moneyNet,
        decisions: trail,
        openingForecast: trail[0]?.standOutcomes ?? null,
        recorded,
      });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, handId, moneyNet]);

  const prompt = target === 'table' ? `Cards the rest of the table got — ${seen.length} logged this shoe`
    : !isSplit && hands[0].length === 0 ? '1. Your first card'
    : !isSplit && hands[0].length === 1 ? '2. Your second card'
      : dealer.length === 0 ? '3. What the dealer is showing'
        : target === 'dealer' ? 'Tap each card the dealer takes'
          : isSplit && activeHand.length < 2 ? `Second card for hand ${active + 1}`
            : isSplit ? `Tap each card hand ${active + 1} takes` : 'Tap each card you take';

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[1.25fr_1fr]">
      <div className="space-y-4">
        <StakePanel
          rules={rules}
          seen={seen}
          bankroll={bankroll}
          onBankrollChange={onBankrollChange}
          kellyFraction={kellyFraction}
          onKellyFractionChange={onKellyFractionChange}
          onAdvice={setAdvice}
          lastChange={lastChange}
        />

        <section className="rounded-xl border border-emerald-900/50 bg-[radial-gradient(ellipse_at_top,_rgba(5,150,105,0.14),_transparent_60%)] bg-slate-900/70 p-4" aria-label="Enter the hand">
          <div className="space-y-3">
            {/* The wager, before the cards. */}
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/50 px-3 py-2">
              <span className="text-[11px] font-mono uppercase tracking-widest text-slate-500">Wager R</span>
              <input
                type="number"
                min={0}
                step={20}
                value={wager}
                onChange={(e) => { setWagerTouched(true); setWager(Math.max(0, Number(e.target.value))); }}
                className="w-24 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-lg text-slate-100"
                aria-label="Wager on this hand"
              />
              {WAGER_BUTTONS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={chip > bankroll}
                  onClick={() => { setWagerTouched(true); setWager(chip); }}
                  className={`rounded-md border px-2 py-0.5 font-mono text-xs disabled:cursor-not-allowed disabled:opacity-30 ${
                    wager === chip ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300' : 'border-slate-700 text-slate-300 hover:border-emerald-500 hover:text-emerald-300'
                  }`}
                >
                  {chip.toLocaleString()}
                </button>
              ))}
              {wagerTouched && (
                <button
                  type="button"
                  onClick={() => setWagerTouched(false)}
                  title="Go back to the bet the count supports"
                  className="rounded-md border border-sky-700 px-2 py-0.5 font-mono text-xs text-sky-300 hover:border-sky-400"
                >
                  auto
                </button>
              )}
              <span className="ml-auto text-[11px] text-slate-600">
                {settled
                  ? 'change it and the bankroll corrects itself'
                  : !advice
                    ? ''
                    : advice.stake > 0
                      ? `auto: ${money(advice.stake)}, what the count supports`
                      : autoWager > 0
                        ? 'auto: table minimum — the count supports nothing more'
                        : 'bankroll cannot cover the minimum'}
              </span>
            </div>

            <div className={`grid gap-3 ${isSplit ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
              {hands.map((h, i) => (
                <div
                  key={i}
                  className={isSplit ? `rounded-md border px-2 py-1.5 ${active === i && target === 'me' ? 'border-emerald-700 bg-emerald-500/5' : 'border-slate-800'}` : undefined}
                >
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">
                    {isSplit ? `Hand ${i + 1}` : 'Your hand'}
                    {h.length > 0 && (
                      <span className="ml-1 font-mono text-sm text-slate-200">
                        {totals[i].total}{totals[i].soft ? ' soft' : ''}{busts[i] ? ' bust' : ''}
                      </span>
                    )}
                    {outcomes[i] !== null && (
                      <span className={`ml-2 font-mono text-[11px] ${outcomes[i] === 'win' ? 'text-emerald-300' : outcomes[i] === 'lose' ? 'text-rose-300' : 'text-slate-400'}`}>
                        {outcomes[i] === 'win' ? 'won' : outcomes[i] === 'lose' ? 'lost' : 'push'}
                      </span>
                    )}
                  </p>
                  <div className="mt-1.5">
                    <Chips cards={h} onRemove={(j) => setHands((hs) => hs.map((x, k) => (k === i ? x.filter((_, m) => m !== j) : x)))} />
                  </div>
                  {isSplit && !settled && h.length >= 2 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {([['win', 'won'], ['lose', 'lost'], ['push', 'push']] as const).map(([r, label]) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => declare(i, r)}
                          className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                            r === 'win' ? 'border-emerald-800 text-emerald-300 hover:bg-emerald-500/15'
                              : r === 'lose' ? 'border-rose-800 text-rose-300 hover:bg-rose-500/15'
                                : 'border-slate-700 text-slate-300 hover:bg-slate-700/40'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">
                  Dealer {dealer.length > 0 && <span className="ml-1 font-mono text-sm text-slate-200">{theirs.total}{theirs.total > 21 ? ' bust' : dealer.length === 1 ? ' showing' : ''}</span>}
                </p>
                <div className="mt-1.5"><Chips cards={dealer} onRemove={(i) => setDealer((d) => d.filter((_, j) => j !== i))} /></div>
              </div>
            </div>

            {error && <ErrorBox message={error} />}

            {!settled ? (
              <div className="rounded-lg border border-slate-700 bg-slate-950/50 p-3">
                {analysis && (
                  <div data-testid="verdict" className="mb-3 flex flex-wrap items-baseline gap-x-3 rounded-md bg-emerald-500/10 px-3 py-2">
                    <span className="text-[10px] uppercase tracking-widest text-emerald-300/70">Play</span>
                    <span className="font-mono text-2xl font-black text-emerald-300">{ACTION_LABEL[analysis.best.action].toUpperCase()}</span>
                    <span className="text-[11px] text-emerald-200/70">
                      {isSplit ? `hand ${active + 1}: ` : 'on '}{analysis.total}{analysis.soft ? ' soft' : ''} against {card(dealer[0])}
                    </span>
                    <span className="ml-auto font-mono text-[11px] text-emerald-200/70">
                      win {pct(analysis.standOutcomes.win)} if you stand
                    </span>
                  </div>
                )}
                <div className={`mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md border px-2 py-1.5 ${target === 'table' ? 'border-sky-800 bg-sky-500/10' : 'border-slate-800 bg-slate-900/60'}`}>
                  <span className="text-[11px] font-mono uppercase tracking-widest text-slate-500">Card to</span>
                  {/* Everyone else's cards. Always reachable: they come out before you are dealt,
                      while you play, and after you are done, and all of them move the count. */}
                  <button
                    type="button"
                    onClick={() => setTarget((t) => (t === 'table' ? 'me' : 'table'))}
                    className={`rounded-md px-3 py-1 text-xs font-semibold ${target === 'table' ? 'bg-sky-400 text-slate-950' : 'border border-sky-800 text-sky-300 hover:border-sky-500'}`}
                  >
                    Table
                  </button>
                  {target === 'table' && (
                    <>
                      <span className="text-[11px] text-sky-200/80">tap every card you see anyone else get</span>
                      {seen.length > 0 && (
                        <button type="button" onClick={undoTableCard} className="text-[11px] text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline">
                          undo last
                        </button>
                      )}
                    </>
                  )}
                  {(hands[0].length >= 2 || isSplit) && (
                    <>
                    {dealer.length >= 1 && (
                      <>
                        <span className="mx-1 text-slate-700" aria-hidden="true">|</span>
                        {hands.map((_, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => { setTarget('me'); setActive(i); }}
                            className={`rounded-md px-3 py-1 text-xs font-semibold ${target === 'me' && active === i ? 'bg-emerald-500 text-slate-950' : 'border border-slate-700 text-slate-300 hover:border-slate-500'}`}
                          >
                            {isSplit ? `Hand ${i + 1}` : 'Me'}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setTarget('dealer')}
                          className={`rounded-md px-3 py-1 text-xs font-semibold ${target === 'dealer' ? 'bg-emerald-500 text-slate-950' : 'border border-slate-700 text-slate-300 hover:border-slate-500'}`}
                        >
                          Dealer
                        </button>
                      </>
                    )}
                    {canSplit && (
                      <>
                        <span className="mx-1 text-slate-700" aria-hidden="true">|</span>
                        <button
                          type="button"
                          onClick={doSplit}
                          className="rounded-md border border-sky-600 bg-sky-500/10 px-3 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/20"
                        >
                          Split this pair
                        </button>
                      </>
                    )}
                    {!isSplit && (
                      <>
                        <span className="mx-1 text-slate-700" aria-hidden="true">|</span>
                        <span className="text-[11px] font-mono uppercase tracking-widest text-slate-500">Result</span>
                        {([['win', 'I won'], ['lose', 'I lost'], ['push', 'Push']] as const).map(([r, label]) => (
                          <button
                            key={r}
                            type="button"
                            onClick={() => declare(0, r)}
                            className={`rounded-md border px-3 py-1 text-xs font-semibold ${
                              r === 'win' ? 'border-emerald-700 text-emerald-300 hover:bg-emerald-500/15'
                                : r === 'lose' ? 'border-rose-700 text-rose-300 hover:bg-rose-500/15'
                                  : 'border-slate-600 text-slate-300 hover:bg-slate-700/40'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </>
                    )}
                    {isSplit && <span className="text-[11px] text-slate-600">each hand has its own result beside its cards</span>}
                    </>
                  )}
                </div>
                <RankPicker label={prompt} onPick={addCard} remaining={remaining} />
              </div>
            ) : (
              <Settled
                hands={hands}
                outcomes={outcomes as Reported[]}
                declared={declared}
                dealer={dealer}
                wager={wager}
                atRisk={atRisk}
                moneyNet={moneyNet}
                bankroll={bankroll}
                onNext={nextHand}
                onUndo={declared ? undoDeclared : undefined}
              />
            )}

            <div className="flex items-center justify-between border-t border-slate-800 pt-3 text-[11px] text-slate-500">
              <span>Hand #{handId} · {seen.length} cards gone from the shoe</span>
              {seen.length > 0 && <button type="button" onClick={() => setSeen([])} className="hover:text-sky-300">new shoe</button>}
            </div>
          </div>
        </section>
      </div>

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4" aria-label="Advice" aria-live="polite">
        <h3 className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">The numbers behind it</h3>
        {settled ? (
          <p className="mt-3 text-sm text-slate-500">Hand complete. Start the next one and the advice comes back.</p>
        ) : !openingIn ? (
          <p className="mt-3 text-sm text-slate-500">
            Put your wager on, then your two cards and what the dealer is showing. The play appears beside the cards;
            the working is here.
          </p>
        ) : !analysis ? (
          <p className="mt-3 text-sm text-slate-500">Solving…</p>
        ) : (
          <div className="mt-3 space-y-4">
            <div className="grid grid-cols-3 gap-2 text-center">
              {([['Win', analysis.standOutcomes.win, 'text-emerald-300'], ['Push', analysis.standOutcomes.push, 'text-slate-300'], ['Lose', analysis.standOutcomes.lose, 'text-rose-300']] as const).map(([label, value, tone]) => (
                <div key={label} className="rounded-lg bg-slate-950/60 p-2">
                  <p className="text-[10px] uppercase tracking-widest text-slate-500">{label}</p>
                  <p className={`font-mono text-lg ${tone}`}>{pct(value)}</p>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">If you stand here.</p>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">Expected value per action</p>
              <ul className="mt-1.5 space-y-1">
                {analysis.actions.map((a) => (
                  <li key={a.action} className={`flex items-center justify-between rounded-md px-2 py-1 text-sm ${a.action === analysis.best.action ? 'bg-emerald-500/10 text-emerald-200' : 'text-slate-300'}`}>
                    <span>{ACTION_LABEL[a.action]}</span>
                    <span className="font-mono">{signed(a.ev)}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-1 text-[11px] text-slate-400">
              <p className="font-semibold uppercase tracking-widest text-slate-400">Why</p>
              <p>
                The dealer busts {pct(analysis.dealerDistribution[5])} of the time from {card(dealer[0])}, and reaches
                17–21 otherwise. Enumerated over the {analysis.unseenCards} cards you have not accounted for.
              </p>
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">Dealer final total</p>
              <div className="mt-1 space-y-1">
                {['17', '18', '19', '20', '21', 'bust'].map((label, i) => (
                  <div key={label} className="flex items-center gap-2">
                    <span className="w-8 font-mono text-[11px] text-slate-500">{label}</span>
                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-800">
                      <span className="block h-full rounded-full bg-emerald-600" style={{ width: `${Math.min(100, analysis.dealerDistribution[i] * 240)}%` }} />
                    </span>
                    <span className="w-12 text-right font-mono text-[11px] text-slate-400">{pct(analysis.dealerDistribution[i])}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function Settled({
  hands, outcomes, declared, dealer, wager, atRisk, moneyNet, bankroll, onNext, onUndo,
}: {
  hands: number[][]; outcomes: Reported[]; declared: boolean; dealer: number[];
  wager: number; atRisk: number; moneyNet: number; bankroll: number; onNext: () => void; onUndo?: () => void;
}) {
  const split = hands.length > 1;
  const tone = moneyNet > 0 ? 'border-emerald-500/50 bg-emerald-500/10' : moneyNet < 0 ? 'border-rose-500/50 bg-rose-500/10' : 'border-slate-700 bg-slate-900/60';
  const text = moneyNet > 0 ? 'text-emerald-200' : moneyNet < 0 ? 'text-rose-200' : 'text-slate-200';
  const theirs = handTotal(dealer).total;
  const say = (o: Reported): string => (o === 'win' ? 'won' : o === 'lose' ? 'lost' : 'pushed');
  return (
    <div className={`rounded-lg border p-3 ${tone}`} aria-live="polite">
      <p className={`font-mono text-2xl font-black ${text}`}>
        {moneyNet > 0 ? `YOU WON ${money(moneyNet)}` : moneyNet < 0 ? `YOU LOST ${money(-moneyNet)}` : 'PUSH'}
      </p>
      <p className="mt-1 text-xs text-slate-300">
        {split
          ? <>Hand 1 {say(outcomes[0])} on {handTotal(hands[0]).total > 21 ? 'a bust' : handTotal(hands[0]).total}, hand 2 {say(outcomes[1])} on {handTotal(hands[1]).total > 21 ? 'a bust' : handTotal(hands[1]).total} &mdash; {money(wager)} on each, {money(atRisk)} at risk. </>
          : <>Your {handTotal(hands[0]).total > 21 ? `${handTotal(hands[0]).total} — bust` : handTotal(hands[0]).total}. </>}
        {dealer.length >= 2
          ? <>Against the dealer&apos;s {theirs > 21 ? `${theirs} — bust` : theirs} ({cardList(dealer)}). </>
          : <>You said how it went. </>}
        Bankroll is now {money(bankroll)}.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onNext}
          className="rounded-md bg-emerald-500 px-5 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
        >
          Next hand →
        </button>
        {onUndo && (
          <button type="button" onClick={onUndo} className="text-[11px] text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline">
            undo — put the money back
          </button>
        )}
      </div>
    </div>
  );
}
