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
  const [player, setPlayer] = useState<number[]>([]);
  /** The dealer's hand, upcard first. */
  const [dealer, setDealer] = useState<number[]>([]);
  const [wager, setWager] = useState(0);
  const [wagerTouched, setWagerTouched] = useState(false);
  /** Where the next tapped card goes once both opening hands are in. */
  const [target, setTarget] = useState<'me' | 'dealer'>('me');
  /** A result you declared rather than one worked out from the cards. */
  const [manualOutcome, setManualOutcome] = useState<Reported | null>(null);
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

  const mine = handTotal(player);
  const theirs = handTotal(dealer);
  const playerBust = player.length >= 2 && mine.total > 21;
  const dealerDone = dealerIsFinished(dealer, rules.hitSoft17);
  const openingIn = player.length >= 2 && dealer.length >= 1;
  // The cards settle the hand when you have gone bust or the dealer can draw no more. Saying how it
  // went settles it too, so you need not enter the dealer's draws when you already know the result.
  const autoSettled = openingIn && (playerBust || (dealer.length >= 2 && dealerDone));
  const settled = manualOutcome !== null || autoSettled;

  const remaining = useMemo(() => {
    const used = [...seen, ...player, ...dealer];
    return RANKS.map((_, rank) => Math.max(0, supply(rules.decks, rank) - used.filter((c) => c === rank).length));
  }, [seen, player, dealer, rules.decks]);

  const computedOutcome: Reported | null = useMemo(() => {
    if (!autoSettled) return null;
    if (playerBust) return 'lose';
    if (theirs.total > 21 || mine.total > theirs.total) return 'win';
    if (mine.total < theirs.total) return 'lose';
    return 'push';
  }, [autoSettled, playerBust, mine.total, theirs.total]);

  // What you said wins, because you were at the table and the app was not.
  const outcome: Reported | null = manualOutcome ?? computedOutcome;

  /** A natural pays the table rate; anything else pays the wager. */
  const payout = useMemo(() => {
    if (outcome !== 'win') return 0;
    const natural = player.length === 2 && mine.total === 21;
    return natural ? wager * rules.blackjackPays : wager;
  }, [outcome, player.length, mine.total, wager, rules.blackjackPays]);

  const moneyNet = outcome === null ? 0 : outcome === 'push' ? 0 : outcome === 'win' ? payout : -wager;

  const refresh = useCallback(async () => {
    if (!openingIn || settled) { setAnalysis(null); return; }
    try {
      setAnalysis(await api.blackjackEvaluate({ hand: player, upcard: dealer[0], seen, rules }));
      setError(null);
    } catch (e) {
      setAnalysis(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [openingIn, settled, player, dealer, seen, rules]);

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
  const handStarted = player.length > 0 || dealer.length > 0;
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
    onBankrollChange(Math.max(0, bankroll - applied));
    setApplied(null);
    setLastChange(null);
  }, [settled, applied, bankroll, onBankrollChange]);

  const remember = (chosen: BlackjackAction): void => {
    if (!analysis) return;
    setTrail((t) => [...t, {
      cards: [...player],
      total: mine.total,
      soft: mine.soft,
      available: analysis.actions.map((a) => a.action),
      actionEvs: analysis.actions.map((a) => ({ action: a.action, ev: a.ev })),
      recommended: analysis.best.action,
      chosen,
      standOutcomes: analysis.standOutcomes,
      unseenCards: analysis.unseenCards,
    }]);
  };

  const addCard = (rank: number): void => {
    if (player.length < 2) { setPlayer((p) => [...p, rank]); return; }
    if (dealer.length === 0) { setDealer([rank]); return; }
    if (target === 'dealer') { setDealer((d) => [...d, rank]); return; }
    remember('Hit');
    setPlayer((p) => [...p, rank]);
  };

  const nextHand = (): void => {
    setSeen((s) => [...s, ...player, ...dealer]);
    setPlayer([]);
    setDealer([]);
    setTrail([]);
    setAnalysis(null);
    setTarget('me');
    setManualOutcome(null);
    setWagerTouched(false);
    setApplied(null);
    setHandId((n) => n + 1);
    recordedFor.current = null;
    sentFor.current = null;
    setError(null);
  };

  // Undoing a declared result reopens the hand. The session entry is rewritten when it settles
  // again, so the record shows how the hand actually ended rather than what was first called.
  const undoDeclared = (): void => {
    setManualOutcome(null);
    recordedFor.current = null;
  };

  // A settled hand is recorded once, with the advice that preceded it.
  useEffect(() => {
    if (!settled || outcome === null || recordedFor.current === handId) return;
    recordedFor.current = handId;
    const opening = player.slice(0, 2);
    void (async () => {
      let recorded: PlayedHand['recorded'] = 'not-sent';
      if (sentFor.current?.id === handId) {
        // Already written. The observation stores the cards, which an undo does not change.
        recorded = sentFor.current.status;
      } else if (dealer.length >= 2 && !playerBust) {
        try {
          await api.recordObservation({
            rules,
            seen,
            playerCards: opening,
            dealerUpcard: dealer[0],
            dealerFinalCards: dealer,
            playerFinalCards: player,
            stake: 1,
            surrendered: false,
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
        playerFinal: [...player],
        dealerFinal: [...dealer],
        reported: outcome,
        computed: computedOutcome,
        wager,
        moneyNet,
        decisions: trail,
        openingForecast: trail[0]?.standOutcomes ?? null,
        recorded,
      });
    })();
  }, [settled, outcome, computedOutcome, handId, player, dealer, seen, trail, rules, wager, moneyNet, playerBust, onHandRecorded]);

  const prompt = player.length === 0 ? '1. Your first card'
    : player.length === 1 ? '2. Your second card'
      : dealer.length === 0 ? '3. What the dealer is showing'
        : target === 'dealer' ? 'Tap each card the dealer takes' : 'Tap each card you take';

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

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">
                  Your hand {player.length > 0 && <span className="ml-1 font-mono text-sm text-slate-200">{mine.total}{mine.soft ? ' soft' : ''}{playerBust ? ' bust' : ''}</span>}
                </p>
                <div className="mt-1.5"><Chips cards={player} onRemove={(i) => setPlayer((p) => p.filter((_, j) => j !== i))} /></div>
              </div>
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
                      on {analysis.total}{analysis.soft ? ' soft' : ''} against {card(dealer[0])}
                    </span>
                    <span className="ml-auto font-mono text-[11px] text-emerald-200/70">
                      win {pct(analysis.standOutcomes.win)} if you stand
                    </span>
                  </div>
                )}
                {player.length >= 2 && (
                  <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md border border-slate-800 bg-slate-900/60 px-2 py-1.5">
                    {openingIn && (
                      <>
                        <span className="text-[11px] font-mono uppercase tracking-widest text-slate-500">Card to</span>
                        {(['me', 'dealer'] as const).map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setTarget(t)}
                            className={`rounded-md px-3 py-1 text-xs font-semibold ${target === t ? 'bg-emerald-500 text-slate-950' : 'border border-slate-700 text-slate-300 hover:border-slate-500'}`}
                          >
                            {t === 'me' ? 'Me' : 'Dealer'}
                          </button>
                        ))}
                        <span className="mx-1 text-slate-700" aria-hidden="true">|</span>
                      </>
                    )}
                    <span className="text-[11px] font-mono uppercase tracking-widest text-slate-500">Result</span>
                    {([['win', 'I won'], ['lose', 'I lost'], ['push', 'Push']] as const).map(([r, label]) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setManualOutcome(r)}
                        className={`rounded-md border px-3 py-1 text-xs font-semibold ${
                          r === 'win' ? 'border-emerald-700 text-emerald-300 hover:bg-emerald-500/15'
                            : r === 'lose' ? 'border-rose-700 text-rose-300 hover:bg-rose-500/15'
                              : 'border-slate-600 text-slate-300 hover:bg-slate-700/40'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                <RankPicker label={prompt} onPick={addCard} remaining={remaining} />
              </div>
            ) : (
              <Settled
                outcome={outcome!}
                declared={manualOutcome !== null}
                computed={computedOutcome}
                player={player}
                dealer={dealer}
                wager={wager}
                moneyNet={moneyNet}
                bankroll={bankroll}
                onNext={nextHand}
                onUndo={manualOutcome !== null ? undoDeclared : undefined}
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
  outcome, declared, computed, player, dealer, wager, moneyNet, bankroll, onNext, onUndo,
}: {
  outcome: Reported; declared: boolean; computed: Reported | null; player: number[]; dealer: number[];
  wager: number; moneyNet: number; bankroll: number; onNext: () => void; onUndo?: () => void;
}) {
  const tone = outcome === 'win' ? 'border-emerald-500/50 bg-emerald-500/10' : outcome === 'lose' ? 'border-rose-500/50 bg-rose-500/10' : 'border-slate-700 bg-slate-900/60';
  const text = outcome === 'win' ? 'text-emerald-200' : outcome === 'lose' ? 'text-rose-200' : 'text-slate-200';
  const mine = handTotal(player).total;
  const theirs = handTotal(dealer).total;
  return (
    <div className={`rounded-lg border p-3 ${tone}`} aria-live="polite">
      <p className={`font-mono text-2xl font-black ${text}`}>
        {outcome === 'win' ? `YOU WON ${money(moneyNet)}` : outcome === 'lose' ? `YOU LOST ${money(wager)}` : 'PUSH'}
      </p>
      <p className="mt-1 text-xs text-slate-300">
        {dealer.length >= 2
          ? <>Your {mine > 21 ? `${mine} — bust` : mine} against the dealer&apos;s {theirs > 21 ? `${theirs} — bust` : theirs} ({cardList(dealer)}). </>
          : <>Your {mine > 21 ? `${mine} — bust` : mine}, and you said how it went. </>}
        Bankroll is now {money(bankroll)}.
      </p>
      {declared && computed !== null && computed !== outcome && (
        <p className="mt-1 text-[11px] text-amber-300">
          The cards here read as a {computed === 'push' ? 'push' : computed === 'win' ? 'win' : 'loss'}. Yours is the
          figure the money follows; both go on the record so the difference is not lost.
        </p>
      )}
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
