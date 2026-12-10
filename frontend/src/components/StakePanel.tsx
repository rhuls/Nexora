import { useCallback, useEffect, useState } from 'react';
import { api, type BlackjackRules, type StakeAdvice, type StakeResponse } from '../services/api';

// Small amounts keep their cents: the expected loss on a minimum bet is a few cents, and rounding
// it to the nearest rand printed "loses R0", which reads as costing nothing.
const money = (v: number): string =>
  Math.abs(v) > 0 && Math.abs(v) < 10 ? `R${v.toFixed(2)}` : `R${Math.round(v).toLocaleString()}`;
const signedMoney = (v: number): string => (v >= 0 ? '+' : '−') + money(Math.abs(v));
const pct = (v: number, d = 3): string => `${(v * 100).toFixed(d)}%`;

/**
 * What to stake, and whether to stake anything.
 *
 * Both answers are shown together on purpose. Kelly's stake and Kelly's verdict are the same
 * arithmetic, and on a shoe that is running against you that arithmetic says nothing — a number
 * shown on its own would read as a recommendation to bet it.
 */
export function StakePanel({
  rules, seen, bankroll, onBankrollChange, kellyFraction, onKellyFractionChange, onAdvice, lastChange,
}: {
  rules: BlackjackRules;
  seen: number[];
  bankroll: number;
  onBankrollChange: (v: number) => void;
  kellyFraction: number;
  onKellyFractionChange: (v: number) => void;
  /** Lets the hand being entered start from the stake this panel recommends. */
  onAdvice?: (advice: StakeAdvice) => void;
  /** What the last settled hand did to the bankroll, so the movement is visible. */
  lastChange?: number | null;
}) {
  const [data, setData] = useState<StakeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.blackjackStake(rules, seen, bankroll, kellyFraction));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [rules, seen, bankroll, kellyFraction]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (data?.advice && onAdvice) onAdvice(data.advice); }, [data, onAdvice]);

  const advice = data?.advice;
  const betting = advice?.verdict === 'BET';

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">Bankroll</p>
          <p className="font-mono text-4xl font-black text-slate-100">{money(bankroll)}</p>
        </div>
        {lastChange !== null && lastChange !== undefined && lastChange !== 0 && (
          <p
            key={`${bankroll}-${lastChange}`}
            className={`animate-[flash_900ms_ease-out] font-mono text-2xl font-bold ${lastChange > 0 ? 'text-emerald-300' : 'text-rose-300'}`}
            aria-live="polite"
          >
            {signedMoney(lastChange)}
          </p>
        )}
        <style>{`@keyframes flash { from { opacity: 0; transform: translateY(-6px) } to { opacity: 1; transform: none } }`}</style>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <h3 className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">Stake</h3>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-[10px] font-mono uppercase tracking-widest text-slate-500">
            Set bankroll
            <input
              type="number"
              min={0}
              step={20}
              value={bankroll}
              onChange={(e) => onBankrollChange(Math.max(0, Number(e.target.value)))}
              className="w-32 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-sm text-slate-200"
            />
          </label>
          <label className="flex flex-col gap-1 text-[10px] font-mono uppercase tracking-widest text-slate-500">
            Kelly
            <select
              value={kellyFraction}
              onChange={(e) => onKellyFractionChange(Number(e.target.value))}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-sm text-slate-200"
            >
              <option value={1}>full</option>
              <option value={0.5}>half</option>
              <option value={0.25}>quarter</option>
            </select>
          </label>
        </div>
      </div>

      {error && <p className="mt-2 text-xs text-rose-300">{error}</p>}

      {advice && data && (
        <>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {/* What Kelly supports. */}
            <div className={`rounded-lg p-3 ${betting ? 'bg-emerald-500/10' : 'bg-slate-950/60'}`}>
              <p className="text-[10px] uppercase tracking-widest text-slate-500">Kelly supports</p>
              <p className={`font-mono text-3xl font-black ${betting ? 'text-emerald-300' : 'text-slate-600'}`}>
                {advice.stake > 0 ? money(advice.stake) : money(0)}
              </p>
              {advice.stake > 0
                ? <p className="mt-1 text-[11px] text-slate-400">{advice.chips.map(money).join(' + ')} · {pct(advice.appliedFraction)} of bankroll</p>
                : <p className="mt-1 text-[11px] text-slate-500">Nothing at this edge.</p>}
            </div>

            {/* Whether to play the hand at all. */}
            <div className={`rounded-lg p-3 ${betting ? 'bg-slate-950/60' : 'bg-amber-500/10'}`}>
              <p className="text-[10px] uppercase tracking-widest text-slate-500">Verdict</p>
              <p className={`font-mono text-3xl font-black ${betting ? 'text-slate-300' : 'text-amber-300'}`}>
                {betting ? 'BET' : 'SIT OUT'}
              </p>
              <p className="mt-1 text-[11px] text-slate-400">
                {betting
                  ? `Edge ${pct(advice.edge)} in your favour.`
                  : `A ${money(advice.minimum)} minimum here loses ${money(Math.abs(advice.minimumBetExpectation))} on average.`}
              </p>
            </div>
          </div>

          <p className="mt-2 text-[11px] text-slate-400">{advice.reason}</p>

          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 border-t border-slate-800 pt-3 text-[11px] sm:grid-cols-4">
            <Row label="Edge now" value={pct(advice.edge)} tone={advice.edge > 0 ? 'good' : 'bad'} />
            <Row label="True count" value={(data.count.true >= 0 ? '+' : '') + data.count.true.toFixed(1)} />
            <Row label="Cards seen" value={String(data.seenCards)} />
            <Row
              label="Bankroll for a R20 bet"
              value={data.bankrollForMinimumBet === null ? '—' : money(data.bankrollForMinimumBet)}
            />
          </dl>

          {!betting && data.bankrollForMinimumBet === null && (
            <p className="mt-2 text-[11px] text-amber-300">
              There is no bankroll that makes this shoe worth betting. At a negative edge, risk of ruin is 1 however much
              you bring — a larger bankroll only buys more hands before it happens.
            </p>
          )}
          {betting && (
            <p className="mt-2 text-[11px] text-slate-500">
              Risk of losing the bankroll at this stake and edge: {pct(data.riskOfRuin, 2)}. That assumes the edge holds,
              which it only does while the count does.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' }) {
  return (
    <div>
      <dt className="text-slate-500">{label}</dt>
      <dd className={`font-mono ${tone === 'good' ? 'text-emerald-300' : tone === 'bad' ? 'text-rose-300' : 'text-slate-200'}`}>{value}</dd>
    </div>
  );
}
