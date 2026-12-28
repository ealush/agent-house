import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { onHost, type HostApi, type State, type UsageLimits, type UsageReport, type UsageRow } from './api.ts';
import { HOST_PAGES, machinesOf } from './machines.ts';
import { MachineSelect } from './MachineSelect.tsx';
import { SectionLabel } from './PageHead.tsx';
import { PageHead } from './PageTitle.tsx';
import { look } from './agents.ts';
import { errorText } from './errors.ts';
import { whenWords } from './jobWords.ts';
import { ReadFailed } from './review/ReadFailed.tsx';
import { Loading, useRoom } from './loadingStates.tsx';
import { limitWarning, modelName, short, usd, windowName } from './usageWords.ts';

const toast = (text: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: text }));
/** This browser hands a file to the device's share sheet (an iPhone, an iPad, Android, a Mac's Safari). */
const sharesFiles = () => {
  try {
    return typeof navigator.share === 'function' && !!navigator.canShare?.({ files: [new File([''], 'usage.csv', { type: 'text/csv' })] });
  } catch {
    return false;
  }
};

const RANGES = [7, 30, 90] as const;
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

const total = (r: UsageRow) => r.tokens.input + r.tokens.output + r.tokens.cacheRead + r.tokens.cacheWrite;

type Props = { state: State; client: HostApi; onOpenSession: (uid: string) => void };

/** What the agents on a machine used (server/usage): tokens, limits, estimates; each says where it came from. */
export function UsageView({ state, client: hub, onOpenSession }: Props) {
  // The machines joined to this ah keep their own (HSE-7): '' is the ah itself.
  const machines = machinesOf(state, HOST_PAGES);
  const [picked, setMachine] = useState('');
  const other = machines.find((m) => m.id === picked && m.kind !== 'local');
  const client = onHost(hub, other?.id);
  const machine = other?.name ?? machines.find((m) => m.kind === 'local')?.name ?? state.hostname;
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const [byDay, setByDay] = useState<UsageReport | null>(null);
  const [byModel, setByModel] = useState<UsageReport | null>(null);
  const [byProvider, setByProvider] = useState<UsageReport | null>(null);
  /** The table under the chart: by model, or by who serves them (as the app's By provider). */
  const [group, setGroup] = useState<'model' | 'provider'>('model');
  /** Bumped by Read again: everything asked for afresh. */
  const [reads, setReads] = useState(0);
  const [reading, setReading] = useState(false);

  const [bySession, setBySession] = useState<UsageReport | null>(null);
  const [limits, setLimits] = useState<UsageLimits | null>(null);
  /** The parts that couldn't be read, and why. The rest are shown all the same. */
  const [failed, setFailed] = useState<{ parts: string[]; why: string } | null>(null);
  const error = failed?.why ?? null;
  /** The period on show. */
  const shown = useRef<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  // Nothing of the last machine's under another's name.
  useEffect(() => {
    for (const clear of [setByDay, setByModel, setByProvider, setBySession]) clear(null);
    setLimits(null);
  }, [client]);
  useEffect(() => {
    let live = true;
    const from = day(days - 1);
    void Promise.allSettled([client.usageLimits(), client.usage({ by: 'day', from }), client.usage({ by: 'model', from }), client.usage({ by: 'provider', from }), client.usage({ by: 'session', from })]).then((all) => {
      if (!live) return;
      const [l, d, m, p, s] = all;
      // With nothing new, what was there stays, whole. Beside parts of another period it would be taken for theirs.
      const keep = shown.current === days || all.every((x) => x.status === 'rejected');
      if (!keep) shown.current = days;
      const missed: { part: string; why: string }[] = [];
      const take = <T,>(part: string, read: PromiseSettledResult<T>, set: (v: T | null) => void) => {
        if (read.status === 'fulfilled') return set(read.value);
        missed.push({ part, why: errorText(read.reason) });
        if (!keep) set(null);
      };
      take('the limits', l, setLimits);
      take('the days', d, setByDay);
      take('the models', m, setByModel);
      take('the providers', p, setByProvider);
      take('the conversations', s, setBySession);
      setFailed(missed.length ? { parts: missed.map((x) => x.part), why: missed[0].why } : null);
    });
    return () => {
      live = false;
    };
  }, [client, days, reads]);

  /** The host reads every transcript again now (it does by itself every few minutes). */
  const readAgain = async () => {
    setReading(true);
    try {
      const r = await client.usageRefresh();
      toast(`Read ${r.files} transcript${r.files === 1 ? '' : 's'}`);
      setReads((n) => n + 1);
    } catch (e) {
      toast(errorText(e));
    } finally {
      setReading(false);
    }
  };
  const known = (uid: string) => state.history.some((h) => h.ref === uid) || state.windows.some((w) => w.uid === uid);
  const titleOf = (uid: string) => state.history.find((h) => h.ref === uid)?.title ?? state.windows.find((w) => w.uid === uid)?.title ?? uid;
  const read = byModel !== null;
  // What stands under a part still being read keeps its place (states.tsx): this machine's own heights.
  const here = other?.id ?? '';
  // Another machine's ah may be an older one, which can't read it.
  const claudeHint = !other && (state.features?.usage ?? 0) >= 2 && byModel?.rows.some((r) => r.harness === 'claude') && !limits?.windows.some((w) => w.harness === 'claude');
  const anyLimits = !!limits && (limits.windows.length > 0 || limits.cooldowns.length > 0 || claudeHint);
  const limitsRoom = useRoom<HTMLElement>(`usage.limits.${here}`, limits && (anyLimits ? limits : 'none'), [0, 0]);
  const chartRoom = useRoom(`usage.chart.${here}`, byDay && (asTable ? false : byDay), [181, 213]);
  const restRoom = useRoom(`usage.rest.${here}`, bySession, [0, 0]);
  const grouped = group === 'model' ? byModel : byProvider;

  const sum = useMemo(() => {
    const rows = byModel?.rows ?? [];
    const priced = rows.filter((r) => r.cost.estimateUsd !== null);
    return {
      input: rows.reduce((a, r) => a + r.tokens.input + r.tokens.cacheWrite, 0),
      output: rows.reduce((a, r) => a + r.tokens.output, 0),
      cache: rows.reduce((a, r) => a + r.tokens.cacheRead, 0),
      cost: priced.length ? priced.reduce((a, r) => a + (r.cost.estimateUsd ?? 0), 0) : null,
      unpriced: rows.reduce((a, r) => a + r.cost.unpricedTokens, 0),
      billing: [...new Set(priced.map((r) => r.cost.billing).filter(Boolean))],
    };
  }, [byModel]);

  // Agents running here whose transcripts record no usage: said, not counted as zero.
  const metered = new Set(['claude', 'codex', 'pi', 'copilot']);
  const unmetered = [...new Set(state.windows.filter((w) => (w.runsOn?.id ?? '') === client.machine && w.agent && !metered.has(w.agent)).map((w) => look(w.agent).name))];

  return (
    <div className="page usage-page" data-title="Usage">
      <PageHead title="Usage">
        {machines.length > 0 && <MachineSelect machines={machines} value={other?.id ?? ''} onChange={setMachine} className="space-select" />}
        <div className="seg" role="radiogroup" aria-label="Period">
          {RANGES.map((n) => (
            <button key={n} role="radio" aria-checked={days === n} className={days === n ? 'on' : ''} onClick={() => setDays(n)}>
              {n} days
            </button>
          ))}
        </div>
      </PageHead>
      {/* A read that failed is said as one, never as no tokens at all. */}
      {failed && <ReadFailed what={failed.parts.length === 5 ? "Couldn't read the usage." : `Couldn't read ${inWords(failed.parts)}.`} error={failed.why} stale={!!limits && !!byDay && !!byModel && !!byProvider && !!bySession} onRetry={() => setReads((n) => n + 1)} />}

      {/* First: what decides whether you can go on now. */}
      {!limits && !error && limitsRoom.height > 0 && (
        <div className="usage-section usage-wait" style={{ height: limitsRoom.height }}>
          <Loading />
        </div>
      )}
      {limits && anyLimits && (
        <section className="usage-section" ref={limitsRoom.ref}>
          <SectionLabel first>Limits</SectionLabel>
          <ul className="usage-limits">
            {limits.windows.map((w) => {
              const name = `${look(w.harness).name}, ${windowName(w.harness, w.window, w.windowMinutes)}`;
              const warning = limitWarning(w.usedPercent);
              return (
                <li key={`${w.harness}:${w.window}`} title={w.source === 'omarchy' ? 'From the Omarchy usage panel' : 'Reported by the provider'}>
                  <span>{name}</span>
                  <span className="usage-number">{w.usedPercent === null ? 'Use unknown' : `${Math.floor(w.usedPercent)}% used`}</span>
                  {w.usedPercent !== null && (
                    <span className="usage-bar" data-level={w.usedPercent >= 90 ? 'full' : w.usedPercent >= 80 ? 'high' : undefined} role="meter" aria-label={`${name}, used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.usedPercent}>
                      <span style={{ inlineSize: `${Math.min(100, Math.max(0, w.usedPercent))}%` }} />
                    </span>
                  )}
                  <span className="usage-note">
                    {warning && <strong>{warning} · </strong>}
                    {w.resetsAt ? `Resets ${whenWords(w.resetsAt)} · ` : ''}
                    {w.source === 'omarchy' ? 'Omarchy' : 'Reported'} {whenWords(w.observedAt)}
                  </span>
                </li>
              );
            })}
            {limits.cooldowns.map((c) => (
              <li key={`cool:${c.uid}`} title={c.source === 'screen' ? 'Read from its screen' : 'Read from its transcript'}>
                <button className="usage-open" onClick={() => onOpenSession(c.uid)}>
                  {look(c.harness).name}: {c.text}
                </button>
                <span className="usage-note">{c.resetsAt ? `Until ${whenWords(c.resetsAt)}` : 'No end given'}</span>
              </li>
            ))}
          </ul>
          {claudeHint && <p className="hint">No recent Claude limits. Open /usage in Claude Code, then choose Read again.</p>}
        </section>
      )}

      {(read || !error) && (
        <dl className="stat-tiles">
          <Stat label="Estimated cost" value={read ? usd(sum.cost) : '–'} title="At list price, not your bill" />
          <Stat label="Tokens in" value={read ? short(sum.input) : '–'} title="Prompts and cache writes" />
          <Stat label="Tokens out" value={read ? short(sum.output) : '–'} title="Replies, reasoning included" />
          <Stat label="Cache reads" value={read ? short(sum.cache) : '–'} title="Context read again from the cache" />
        </dl>
      )}

      {(byDay || !error) && <section className="usage-section">
        <SectionLabel
          action={
            <button className="btn small ghost" onClick={() => setAsTable(!asTable)} aria-pressed={asTable}>
              {asTable ? 'Show chart' : 'Show table'}
            </button>
          }
        >
          Tokens per day
        </SectionLabel>
        <div ref={chartRoom.ref} className={chartRoom.waiting ? 'usage-chart-wait' : undefined} style={chartRoom.style}>
          {byDay && (asTable ? <DayTable rows={byDay.rows} /> : <DayChart rows={byDay.rows} from={day(days - 1)} days={days} />)}
        </div>
      </section>}

      <div ref={restRoom.ref}>
        {(byModel ?? byProvider) && ((byModel ?? byProvider)?.rows.length ?? 0) > 0 && (
          <section className="usage-section">
            <div className="usage-section-head">
              <h2 className="sr-only">Breakdown</h2>
              <div className="seg" role="radiogroup" aria-label="Group by">
                {(['model', 'provider'] as const).map((g) => (
                  <button key={g} role="radio" aria-checked={group === g} className={group === g ? 'on' : ''} onClick={() => setGroup(g)}>
                    {g === 'model' ? 'By model' : 'By provider'}
                  </button>
                ))}
              </div>
            </div>
            <table className="usage-table">
              <thead>
                <tr>
                  <th>{group === 'model' ? 'Model' : 'Provider'}</th>
                  <th>In</th>
                  <th>Out</th>
                  <th>Cache reads</th>
                  <th>Sessions</th>
                  <th>Cost</th>
                </tr>
              </thead>
              <tbody>
                {grouped?.rows.map((r) => (
                  <tr key={r.key}>
                    <td className="usage-key" title={r.key}>{group === 'model' ? modelName(r.key) : r.key}</td>
                    <td data-label="In">{short(r.tokens.input + r.tokens.cacheWrite)}</td>
                    <td data-label="Out">{short(r.tokens.output)}</td>
                    <td data-label="Cache reads">{short(r.tokens.cacheRead)}</td>
                    <td data-label="Sessions">{r.sessions}</td>
                    <td data-label="Cost" title={r.cost.basis ? `${r.cost.basis === 'configured' ? 'Your price' : 'List price'}; billing: ${r.cost.billing}` : 'No price is known for this model'}>{r.cost.estimateUsd === null ? '–' : usd(r.cost.estimateUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {bySession && bySession.rows.length > 0 && (
          <section className="usage-section">
            <SectionLabel>Busiest conversations</SectionLabel>
            <ul className="usage-sessions">
              {bySession.rows.slice(0, 8).map((r) => (
                <li key={r.key}>
                  {r.uid && (!other || known(r.uid)) ? (
                    <button className="usage-open" dir="auto" onClick={() => window.dispatchEvent(new CustomEvent('ah:session-usage', { detail: { uid: r.uid, host: state.hostname, title: titleOf(r.uid!) } }))}>
                      {titleOf(r.uid)}
                    </button>
                  ) : (
                    <span>{r.key}</span>
                  )}
                  <span className="usage-number">{short(total(r))}</span>
                  <span className="usage-number">{usd(r.cost.estimateUsd)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {byModel && (
          <p className="hint usage-basis">
            Read from {machine}'s own transcripts. Costs are estimates at list price, not your bill{sum.billing.includes('subscription') ? ': your plan bills differently' : ''}.
            {sum.unpriced > 0 && ` ${short(sum.unpriced)} tokens have no price set.`}
            {unmetered.length > 0 && ` Running here without token records: ${unmetered.join(', ')}.`}
          </p>
        )}
        {!read && !error && restRoom.height > 0 && <p className="hint usage-basis" style={{ height: restRoom.height }} />}
      </div>
      {(read || byDay || !error) && <div className="usage-foot">
        <button className="btn small ghost" disabled={reading} onClick={() => void readAgain()}>
          {reading ? 'Reading…' : 'Read again'}
        </button>
        {/* The file is this ah's own usage. */}
        {!other && <Export client={client} key={reads} />}
      </div>}
    </div>
  );
}

/** "the limits", "the limits and the days", "the limits, the days and the models". */
const inWords = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/**
 * Export as a file to the device's share sheet (Files, Mail, AirDrop…), as the app's Share; a
 * download where the browser can't share files. The files are fetched ahead, so the share is
 * made inside the tap (Safari opens its sheet for nothing else).
 */
function Export({ client }: { client: HostApi }) {
  const share = useMemo(sharesFiles, []);
  const files = useRef<Partial<Record<'csv' | 'json', File>>>({});
  useEffect(() => {
    if (!share) return;
    const day = new Date().toISOString().slice(0, 10);
    for (const f of ['csv', 'json'] as const) {
      void fetch(client.usageExportUrl(f))
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then((b) => (files.current[f] = new File([b], `ah-usage-${day}.${f}`, { type: f === 'csv' ? 'text/csv' : 'application/json' })))
        .catch(() => {});
    }
  }, [client, share]);
  const download = (f: 'csv' | 'json') => {
    const a = document.createElement('a');
    a.href = client.usageExportUrl(f);
    a.download = '';
    a.click();
  };
  const go = (f: 'csv' | 'json') => {
    const file = files.current[f];
    if (!file) return download(f);
    navigator.share({ files: [file], title: file.name }).catch((e: unknown) => (e as Error)?.name !== 'AbortError' && download(f));
  };
  return share ? (
    <>
      <button className="btn small ghost" onClick={() => go('csv')}>
        Share CSV
      </button>
      <button className="btn small ghost" onClick={() => go('json')}>
        Share JSON
      </button>
    </>
  ) : (
    <>
      <a className="btn small ghost" href={client.usageExportUrl('csv')} download>
        Download CSV
      </a>
      <a className="btn small ghost" href={client.usageExportUrl('json')} download>
        Download JSON
      </a>
    </>
  );
}

function Stat({ label, value, title }: { label: string; value: string; title: string }) {
  return (
    <div className="stat-tile" title={title}>
      <dt className="stat-label">{label}</dt>
      <dd className="stat-value">{value}</dd>
    </div>
  );
}

/** A day of the chart ("2026-12-22", in UTC as the host counts them) as "Dec 22". */
const dayName = (key: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${key}T00:00:00Z`));

/** The day it is here. The host counts days in UTC, so near midnight its last one is another. */
const localDay = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

/** Tokens per day: one series in one hue, thin bars anchored at the baseline, and the day being read (the last, until you point at another) said over it. */
function DayChart({ rows, from, days }: { rows: UsageRow[]; from: string; days: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const pressed = useRef(false);
  const byDay = new Map(rows.map((r) => [r.key, r]));
  const series = Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    const r = byDay.get(d);
    return { day: d, value: r ? total(r) : 0, row: r ?? null };
  });
  const most = Math.max(0, ...series.map((s) => s.value));
  const max = most || 1;
  // Drawn at the size it's shown at, so its bars are as thick and as tall on every screen.
  const box = useRef<HTMLElement>(null);
  const [W, setW] = useState(920);
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setW(Math.max(1, Math.round(el.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = W < 600 ? 112 : 160;
  const pad = { top: 4, bottom: 1, left: 0, right: 0 };
  const slot = (W - pad.left - pad.right) / days;
  const bar = Math.max(2, Math.min(18, slot - 2));
  const y = (v: number) => pad.top + (H - pad.top - pad.bottom) * (1 - v / max);
  // The day read: the one pointed at or picked; the slider's value is the last until then.
  const read = hover ?? days - 1;
  const shown = series[read];
  const say = (s: (typeof series)[number]) =>
    s.row
      ? `${dayName(s.day)}: ${short(s.value)} tokens · in ${short(s.row.tokens.input + s.row.tokens.cacheWrite)} · out ${short(s.row.tokens.output)} · cached ${short(s.row.tokens.cacheRead)}`
      : `${dayName(s.day)}: nothing recorded`;
  /** The day under a pointer: its column, from where it is across the chart. */
  const at = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(days - 1, Math.floor(((e.clientX - r.left) / r.width) * days)));
  };
  return (
    <figure className="usage-chart" ref={box}>
      {/* The slider says its value itself (aria-valuetext): the readout is for the eye. */}
      <figcaption className={`usage-tip ${W < 600 ? 'two' : ''}`} aria-hidden>
        {hover === null ? null : W < 600 ? say(shown).split(' · in ').map((x, i) => <span key={i}>{i ? `in ${x}` : x}</span>) : say(shown)}
      </figcaption>
      {most > 0 && (
        <span className="usage-top" aria-hidden>
          {short(most)}
        </span>
      )}
      {/* A slider over the days, as the app's chart scrubs: a finger drawn across it, or the arrow keys. */}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        height={H}
        role="slider"
        tabIndex={0}
        aria-label={`Tokens per day, last ${days} days; ${most ? `the most was ${short(most)}` : 'nothing recorded'}`}
        aria-valuemin={0}
        aria-valuemax={days - 1}
        aria-valuenow={read}
        aria-valuetext={say(shown)}
        onMouseLeave={() => !pressed.current && setHover(null)}
        onPointerDown={(e) => {
          pressed.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          setHover(at(e));
        }}
        onPointerMove={(e) => (pressed.current || e.pointerType === 'mouse') && setHover(at(e))}
        onPointerUp={() => (pressed.current = false)}
        onPointerCancel={() => (pressed.current = false)}
        onKeyDown={(e) => {
          const from = hover ?? days - 1;
          const to = e.key === 'ArrowLeft' ? from - 1 : e.key === 'ArrowRight' ? from + 1 : e.key === 'PageUp' ? from - 7 : e.key === 'PageDown' ? from + 7 : e.key === 'Home' ? 0 : e.key === 'End' ? days - 1 : null;
          if (to === null) return;
          e.preventDefault();
          setHover(Math.max(0, Math.min(days - 1, to)));
        }}
        onBlur={() => setHover(null)}
      >
        <line x1={0} x2={W} y1={y(max)} y2={y(max)} className="grid" />
        <line x1={0} x2={W} y1={y(max / 2)} y2={y(max / 2)} className="grid" />
        <line x1={0} x2={W} y1={H - pad.bottom} y2={H - pad.bottom} className="axis" />
        {series.map((s, i) => {
          const x = pad.left + i * slot + (slot - bar) / 2;
          const top = y(s.value);
          const h = H - pad.bottom - top;
          const r = Math.min(4, bar / 2, h);
          return (
            <g key={s.day} onMouseEnter={() => setHover(i)}>
              {/* The hit area: the whole column, wider and taller than the bar. */}
              <rect x={pad.left + i * slot} y={pad.top} width={slot} height={H - pad.top - pad.bottom} fill="transparent" />
              {s.value > 0 && <path d={`M${x},${H - pad.bottom} V${top + r} Q${x},${top} ${x + r},${top} H${x + bar - r} Q${x + bar},${top} ${x + bar},${top + r} V${H - pad.bottom} Z`} className={`mark ${read === i ? 'on' : ''}`} />}
            </g>
          );
        })}
      </svg>
      {/* Labels stay at type-scale size while the plot scales with the page. */}
      <div className="usage-axis">
        <span>{series[0] && dayName(series[0].day)}</span>
        <span>{series.at(-1)?.day === localDay() ? 'Today' : series[0] && dayName(series[days - 1].day)}</span>
      </div>
    </figure>
  );
}

function DayTable({ rows }: { rows: UsageRow[] }) {
  return (
    <table className="usage-table">
      <thead>
        <tr>
          <th>Day</th>
          <th>In</th>
          <th>Out</th>
          <th>Cache reads</th>
          <th>Cost</th>
        </tr>
      </thead>
      <tbody>
        {[...rows].reverse().map((r) => (
          <tr key={r.key}>
            <td className="usage-key">{r.key}</td>
            <td data-label="In">{(r.tokens.input + r.tokens.cacheWrite).toLocaleString()}</td>
            <td data-label="Out">{r.tokens.output.toLocaleString()}</td>
            <td data-label="Cache reads">{r.tokens.cacheRead.toLocaleString()}</td>
            <td data-label="Cost">{usd(r.cost.estimateUsd)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
