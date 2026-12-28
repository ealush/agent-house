import { withCaret } from '../withCaret.ts';
import { useContext, useEffect, useRef, useState } from 'react';
import { HostFeaturesContext, HostPresetsContext } from '../ModelPicker.tsx';
import { SessionActionsContext } from '../PressMenu.tsx';
import { clientOf, noFilesFor } from '../machines.ts';
import { ReviewContext } from '../reviewContext.ts';
import { ConfirmButton } from '../ConfirmButton.tsx';
import { fromFork, shownAt, type Layer, type OwnerSuggestion, type ReviewApi, type Stack } from '../reviewApi.ts';
import { look } from '../agents.ts';
import { SheetBar } from '../sheet.tsx';
import { useAhDialog } from '../dialog.tsx';
import { Markdown } from '../Markdown.tsx';
import { webHref } from '../webHref.ts';
import { GitHubText, type ImageUrl } from './GitHubText.tsx';
import { errorText } from '../errors.ts';
import { MethodSwitch } from './StackMerge.tsx';
import type { Method } from './stackMerge.ts';
import type { HostApi } from '../api.ts';
import { Icon } from '../icons.tsx';
import { clipboardFiles } from '../clipboard.ts';
import { AttachmentTiles } from '../AttachmentTiles.tsx';
import { moveAttachments, uploadAttachments, type Attachment } from '../attachments.tsx';
import { ComposerMic, DictationFoot, DictationHeard, useComposerMic } from '../composerCore.tsx';
import { toast } from '../toast.tsx';

/**
 * Whether what you send also goes on the PR: off until you turn it on, then remembered on this
 * host (each host is its own origin). A post is public and can't be taken back from here.
 */
const POST_KEY = 'ah.review.postToGitHub';
const postDefault = () => {
  try {
    return localStorage.getItem(POST_KEY) === '1';
  } catch {
    return false;
  }
};

const STATUS: Record<string, string> = { waiting: 'needs you', busy: 'working', attention: 'done', idle: 'idle', ended: 'ended; sending resumes it' };

/**
 * What goes to the agent: the findings with their locations, your
 * decisions, and the restack of the layers above, drafted by the host and
 * editable here. It goes through the normal send path: typed in now when the
 * agent is idle, queued when it's working, resumed first when it has ended.
 * The first send binds the stack to that conversation. Or a new agent session
 * starts for it, in a worktree at the layer, and the layer's fixes go there.
 * Fixes always go to an agent session, never to a subscription.
 */
export function DispatchDialog({
  api,
  client,
  stack,
  layer,
  findingIds,
  extra,
  kind,
  method,
  onClose,
  onSent,
}: {
  api: ReviewApi;
  /** This host, for files to go with the message. Without it, nothing can be attached. */
  client?: HostApi;
  stack: Stack;
  layer: Layer;
  findingIds: number[];
  extra: string;
  /** A restack of the layer, or merging the stack up to it (with `method`, which can still be switched here). */
  kind?: 'restack' | 'merge';
  method?: Method;
  onClose: () => void;
  onSent: (outcome: string, to: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [owners, setOwners] = useState<OwnerSuggestion[]>([]);
  const [target, setTarget] = useState<string>(layer.ownerUid ?? stack.owner?.uid ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drafted, setDrafted] = useState('');
  const [how, setHow] = useState<Method | undefined>(method);
  const [stale, setStale] = useState(false);
  const host = useContext(ReviewContext)?.host ?? '';
  const agents = useContext(HostPresetsContext)(host).filter((p) => p.available && !p.hidden && p.command && p.id !== 'shell');
  const fresh = target.startsWith('new:');
  const [files, setFiles] = useState<Attachment[]>([]);
  const uploading = files.some((f) => !f.path);
  // They go to the machine the session you send to is on, whose agent can't read this one's.
  const features = useContext(HostFeaturesContext)(host);
  const to = useContext(SessionActionsContext)?.find(host, target);
  const there = client && clientOf(client, to, features);
  const noFiles = noFilesFor(to, features);
  useEffect(() => {
    if (!there || !files.length) return;
    if (!noFiles) return moveAttachments(there, files, setFiles);
    setFiles([]);
    toast(`Attached files were left out: ${to!.runsOn!.name} can't read them yet`);
  }, [there?.machine, noFiles]);
  const [post, setPost] = useState(postDefault);
  // A merge or a restack isn't a review of the code: nothing for the PR.
  const reviewing = !kind;
  // The session box's dictation (the app's dispatch sheet has its box's): heard by the host's speech subscription when it has one.
  const area = useRef<HTMLTextAreaElement>(null);
  const mic = useComposerMic(
    'message',
    { text, caret: () => area.current?.selectionStart ?? text.length, set: (t, at) => withCaret(area, () => setText(t), at) },
    client ? { client } : undefined,
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const attach = (list: FileList | File[] | null) => {
    if (!there || !list?.length) return;
    if (noFiles) return toast(noFiles);
    void uploadAttachments(there, Array.from(list), setFiles);
  };
  const remember = (on: boolean) => {
    setPost(on);
    try {
      localStorage.setItem(POST_KEY, on ? '1' : '0');
    } catch {}
  };

  useEffect(() => dialog.current?.showModal(), []);

  // A new session gets the draft for one: where it is, how to push, why the stack exists. Edits you made stay.
  const wasFresh = useRef(false);
  useEffect(() => {
    if (loading || kind || fresh === wasFresh.current) return;
    wasFresh.current = fresh;
    if (text !== drafted) return;
    api.dispatchText(stack.id, layer.pr, findingIds, extra, kind, fresh, undefined, layer.current).then((t) => (setText(t.text), setDrafted(t.text)), () => {});
  }, [fresh, loading]);

  useEffect(() => {
    let live = true;
    Promise.all([api.dispatchText(stack.id, layer.pr, findingIds, extra, kind, false, method, layer.current), api.owners(stack.id)])
      .then(([t, o]) => {
        if (!live) return;
        setText(t.text);
        setDrafted(t.text);
        setOwners(o);
        // Only one that has to do with it is picked for you; one that merely works in the repository is yours to choose.
        const its = o[0] && (o[0].origin || (o[0].reason === 'branch' && !fromFork(layer))) ? o[0].uid : '';
        setTarget((cur) => cur || its);
      })
      .catch((e) => live && setError(errorText(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, []);

  // Switching how layers land redrafts the merge message, unless you've edited it.
  const redraft = (m: Method) => {
    setHow(m);
    setStale(text !== drafted && m !== method);
    if (text !== drafted) return;
    api.dispatchText(stack.id, layer.pr, findingIds, extra, kind, false, m, layer.current).then((t) => (setText(t.text), setDrafted(t.text)), () => {});
  };

  const chosen = owners.find((o) => o.uid === target);
  const bound = stack.owner && stack.owner.uid === target;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || !target || uploading) return;
    setBusy(true);
    setError(null);
    try {
      const merge = kind === 'merge' ? { kind: 'merge' as const } : {};
      const extras = { ...shownAt(layer.current), ...merge, ...(reviewing && post ? { postToGitHub: true } : {}), ...(files.length ? { attachments: files.map((f) => f.path!) } : {}) };
      const out = await api.dispatch(stack.id, layer.pr, fresh ? { findingIds, text, newSession: { preset: target.slice(4) }, ...extras } : { findingIds, text, targetUid: target, ...extras });
      onSent(out.outcome, fresh ? `a new ${look(target.slice(4)).name} session` : (chosen?.title ?? stack.owner?.title ?? 'the agent'));
      // Sent either way; GitHub saying no is its own news.
      if (out.github?.error) toast(`Not on GitHub: ${out.github.error}`);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const label = layer.role || `#${layer.pr}`;
  return (
    <dialog ref={dialog} className="dialog wide send-to review-dispatch" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <form onSubmit={submit}>
        <header className="ns-head">
          <h2>{kind === 'merge' ? `Ask the agent to merge ${layer.pr === stack.layers.filter((l) => l.state === 'open').at(-1)?.pr ? 'the stack' : `up to ${label}`}` : kind === 'restack' ? `Restack ${label}` : findingIds.length ? `Send ${findingIds.length} finding${findingIds.length > 1 ? 's' : ''} for ${label}` : `Send to the agent on ${label}`}</h2>
        </header>
        <p className="hint">
          {kind === 'merge'
            ? `Drafted from the merge order, the heads you reviewed and how each layer lands. Edit it as you like. When the agent finishes, ah checks that ${label} merged.`
            : fromFork(layer)
              ? 'Drafted from your findings and decisions. It comes from a fork, so the agent looks at its code without checking it out, and pushes nothing: it says what it would change.'
              : 'Drafted from your findings, decisions and the layers above. Edit it as you like. When the agent finishes and pushes, the layer comes back for a re-review.'}
        </p>
        <label className="field">
          <span>Session</span>
          <select aria-label="Session to send to" value={target} onChange={(e) => setTarget(e.target.value)} disabled={loading}>
            {!owners.length && !agents.length && <option value="">No agent works in {stack.repo.split('/')[1]} — start one first</option>}
            {!target && !loading && (owners.length > 0 || agents.length > 0) && <option value="">Choose a session</option>}
            {owners.length > 0 && (
              <optgroup label="Sessions">
                {owners.map((o) => (
                  <option key={o.uid} value={o.uid}>
                    {o.title} · {look(o.agent).name} · {o.origin ? 'the review was opened from it' : o.reason === 'branch' ? `on ${o.branch}` : 'in this repository'} · {STATUS[o.status] ?? o.status}
                  </option>
                ))}
              </optgroup>
            )}
            {agents.length > 0 && (
              <optgroup label="Start a new session">
                {agents.map((p) => (
                  <option key={p.id} value={`new:${p.id}`}>
                    New {look(p.id).name} session, in a worktree {fromFork(layer) ? 'of your own trunk' : `at ${layer.headRef}`}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        {fresh ? (
          <p className="hint">It starts in a new worktree {fromFork(layer) ? "in your own code, not the fork's," : "at this layer's head"} and gets this message first. {label}'s fixes go to it from then on.</p>
        ) : (
          !bound && target && <p className="hint">Sending binds this stack to that conversation; later findings go there too, even after it resumes.</p>
        )}
        {kind === 'merge' && how && !loading && <MethodSwitch methods={stack.methods} method={how} onChange={redraft} />}
        {stale && <p className="hint">You've edited the message, so it wasn't redrafted; say how to merge in it.</p>}
        {loading ? (
          <p className="hint">Drafting…</p>
        ) : (
          <div className="field review-composer">
            <label htmlFor="review-message">Message</label>
            <div
              className={`review-composer-box ${mic.listening ? 'listening' : ''}`}
              onDragOver={(e) => client && e.dataTransfer.types.includes('Files') && e.preventDefault()}
              onDrop={(e) => {
                if (!client || !e.dataTransfer.files.length) return;
                e.preventDefault();
                attach(e.dataTransfer.files);
              }}
            >
              <AttachmentTiles files={files} onRemove={(id) => setFiles((l) => l.filter((f) => f.id !== id))} />
              <textarea
                ref={area}
                id="review-message"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onPaste={(e) => {
                  const pasted = client ? clipboardFiles(e.clipboardData) : [];
                  if (!pasted.length) return;
                  e.preventDefault();
                  attach(pasted);
                }}
                rows={12}
                className="mono-ish"
              />
              <div className="review-composer-tools">
                {client && (
                  <>
                    <button type="button" className="icon-btn" title="Attach files (uploaded to the host; the agent gets them, GitHub doesn't)" aria-label="Attach files" onClick={() => fileInput.current?.click()}>
                      <Icon name="attach" />
                    </button>
                    <input
                      ref={fileInput}
                      type="file"
                      multiple
                      hidden
                      onChange={(e) => {
                        attach(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </>
                )}
                {!mic.listening && <ComposerMic mic={mic} />}
                <span className="grow" />
                {reviewing && (
                  <label className="review-post" title="One comment review on the PR, at the head you reviewed: each finding on its line, the rest and your own words in its body">
                    <input type="checkbox" checked={post} onChange={(e) => remember(e.target.checked)} />
                    <span>Also post on GitHub</span>
                  </label>
                )}
              </div>
              <DictationHeard heard={mic.heard} />
              {mic.listening && <DictationFoot mic={mic} />}
            </div>
          </div>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <ConfirmButton type="submit" className="btn primary" disabled={busy || loading || uploading || !text.trim() || !target || mic.listening || mic.writing}>
            {busy ? (fresh ? 'Starting…' : 'Sending…') : uploading ? 'Attaching…' : `${fresh ? 'Start and send' : 'Send'}${reviewing && post ? ' and post on GitHub' : ''}`}
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}

/** The stack's plan, to read where you review. */
export function PlanDialog({ path, text, image, onClose }: { path: string | null; text: string | null; image: ImageUrl; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="dialog wide review-plan" aria-label="Plan" {...dialogProps}>
      <SheetBar onClose={dismiss} title="Plan" />
      {/* A form, like every dialog, for its padding and layout; it has nothing to submit. */}
      <form method="dialog" onSubmit={(e) => (e.preventDefault(), dismiss())}>
        <header className="ns-head">
          <h2>{path ? path.split('/').pop() : "The first PR's description"}</h2>
        </header>
        {/* A plan file is yours; without one it's the first PR's description, as GitHub shows it. */}
        <div className="plan-text">{!text ? <p className="hint">The plan couldn't be read.</p> : path ? <Markdown text={text} resolveHref={webHref} /> : <GitHubText text={text.replace(/^\(No plan file; this is the root PR's description\.\)\n/, '')} image={image} />}</div>
        <div className="actions">
          <button type="submit" className="btn">
            Close
          </button>
        </div>
      </form>
    </dialog>
  );
}
