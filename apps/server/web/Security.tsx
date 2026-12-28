import { useEffect, useState } from 'react';
import { askConfirm } from './ask.tsx';
import { askConfirmAlso, askText } from './askMore.ts';
import { authApi, explain, passkeysAvailable, type Overview } from './auth.ts';
import { age } from './agents.ts';
import { api, deviceName, platformName, setDeviceName } from './api.ts';
import { clearFeedCache } from './gui/feedCache.ts';
import { passkeyRemoval } from './passkeyRemoval.ts';
import { copyText } from './selection.ts';
import { SettingRow } from './SettingRow.tsx';
import { eventText, inARow, whose } from './auditRuns.ts';
import { useBriefly } from './useBriefly.ts';
import type { TrustedView } from '../server/trusted.ts';

const sec = (ms: number) => Math.floor(ms / 1000);

/** Who can get in, from where, and what happened lately. */
export function Security({ onLocked }: { onLocked: () => void }) {
  const [o, setO] = useState<Overview | null>(null);
  const [code, setCode] = useState<{ code: string; until: number; minutes: number } | null>(null);
  /** A token just made: its secret, this once. */
  const [made, setMade] = useState<{ name: string; secret: string } | null>(null);
  // An expired code goes from the screen when it expires (it can't be used any more).
  useEffect(() => {
    if (!code) return;
    const t = setTimeout(() => setCode(null), Math.max(0, code.until - Date.now()));
    return () => clearTimeout(t);
  }, [code]);
  const issueCode = () =>
    act(async () => {
      const c = await authApi.newCode();
      setCode({ code: c.code, until: Date.now() + c.ttlMinutes * 60_000, minutes: c.ttlMinutes });
    });
  const newToken = async () => {
    await askText({
      title: 'New API token',
      body: 'For a script or another tool that calls this host’s API. Its secret is shown once, when it’s made.',
      label: 'Name',
      placeholder: 'backup script',
      confirm: 'Make token',
      failed: "Couldn't make it",
      save: async (name) => {
        setMade({ name, secret: (await authApi.newToken(name)).token });
        load();
      },
    });
  };
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // The host has said who is signed in, or failed to: until then, what's below that would only be pushed down by it.
  const [answered, setAnswered] = useState(false);

  const load = () =>
    authApi
      .overview()
      .then(setO)
      .catch((e) => setError(e.message))
      .finally(() => setAnswered(true));
  useEffect(() => {
    load();
  }, []);

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    try {
      await fn();
      if (done) setNotice(done);
    } catch (e) {
      setError(explain(e));
    }
    load();
  }

  /** Asks first, saying which sign-ins end with it. This device's own can be one: then it's locked, as Lock now does. */
  async function removePasskey(p: Overview['passkeys'][number]) {
    // Asked anew: a device may have signed in with it since this page was opened.
    const now = await authApi.overview().catch((e) => void setError(explain(e)));
    if (!now) return;
    setO(now);
    const { title, body, also, here } = passkeyRemoval(now, p.id);
    const ask = { title, body, confirm: 'Remove', danger: true };
    const answer = also ? await askConfirmAlso({ ...ask, also }) : (await askConfirm(ask)) && { also: false };
    if (!answer) return;
    await act(async () => {
      const { ended } = await authApi.removePasskey(p.id, answer.also);
      if (here === 'yes' || (here === 'also' && answer.also)) {
        await clearFeedCache();
        return onLocked();
      }
      setNotice(`Removed ${p.label}.${ended ? ` ${ended === 1 ? '1 sign-in' : `${ended} sign-ins`} ended.` : ''}`);
    });
  }

  const pk = passkeysAvailable();
  const current = o?.sessions.find((s) => s.current);
  // Sign-in turned off in the host's config: passkeys, devices and locking mean nothing.
  const signin = o?.enabled !== false;
  const [name, setName] = useState(deviceName);
  // The only address another device can use: ah answers on loopback and its ts.net name, nothing else.
  const address = o?.address ?? (location.hostname.endsWith('.ts.net') ? location.origin : null);
  const [copied, setCopied] = useBriefly<string>(2000);

  return (
    <div className="security">
      {!signin && (
        <p className="warn">
          Sign-in is off on this host (<code>"auth": {'{'} "mode": "off" {'}'}</code> in its config), so anyone who can reach ah gets a shell. It also can’t tell you from an agent: a question put to you, a dangerous command or a merge is decided by whoever answers. Remove that line and restart ah to require passkeys again.
        </p>
      )}

      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="hint">{notice}</p>}

      <section className="sec-card">
        <h2>This device</h2>
        <form
          className="device-name"
          onSubmit={(e) => {
            e.preventDefault();
            setDeviceName(name);
            setName(deviceName());
            setNotice('Device renamed.');
          }}
        >
          <label className="field">
            <input data-saved={deviceName()} value={name} onChange={(e) => setName(e.target.value)} placeholder={platformName()} aria-label="Device name" maxLength={40} autoCapitalize="words" />
          </label>
          <button className="btn" disabled={name.trim() === deviceName()}>Rename</button>
        </form>
        {signin && (
          <SettingRow name="Lock ah on this device" sub={o ? `It locks by itself after ${o.idleHours} hours unused, and after ${o.maxDays} days regardless.` : undefined}>
            <button
              className="btn"
              onClick={() =>
                act(async () => {
                  const sure = (words: number) => askConfirm({ title: 'Delete what you haven’t sent?', body: `${words === 1 ? 'A message or draft is' : `${words} messages and drafts are`} only on this device, not on the host. Once it’s locked, ah can’t bring ${words === 1 ? 'it' : 'them'} back.`, confirm: 'Delete and Lock', danger: true });
                  if (await authApi.signOut(sure)) onLocked();
                })
              }
            >
              Lock now
            </button>
          </SettingRow>
        )}
      </section>

      {signin && answered && (
      <>
      {!!o?.sessions.length && (
      <section className="sec-card">
      <h2>Signed-in devices</h2>
      <ul className="rows">
        {o?.sessions.map((s) => (
          <li key={s.id} className="sec-row">
            <span className="stack">
              <span className="name">
                {s.label} {s.current && <span className="dim">this device</span>}
              </span>
              <span className="sub">
                {s.alertsOnly ? `alerts only, until ${new Date(s.expiresAt).toLocaleDateString([], { day: 'numeric', month: 'long' })}` : `via ${s.via} · signed in ${age(sec(s.createdAt))}`} · last seen {age(sec(s.lastSeenAt))}
              </span>
            </span>
            {!s.current && (
              <button
                className="btn ghost small danger quiet-act"
                onClick={() =>
                  void askConfirm({ title: `Sign out ${s.label}?`, body: s.alertsOnly ? 'Its alerts stop now.' : 'That sign-in ends now; it needs to sign in again to reach this host.', confirm: 'Sign Out', danger: true }).then(
                    (ok) => ok && void act(() => authApi.revoke(s.id), `Signed out ${s.label}.`),
                  )
                }
              >
                Sign out
              </button>
            )}
          </li>
        ))}
      </ul>
      {o && o.sessions.length > 1 && (
        <p>
          <button
            className="btn small"
            onClick={() =>
              void askConfirm({
                title: 'Sign out every other device?',
                body: 'Those devices will need to sign in again.',
                confirm: 'Sign out',
                danger: true,
              }).then((ok) => {
                if (ok) void act(() => authApi.signOutEverywhere(), 'Every other device was signed out.');
              })
            }
          >
            Sign out everywhere else
          </button>
        </p>
      )}
      </section>
      )}

      {!!o?.devices?.length && (
        <section className="sec-card">
          <h2>Enrolled devices</h2>
          <ul className="rows">
            {o.devices.map((d) => (
              <li key={d.id} className="sec-row">
                <span className="stack">
                  <span className="name">
                    {d.label} {d.current && <span className="dim">this device</span>}
                  </span>
                  <span className="sub">
                    enrolled {age(sec(d.createdAt))} · {d.lastUsedAt ? `used ${age(sec(d.lastUsedAt))}` : 'never used'}
                  </span>
                </span>
                {!d.current && (
                  <button
                    className="btn ghost small danger quiet-act"
                    onClick={() =>
                      void askConfirm({
                        title: `Remove ${d.label}?`,
                        body: 'Every sign-in from that device ends and its key is deleted. It needs a new setup code to come back.',
                        confirm: 'Remove',
                        danger: true,
                      }).then((ok) => {
                        if (ok) void act(() => authApi.removeDevice(d.id), `Removed ${d.label}.`);
                      })
                    }
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="sec-card">
        <h2>Add a device</h2>
        {code ? (
          <>
            <div className="code-row">
              <div className="big-code">{code.code}</div>
              <button className="btn" aria-label="Copy the code" onClick={() => void copyText(code.code).then((ok) => setNotice(ok ? 'Copied the setup code.' : "Couldn't copy the code."))}>
                Copy
              </button>
              <button className="btn ghost" onClick={() => void issueCode()}>
                New code
              </button>
            </div>
            <p className="hint">
              Valid for {code.minutes} minutes, once. On the new device, open ah{address ? ' at the address below' : ''} and enter it.
            </p>
          </>
        ) : (
          <>
            <p className="hint">Another phone, tablet or computer signs in once with a setup code. Passkeys synced through iCloud or Google work without one.</p>
            <div className="setup-code">
              <button className="btn" onClick={() => void issueCode()}>
                Create setup code
              </button>
              {o && !address && (
                <p className="hint">
                  Other devices can't reach ah yet. On the host, run <code>node bin/ah.js setup tailscale</code> once.
                </p>
              )}
            </div>
          </>
        )}
        {address ? (
          <div className="address-row">
            <span className="stack">
              <span className="sub">Address</span>
              <span className="address">{address.replace(/^https:\/\//, '')}</span>
            </span>
            <button
              className="btn"
              aria-label="Copy the address"
              onClick={() => void copyText(address).then((ok) => setCopied(ok ? 'Copied' : "Couldn't copy"))}
            >
              {copied ?? 'Copy'}
            </button>
          </div>
        ) : (
          o &&
          code && (
            <p className="hint">
              Other devices can't reach ah yet. On the host, run <code>node bin/ah.js setup tailscale</code> once.
            </p>
          )
        )}
        {current?.via === 'password' && pk.ok && (
          <button className="btn" onClick={() => act(() => authApi.addPasskey(), 'Passkey added for this device.')}>
            Add a passkey on this device
          </button>
        )}
      </section>

      {!!o?.passkeys.length && (
      <section className="sec-card">
      <h2>Passkeys</h2>
      <ul className="rows">
        {o.passkeys.map((p) => (
          <li key={p.id} className="sec-row">
            <span className="stack">
              <span className="name">{p.label}</span>
              <span className="sub">
                {p.rpID} · added {age(sec(p.createdAt))} · used {age(sec(p.lastUsedAt))}
              </span>
            </span>
            <button
              className="btn ghost small danger quiet-act"
              onClick={() => void removePasskey(p)}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      </section>
      )}

      {o && (made || o.tokens.length > 0) && (
        <section className="sec-card">
          <h2>API tokens</h2>
          {made && (
            <div className="new-token" role="status">
              <p>
                <strong>“{made.name}” is ready</strong>
              </p>
              <code className="token-secret">{made.secret}</code>
              <p className="hint">Copy it now: it isn’t shown again, and this page doesn’t keep it.</p>
              <div className="actions">
                <button className="btn" onClick={() => void copyText(made.secret).then((ok) => setNotice(ok ? 'Copied the token.' : "Couldn't copy the token."))}>
                  Copy
                </button>
                <button className="btn primary" onClick={() => setMade(null)}>
                  Done
                </button>
              </div>
            </div>
          )}
          <ul className="rows">
            {o.tokens.map((t) => (
              <li key={t.id} className="sec-row">
                <span className="stack">
                  <span className="name">{t.name}</span>
                  <span className="sub">
                    issued {age(sec(t.createdAt))} · {t.lastUsedAt ? `used ${age(sec(t.lastUsedAt))}` : 'never used'}
                  </span>
                </span>
                <button
                  className="btn ghost small danger quiet-act"
                  onClick={() =>
                    void askConfirm({ title: `Revoke “${t.name}”?`, body: 'Anything still using it is refused from now on. A token can’t be shown again, so a new one has to be made.', confirm: 'Revoke', danger: true }).then(
                      (ok) => ok && void act(() => authApi.removeToken(t.id), `Revoked “${t.name}”.`),
                    )
                  }
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
          <button className="btn" onClick={() => void newToken()}>
            New token…
          </button>
        </section>
      )}

      {/* What isn't set up is a line each here, not a card saying there's none. */}
      <section className="sec-card">
        <h2>Other ways in</h2>
        {o && !o.passkeys.length && (
          <SettingRow name="Passkeys" sub={pk.ok ? 'None yet' : (pk.here ?? pk.why)} />
        )}
        {o && !o.tokens.length && !made && (
          <SettingRow name="API tokens" sub="For scripts and tools that call this host’s API">
            <button className="btn" onClick={() => void newToken()}>
              New token…
            </button>
          </SettingRow>
        )}
        <SettingRow
          name="Master password"
          sub={
            <>
              {o?.password ? 'Set.' : 'Not set.'} For browsers without passkeys; change it on the host with <code>node bin/ah.js auth password</code>
            </>
          }
        />
      </section>
      </>
      )}

      {answered && (
      <>
      <section className="sec-card">
      <h2>Recent activity</h2>
      <ul className="rows audit">
        {(all ? o?.audit.map((a) => ({ a, n: 1 })) : inARow(o?.audit ?? []).slice(0, 3))?.map(({ a, n }, i) => (
          <li key={i} className="sec-row">
            <span className={`stack ${a.event === 'auth.failed' ? 'bad' : ''}`}>
              <span className="name">{eventText(a.event)}</span>
              <span className="sub">{[whose(a), n > 1 && `${n} times`].filter(Boolean).join(' · ')}</span>
            </span>
            <span className="when">{age(sec(Date.parse(a.at)))}</span>
          </li>
        ))}
      </ul>
      {o && !o.audit.length && <p className="hint">Sign-ins, failures and session actions show here.</p>}
      {o && !all && o.audit.length > inARow(o.audit).slice(0, 3).length && (
        <button className="btn ghost audit-all" onClick={() => setAll(true)}>
          Show all {o.audit.length}
        </button>
      )}
      <SettingRow name="Prompt history" sub={<>Recently sent messages, kept on the host. <code>promptHistory: 0</code> in its config keeps none.</>}>
        <button
          className="btn"
          aria-label="Clear prompt history"
          onClick={() =>
            void askConfirm({
              title: 'Delete the saved prompt history?',
              body: 'Recently sent messages kept on this host will be removed.',
              confirm: 'Delete',
              danger: true,
            }).then((ok) => {
              if (ok) void act(() => api.clearPrompts(), 'Prompt history cleared.');
            })
          }
        >
          Clear…
        </button>
      </SettingRow>
      </section>

      <TrustedFolders />
      </>
      )}
    </div>
  );
}

const since = (at: number) => (age(at) === 'now' ? 'just now' : age(at));

/** The folders agents don't ask you about any more on this machine, each to be taken back. */
function TrustedFolders() {
  const [all, setAll] = useState<{ host: string; trusted: TrustedView[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    api
      .trusted()
      .then(setAll)
      .catch((e) => setError(explain(e)));
  useEffect(() => {
    void load();
  }, []);
  const remove = async (t: TrustedView) => {
    const ok = await askConfirm({ title: `Stop trusting ${t.name}?`, body: 'The next time an agent asks about it, you answer. A session that’s running goes on, and an agent that keeps your yes itself may not ask again.', confirm: 'Remove', danger: true });
    if (!ok) return;
    setError(null);
    await api.forgetTrusted(t).catch((e) => setError(explain(e)));
    await load();
  };
  if (!all && !error) return null;
  return (
    <section className="sec-card">
      <h2>Trusted folders</h2>
      {error && <p className="form-error" role="alert">{error}</p>}
      {all && (
        <p className="hint">
          {all.trusted.length ? `When an agent asks about one of these on ${all.host}, ah says yes for you. Other machines keep their own.` : `None on ${all.host}. Say yes when an agent asks whether you trust a folder, and it shows here.`}
        </p>
      )}
      {!!all?.trusted.length && (
        <ul className="rows">
          {all.trusted.map((t) => (
            <li key={`${t.kind} ${t.path}`} className="sec-row">
              <span className="stack">
                <span className="name">
                  {t.name} <span className="dim">{t.kind === 'space' ? 'Space' : 'project'}</span>
                </span>
                <span className="sub">{t.shortPath}{t.away ? ' · not at this path now' : ''}</span>
                <span className="sub">{t.how === 'before' ? `known from earlier work · ${since(t.at)}` : `trusted ${since(t.at)}${t.by ? ` on ${t.by}` : ''}`}</span>
              </span>
              {/* Always shown, also with a pointer: taking back is what this list is for. */}
              <button className="btn ghost small danger" aria-label={`Stop trusting ${t.name}`} onClick={() => void remove(t)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
