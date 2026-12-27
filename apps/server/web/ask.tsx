import type { editQueued } from './editQueued.ts';
import { useEffect, useId, useRef, useState } from 'react';
import { ConfirmButton } from './ConfirmButton.tsx';
import type { HostApi } from './api.ts';
import { errorText } from './errors.ts';
import { useAhDialog } from './dialog.tsx';
import { copyText } from './selection.ts';
import { toast, toastsShown } from './toast.tsx';
import { unsent } from './unsent.ts';
import { settleDrafts } from './useDraftSync.ts';

// In-app stand-in for alert, confirm, and prompt. One dialog at a time,
// drawn with the same chrome as the other dialogs.

type Kind = 'alert' | 'confirm' | 'prompt';

type Task = {
  id: number;
  kind: Kind;
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
  /** A choice beside the question, off until ticked. */
  also?: string;
  label?: string;
  placeholder?: string;
  initial?: string;
  save?: (text: string) => Promise<unknown>;
  failed?: string;
  resolve: (value: string | boolean | null, also: boolean) => void;
};

let nextId = 1;
let listen: ((task: Task) => void) | null = null;
const waiting: Task[] = [];

function push(task: Omit<Task, 'id'>) {
  const full = { ...task, id: nextId++ };
  if (listen) listen(full);
  else waiting.push(full);
}

/** A message with a single OK. Escape and the backdrop dismiss it too. */
export function showNotice(title: string, body?: string) {
  return new Promise<void>((resolve) => {
    push({
      kind: 'alert',
      title,
      body,
      confirmLabel: 'OK',
      cancelLabel: 'OK',
      danger: false,
      resolve: () => resolve(),
    });
  });
}

/** A reason longer than this is behind the toast's Details, in a notice. */
const LONG = 160;

/**
 * An error from a failed request, as the app shows one: an error toast that doesn't stop you
 * (toast.tsx), the title saying what failed and the reason under it. A long reason (a command's
 * output) is a Details away, in a notice. With no toast region on the page, a notice.
 */
export function showError(error: unknown, title = "Couldn't do that"): Promise<void> {
  if (!toastsShown()) return showNotice(title, errorText(error));
  errorToast(error, title);
  return Promise.resolve();
}

/**
 * A session that didn't start, said where you are once the window it was asked in has gone. With the message
 * it was to have, when that's nowhere else: there until it's taken or closed.
 */
export function sayNotStarted(why: string, words = '', title = "Couldn't start the session", copied = true) {
  if (!words) return void showError(why, title);
  const copy = () => void copyText(words).then((ok) => (ok ? toast('Copied its message') : sayNotStarted(why, words, title, false)));
  toast({ text: title, detail: copied ? why : `Couldn't copy it. ${why}`, tone: 'error', stays: true, action: { label: 'Copy its message', run: copy } });
}

/** Something needs a part of the page that's gone, and loading the page again just now didn't bring it (newBuild.ts). */
export function showMissing(title: string) {
  toast({ text: title, detail: 'A part of this page is missing. Reload the page and try again.', tone: 'error', action: { label: 'Reload', run: () => void reloadAsked() } });
}

/** Reload, pressed: the message box is kept first, and what only this page has isn't lost without a word. */
async function reloadAsked() {
  const kept = await settleDrafts();
  if ((kept && !unsent()) || (await askConfirm({ title: 'Reload anyway?', body: "What you've written may not be saved yet.", confirm: 'Reload anyway', cancel: 'Keep writing' }))) location.reload();
}

/** Returns the toast id so an explicit retry can dismiss its own error. */
export function errorToast(error: unknown, title: string): number {
  const reason = errorText(error);
  const long = reason.length > LONG || reason.includes('\n');
  return toast({ text: title, detail: long ? undefined : reason, tone: 'error', action: long ? { label: 'Details', run: () => void showNotice(title, reason) } : undefined });
}

/** Whether the last thing pressed was a key. */
let byKey = false;
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', () => (byKey = true), true);
  window.addEventListener('pointerdown', () => (byKey = false), true);
}

/** Whether a host can put back what it just deleted; a queued message from version 2. */
export const canUndoDelete = (features: Record<string, number> | undefined, version = 1) => (features?.undoDelete ?? 0) >= version;

/**
 * Says what was just deleted, with six seconds to undo it. The host has deleted it already: a page
 * closed meanwhile leaves it deleted. `restore` asks the host for it back, as it was. Only for a host
 * that can (`canUndoDelete`): against an older one a delete says nothing, as it always did.
 */
export function offerUndo(text: string, restore: () => Promise<unknown>): number {
  return toast({ text, focusUndo: byKey, undo: () => void restore().catch((e) => showError(e, "Couldn't put it back")) });
}

const leftQueue = () => toast({ text: 'It had already left the queue, so the agent may have it' });

/** Takes a queued message out to edit it, into its box. False, and said, when it had left the queue. */
export async function takeQueued(...edit: Parameters<typeof editQueued>): Promise<boolean> {
  const out = await (await import('./editQueued.ts')).editQueued(...edit);
  if (!out) leftQueue();
  return out;
}

/**
 * Takes one message out of the queue, with the same Undo. Whether anything was said: an older host
 * says nothing of what it did, and can't put it back. One that had left the queue by then isn't
 * called removed. `after`: the list as it is once it's back.
 */
export async function removeQueued(client: HostApi, undoes: boolean, uid: string, id: string, after: () => unknown): Promise<boolean> {
  const { removed } = await client.clearQueue(uid, id);
  // The session's own machine can be older than the host that passes it on.
  if (!undoes || removed === undefined) return false;
  if (removed) offerUndo('Message removed', () => client.restoreQueued(uid, id).then(after));
  else leftQueue();
  return true;
}

export function askConfirm(opts: { title: string; body?: string; confirm?: string; cancel?: string; danger?: boolean }) {
  return new Promise<boolean>((resolve) => {
    push({
      kind: 'confirm',
      title: opts.title,
      body: opts.body,
      confirmLabel: opts.confirm ?? 'OK',
      cancelLabel: opts.cancel ?? 'Cancel',
      danger: !!opts.danger,
      resolve: (value) => resolve(value === true),
    });
  });
}

/** The same question with a choice beside it (a checkbox, off): null if cancelled, else whether it was ticked. */
export function askConfirmAlso(opts: { title: string; body?: string; confirm: string; danger?: boolean; also: string }) {
  return new Promise<{ also: boolean } | null>((resolve) => {
    push({ kind: 'confirm', title: opts.title, body: opts.body, confirmLabel: opts.confirm, cancelLabel: 'Cancel', danger: !!opts.danger, also: opts.also, resolve: (value, also) => resolve(value === true ? { also } : null) });
  });
}

/**
 * Returns the trimmed text, or null if cancelled. Empty input cannot be submitted.
 *
 * What the words are for goes in `save`: the dialog runs it and closes once it's done. When it
 * fails the dialog stays, with the words and `failed` ("Couldn't rename it") and why, so nobody
 * types them twice. Closed while it was still saving, a failure is told as any other.
 */
export function askText(opts: { title: string; body?: string; label?: string; placeholder?: string; value?: string; confirm?: string; save: (text: string) => Promise<unknown>; failed: string }) {
  return new Promise<string | null>((resolve) => {
    push({
      kind: 'prompt',
      title: opts.title,
      body: opts.body,
      label: opts.label,
      placeholder: opts.placeholder,
      initial: opts.value ?? '',
      confirmLabel: opts.confirm ?? 'OK',
      cancelLabel: 'Cancel',
      danger: false,
      save: opts.save,
      failed: opts.failed,
      resolve: (value) => resolve(typeof value === 'string' ? value : null),
    });
  });
}

export function AskHost() {
  const [queue, setQueue] = useState<Task[]>([]);
  useEffect(() => {
    listen = (task) => setQueue((q) => [...q, task]);
    if (waiting.length) setQueue((q) => [...waiting.splice(0, waiting.length), ...q]);
    return () => {
      listen = null;
    };
  }, []);
  const current = queue[0];
  if (!current) return null;
  return <AskDialog key={current.id} task={current} onDone={() => setQueue((q) => q.slice(1))} />;
}

function AskDialog({ task, onDone }: { task: Task; onDone: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const settled = useRef(false);
  const titleId = useId();
  const bodyId = useId();
  const [value, setValue] = useState(task.initial ?? '');
  const [also, setAlso] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const dismissValue = task.kind === 'confirm' ? false : null;

  const cancel = useRef<HTMLButtonElement>(null);
  // Escape and the backdrop dismiss it (a press that began there: not a selection dragged out of the field).
  const dialog = useAhDialog(ref, () => finish(dismissValue));
  useEffect(() => {
    ref.current?.showModal();
    // A destructive confirm starts on Cancel, said outright rather than left to the dialog's
    // own pick (its first control, wherever the buttons sit): Enter right away never destroys
    // anything. ⌘/Ctrl+Enter still confirms (ConfirmButton).
    if (task.danger) cancel.current?.focus();
  }, []);

  function finish(result: string | boolean | null) {
    if (settled.current) return;
    settled.current = true;
    task.resolve(result, also);
    if (ref.current?.open) ref.current.close();
    onDone();
  }

  async function accept() {
    if (task.kind === 'prompt') {
      const name = value.trim();
      if (!name || saving) return;
      setSaving(true);
      setUnsaved(null);
      try {
        await task.save?.(name);
        finish(name);
      } catch (e) {
        if (settled.current) return void showError(e, task.failed);
        setUnsaved(`${task.failed}: ${errorText(e)}`);
        setSaving(false);
        field.current?.focus();
      }
      return;
    }
    finish(task.kind === 'confirm' ? true : null);
  }

  return (
    <dialog
      ref={ref}
      className="dialog ask"
      aria-labelledby={titleId}
      aria-describedby={task.body ? bodyId : undefined}
      {...dialog.props}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void accept();
        }}
      >
        <h2 id={titleId}>{task.title}</h2>
        {task.body && (
          <p id={bodyId} className="ask-body">
            {task.body}
          </p>
        )}
        {task.also && (
          <label className="check">
            <input type="checkbox" checked={also} onChange={(e) => setAlso(e.target.checked)} />
            <span>{task.also}</span>
          </label>
        )}
        {task.kind === 'prompt' && (
          <label className="field">
            {task.label && <span>{task.label}</span>}
            <input
              ref={field}
              autoFocus
              value={value}
              placeholder={task.placeholder}
              aria-label={task.label ?? task.title}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        )}
        {unsaved && <p className="form-error" role="alert">{unsaved}</p>}
        <div className="actions">
          {task.kind !== 'alert' && (
            <button type="button" ref={cancel} className="btn ghost" onClick={() => finish(dismissValue)}>
              {task.cancelLabel}
            </button>
          )}
          <ConfirmButton
            type="submit"
            className={`btn ${task.danger ? 'danger-solid' : 'primary'}`}
            autoFocus={task.kind !== 'prompt' && !task.danger}
            disabled={task.kind === 'prompt' && (saving || !value.trim())}
          >
            {task.confirmLabel}
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}

/**
 * Send Now's 409 `agent_gone` (errors.md: "Offer Resume"): its agent exited, its shell is left, the
 * message stays queued. Offers to start the agent again on its conversation (the host's
 * `resumeInPlace`); what's queued goes in once it's back. True when it was that refusal.
 */
export async function offerResume(error: unknown, resume: () => Promise<unknown>): Promise<boolean> {
  if ((error as { code?: string | null })?.code !== 'agent_gone') return false;
  const ok = await askConfirm({
    title: "Its agent isn't running",
    body: 'It exited, and left its shell in the window. Start it again on this conversation? What you queued goes in once it’s back.',
    confirm: 'Resume',
    cancel: 'Not now',
  });
  if (ok) await resume().catch((e) => showError(e, "Couldn't resume it"));
  return true;
}
