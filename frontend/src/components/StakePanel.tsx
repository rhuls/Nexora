import { useCallback, useEffect, useState } from 'react';
import { api, type BlackjackRules, type StakeAdvice, type StakeResponse } from '../services/api';

const money = (v: number): string =>
  Math.abs(v) > 0 && Math.abs(v) < 10 ? `R${v.toFixed(2)}` : `R${Math.round(v).toLocaleString()}`;
const signedMoney = (v: number): string => (v >= 0 ? '+' : '−') + money(Math.abs(v));
const pct = (v: number, d = 3): string => `${(v * 100).toFixed(d)}%`;

/**
 * The bankroll, and what the shoe is worth betting.
 *
 * Only two things are on screen by default: how much there is, and what the edge supports. The
 * working behind that figure is real and worth keeping, but it was tall enough to push the cards
 * and the advice below the fold, which is where the eye actually needs to be.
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
  onAdvice?: (advice: StakeAdvice) => void;
  lastChange?: number | null;
}) {
  const [data, setData] = useState<StakeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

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
  const pending = error?.includes('tables do not exist') ?? false;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3">
      <style>{`@keyframes flash { from { opacity: 0; transform: translateY(-6px) } to { opacity: 1; transform: none } }`}</style>

      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <p className="font-mono text-3xl font-black text-slate-100">{money(bankroll)}</p>
        {lastChange !== null && lastChange !== undefined && lastChange !== 0 && (
          <p
            key={`${bankroll}-${lastChange}`}
            className={`animate-[flash_900ms_ease-out] font-mono text-xl font-bold ${lastChange > 0 ? 'text-emerald-300' : 'text-rose-300'}`}
            aria-live="polite"
          >
            {signedMoney(lastChange)}
          </p>
        )}
        <p className="ml-auto text-xs">
          {advice ? (
            <>
              <span className="text-slate-500">edge </span>
              <span className={`font-mono ${advice.edge > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{pct(advice.edge)}</span>
              <span className="text-slate-500"> · sized bet </span>
              <span className={`font-mono font-semibold ${betting ? 'text-emerald-300' : 'text-amber-300'}`}>
                {betting ? money(advice.stake) : `${money(advice.minimum)} minimum`}
              </span>
            </>
          ) : (
            <span className="text-slate-500">{error ? 'edge unavailable' : 'solving…'}</span>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="ml-3 text-slate-500 underline-offset-2 hover:text-slate-300 hover:underline"
          >
            {open ? 'less' : 'details'}
          </button>
        </p>
      </div>

      {open && (
        <div className="mt-3 border-t border-slate-800 pt-3">
          <div className="flex flex-wrap items-end gap-4">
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

          {pending ? (
            <p className="mt-3 text-xs text-slate-500">This deployment&apos;s database has no observation tables yet.</p>
          ) : error ? (
            <p className="mt-3 text-xs text-rose-300">{error}</p>
          ) : advice && data ? (
            <>
              <p className="mt-3 text-[11px] text-slate-400">{advice.reason}</p>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-4">
                <Row label="True count" value={(data.count.true >= 0 ? '+' : '') + data.count.true.toFixed(1)} />
                <Row label="Cards seen" value={String(data.seenCards)} />
                <Row label="Full Kelly" value={pct(advice.fullKelly)} />
                <Row
                  label="Bankroll for a R20 bet"
                  value={data.bankrollForMinimumBet === null ? '—' : money(data.bankrollForMinimumBet)}
                />
              </dl>
              {!betting && data.bankrollForMinimumBet === null && (
                <p className="mt-2 text-[11px] text-amber-300">
                  There is no bankroll that makes this shoe worth betting. At a negative edge, risk of ruin is 1 however
                  much you bring — a larger bankroll only buys more hands before it happens.
                </p>
              )}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-slate-500">{label}</dt>
      <dd className="font-mono text-slate-200">{value}</dd>
    </div>
  );
}
