// The in-app questions (ask.tsx) that only pages opened later ask: in a file of their own, they aren't in the page's first load.
import { copyText } from './selection.ts';
import { toast } from './toast.tsx';
import { push, showError } from './ask.tsx';

/**
 * A session that didn't start, said where you are once the window it was asked in has gone. With the message
 * it was to have, when that's nowhere else: there until it's taken or closed.
 */
export function sayNotStarted(why: string, words = '', title = "Couldn't start the session", copied = true) {
  if (!words) return void showError(why, title);
  const copy = () => void copyText(words).then((ok) => (ok ? toast('Copied its message') : sayNotStarted(why, words, title, false)));
  toast({ text: title, detail: copied ? why : `Couldn't copy it. ${why}`, tone: 'error', stays: true, action: { label: 'Copy its message', run: copy } });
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
