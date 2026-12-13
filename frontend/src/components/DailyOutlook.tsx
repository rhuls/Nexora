import { useCallback, useEffect, useState } from 'react';
import { api, type BlackjackRules, type ProjectionResponse } from '../services/api';

const money = (v: number): string => `${v < 0 ? '−R' : 'R'}${Math.abs(Math.round(v)).toLocaleString()}`;
const pct = (v: number, d = 0): string => `${(v * 100).toFixed(d)}%`;

/**
 * What a day at this bankroll is actually worth.
 *
 * The expected figure on its own is misleading at these variances, so it is never shown alone: the
 * swing sits beside it, and the chance of a losing day beside that. Both come from the same solver
 * and the same staking rule the rest of the page uses, measured over dealt shoes.
 */
export function DailyOutlook({ rules, bankroll, kellyFraction }: {
  rules: BlackjackRules; bankroll: number; kellyFraction: number;
}) {
  const [data, setData] = useState<ProjectionResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hands, setHands] = useState(309);
  const [target, setTarget] = useState(1000);

  const load = useCallback(async () => {
    try {
      setData(await api.blackjackProjection(rules, bankroll, kellyFraction, hands, target));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [rules, bankroll, kellyFraction, hands, target]);

  useEffect(() => {
    const t = setTimeout(() => { void load(); }, 350);
    return () => clearTimeout(t);
  }, [load]);

  const losing = data ? 1 - data.daily.profitableDayChance : 0;
  const shortfall = data?.target?.bankrollNeeded ?? null;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <h3 className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">A day at this bankroll</h3>

      {error ? (
        <p className="mt-3 text-xs text-rose-300">{error}</p>
      ) : !data ? (
        <p className="mt-3 text-sm text-slate-500">Working it out…</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Stat label="Expected" value={money(data.daily.expected)} tone={data.daily.expected > 0 ? 'good' : 'bad'} />
            <Stat label="Swing either way" value={`± ${money(data.daily.sd)}`} />
            <Stat label="Losing days" value={pct(losing)} tone={losing > 0.4 ? 'warn' : undefined} />
            <Stat label="Risk of ruin" value={pct(data.riskOfRuin, 1)} tone={data.riskOfRuin > 0.05 ? 'bad' : undefined} />
          </div>

          <p className="mt-3 text-[11px] text-slate-400">
            {data.daily.expected <= 0 ? (
              <>At this bankroll the bet the edge supports is below the table minimum, so you are
              paying the house minimum on hands the count does not justify. There is no day that comes out ahead.</>
            ) : (
              <>The swing is {(data.daily.sd / Math.max(1, data.daily.expected)).toFixed(1)}× the expected figure, so
              a single day says almost nothing. {data.daysToSignificance !== null && (
                <>It takes about {data.daysToSignificance.toLocaleString()} days before the profit is two standard
                deviations clear of zero — before then, winning and being lucky look the same.</>
              )}</>
            )}
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-800 pt-3 text-[11px]">
            <label className="flex items-center gap-2 text-slate-500">
              Hands a day
              <input
                type="number" min={1} max={5000} step={20} value={hands}
                onChange={(e) => setHands(Math.max(1, Math.min(5000, Number(e.target.value))))}
                aria-label="Hands played per day"
                className="w-20 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-slate-200"
              />
            </label>
            <label className="flex items-center gap-2 text-slate-500">
              I want R
              <input
                type="number" min={0} step={100} value={target}
                onChange={(e) => setTarget(Math.max(0, Number(e.target.value)))}
                aria-label="Daily target"
                className="w-24 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-slate-200"
              />
              a day
            </label>
            <span className="text-slate-300">
              {shortfall === null
                ? 'No bankroll within reach makes that a daily average.'
                : <>needs a bankroll of <span className="font-mono font-semibold text-amber-300">{money(shortfall)}</span>
                  {shortfall > bankroll && <span className="text-slate-500"> — {money(shortfall - bankroll)} more than you have</span>}</>}
            </span>
          </div>

          <p className="mt-2 text-[11px] text-slate-500">
            Withdrawing the expected amount each day removes the drift and leaves the swing: the bankroll
            then drifts nowhere and reaches zero eventually with certainty. The edge only survives if it compounds.
          </p>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' | 'warn' }) {
  const colour = tone === 'good' ? 'text-emerald-300' : tone === 'bad' ? 'text-rose-300' : tone === 'warn' ? 'text-amber-300' : 'text-slate-200';
  return (
    <div>
      <dt className="text-[11px] text-slate-500">{label}</dt>
      <dd className={`font-mono text-lg font-semibold ${colour}`}>{value}</dd>
    </div>
  );
}
