import { withCaret } from './withCaret.ts';
import { radioGridMove } from './rove.ts';
import { bareProject } from './projectPath.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ConfirmButton } from './ConfirmButton.tsx';
import { Icon } from './icons.tsx';
import { startedHere } from './sessionOrder.ts';
import { ApiError, onHost, type DirState, type FsListing, type HostApi, type Preset, type SendResult, type SetupView, type SpaceView, type State, type Supervision, type Win } from './api.ts';
import { spaceOwner } from './spacePortal.ts';
import { chiefsInSpace } from './spaceWins.ts';
import type { HostSpaces } from './spaces.ts';
import { attachedSpaceFor, spaceToSend } from './spaceProjects.ts';
import { canonicalProjectPath } from './inboxProject.ts';
import { HOST_FILES, MACHINE_GONE, PICK_MACHINE, cantStart, machinesOf, noFilesFor, worksFor } from './machines.ts';
import { Presses, type Press, folderOn, lastPlace, machineOfFolder, onMachine, startMachine, type LastPlace } from './newPlace.ts';
import { showError } from './ask.tsx';
import { sayNotStarted } from './askMore.ts';
import { toast } from './toast.tsx';
import { look } from './agents.ts';
import { useAgentLine } from './agentLine.ts';
import { frontAgents } from './frontAgents.ts';
import { useKeepChosen } from './heldList.ts';
import { AgentLogo } from './logos.tsx';
import { Popover, effortName, type Pick } from './ModelPicker.tsx';
import { EffortPicker, ModelPicker } from './pickerPages.tsx';
import { catalogOf, effectiveModel, effortsFor } from './presets.ts';
import { fitting } from './presetFitting.ts';
import { SetupPage } from './SetupPage.tsx';
import { setupCalls } from './setupCalls.ts';
import { setupAsks, setupUnread, setupValue } from './setupWords.ts';
import { useAfter, useStood } from './sighted.tsx';
import { Sheet, SheetBar } from './sheet.tsx';
import { anchorFor } from './anchor.ts';
import { createPortal } from 'react-dom';
import { useAhDialog } from './dialog.tsx';
import { errorText } from './errors.ts';
import { refusalOf } from './refusal.ts';
import { AttachmentTiles } from './AttachmentTiles.tsx';
import { attachmentChips, follow, loseChip, moveAttachments, namesIn, uploadAttachments, uploadedAttachments, uploadOf, watchUploads, withAttachments, withoutFile, withoutLost, type Attachment } from './attachments.tsx';
import { addOutgoing, failSend, forBox, landed, removeOutgoing, sendAgain, updateOutgoing } from './outbox.ts';
import { leaveDraft } from './useDraftSync.ts';
import { MentionLayer, type Chip } from './MentionLayer.tsx';
import { shownText } from './noteText.ts';
import { aimed, fromLine } from './sendTo.ts';
import { removeMention } from './mentions.ts';
import { uploadToken } from './uploads.ts';
import { ComposerMic, pasteFiles, useCompletion, useCompletionPicker, useComposerMic } from './composerCore.tsx';
import { useSuggestions } from './Suggest.tsx';
import { find } from './suggestions.ts';
import { SuggestList } from './SuggestList.tsx';
import { useFileDrop } from './useFileDrop.ts';
import { alsoUnsent } from './unsent.ts';
import { OtherWords } from './OtherWords.tsx';
import { useWordsVersion } from './useKeptWords.ts';
import { dropOther, dropWords, keepOther, keepWords, onCleared, othersOf, wordsOf, type Words } from './words.ts';
import { useStill } from './still.ts';

type Props = {
  /** Online machines; starting "here or there" is the same code path (F4). */
  hosts: string[];
  initialHost: string;
  hostState: (host: string) => State | null;
  clientFor: (host: string) => HostApi;
  /** Prefill the directory, e.g. from the currently selected window. */
  initialCwd: string;
  /** First message, sent once the session is up. Send to… fills this in. */
  initialPrompt?: string;
  /** Preselect an agent (Continue in…). */
  initialPreset?: string;
  /** The joined host the folder is on, when it's known (its Checkouts). */
  initialMachine?: string;
  /** Opened for that folder, not only near it: one chosen here before doesn't take its place. */
  placed?: boolean;
  /** Optional Space context (chiefs available in this Space for default supervision). */
  spaceContext?: { name: string; host: string; chiefs: Win[] } | null;
  /** Each host's Spaces as the page has them already: what's drawn first is right, before they're asked for again. */
  spaces?: HostSpaces[];
  onClose: () => void;
  /** `here`: this New session is still open. Started and left, it takes nobody to it. */
  onCreated: (host: string, id: string, uid: string, here: boolean) => void;
  /** Opened again, with what it was opened with: closed with changes, over a message left here. */
  onAgain?: () => void;
  /** Queue flash for that first message. */
  onSent?: (r: SendResult) => void;
};

const NEW_SESSION = '\u0000new';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * New session as it was left: closed to go and
 * read another session, it opens again as it was, its words and files (an upload still
 * under way lands in it, open or not) and what was chosen. Kept until it starts a session.
 * The files are on `host` only.
 */
/** A start that didn't go, or that nobody could tell of: why, and what else it asked, under the id it was asked by. The host starts that id once. */
type Again = { why: string; unsure: boolean; presses: Presses; space: string; supervision: string; folder?: Chosen['folder'] };
type Kept = { host: string; prompt: string; files: Attachment[]; chosen?: Chosen; again?: Again; /** Start was pressed for it and hasn't been answered: that press. The next New session is another one, not this again. */ sent?: string; /** And what a page that opens after this one is told of that press. */ asking?: Again };
type Folder = { machine: string; cwd: string };
type Chosen = {
  agent?: string;
  /** Its model, effort and permissions, if you picked any of them. */
  launch?: { mode: string } & Pick;
  resume: boolean;
  args: string;
  /** Where it starts, if you picked that or it was opened for it: otherwise it follows the session you're in. */
  folder?: Folder & { origin: Folder; hub: (Folder & { here: string }) | null };
  worktree: boolean | null;
  label: string;
  session: string;
  newSession: string;
};
/** 'given': opened with words of its own (a note's, Send to…) over a message left here, which stays set aside meanwhile. */
type DraftKey = 'session' | 'given';
const kept = new Map<DraftKey, Kept>();
/** Which record on this device is that one's. */
const idOf = (key: DraftKey) => (key === 'given' ? key : '');
/**
 * The same on this device (words.ts), so a page that closes doesn't take it: its words, what was chosen, and the files
 * that are on the host. Under its press once Start is pressed: the next New session's words don't go over it, unanswered.
 */
function keepNew(k: Kept, key: DraftKey) {
  const id = k.sent ?? idOf(key);
  const r = record(k);
  if (r.text.trim()) keepWords({ kind: 'new', base: '', uid: '', id, ...r });
  else dropWords('new', '', '', id);
}
type Left = { host: string; prompt?: string; chosen?: Chosen; files: Array<{ name: string; image: boolean; path: string; token?: string; on?: string }>; again?: Omit<Again, 'presses' | 'unsure'> & { presses: Press[] } };
/** A press that may have gone through is kept with its id and what it asked: Start is that one again, on the next page too. */
function record(k: Kept) {
  const made = k.files.filter((f) => f.path);
  const lost = k.files.filter((f) => !f.path).map((f) => f.token ?? f.name);
  const unsure = k.asking ?? (k.again?.unsure ? k.again : undefined);
  const again = unsure && { why: unsure.why, space: unsure.space, supervision: unsure.supervision, presses: unsure.presses.unanswered() };
  const chosen = k.chosen && unsure?.folder ? { ...k.chosen, folder: unsure.folder } : k.chosen;
  const data: Left = { host: k.host, prompt: k.prompt, chosen, files: made.map(({ name, image, path, token, on }) => ({ name, image, path: path!, token, on })), ...(again ? { again } : {}) };
  return { text: withAttachments(made, k.prompt), data, ...(lost.length ? { lost } : {}) };
}
/** It was on its way when its page went, or may have started. */
const wasStarted = (w: Words) => !!(w.data as Left | undefined)?.again;
/** What a page that closed left of it. */
function leftNew(clientFor: (host: string) => HostApi): Kept | undefined {
  const w = wordsOf('new', '', '');
  return w && asKept(w, clientFor);
}
function asKept(w: Words, clientFor: (host: string) => HostApi): Kept | undefined {
  const d = w.data as Left | undefined;
  if (!d) return undefined;
  const files = d.files.flatMap((f) => uploadedAttachments([f], clientFor(d.host), f.on));
  return { host: d.host, chosen: d.chosen, files, prompt: withoutLost(d.prompt ?? w.text, w.lost), ...(d.again ? { again: { ...d.again, unsure: true, presses: Presses.of(d.again.presses) } } : {}) };
}
onCleared(() => kept.clear());
alsoUnsent(() => [...kept.values()].some((k) => !!k.prompt.trim()), 'page');
/** A message left here, for the next New session opened without words of its own. */
const leftOne = (clientFor: (host: string) => HostApi) => {
  const draft = kept.get('session') ?? leftNew(clientFor);
  return !!draft && (!!draft.prompt.trim() || draft.files.length > 0);
};
/** A 'given' one closed with changes, coming back by its notice. */
let comingBack: Kept | undefined;
/** The open screen's files, told of an upload that finished into its draft. */
const showing = new Map<DraftKey, (files: Attachment[], refused?: Attachment) => void>();
function editKept(key: DraftKey, host: string, edit: (files: Attachment[]) => Attachment[], refused?: number) {
  const draft = kept.get(key);
  // An upload that finishes after the host changed has nowhere to go.
  if (!draft || draft.host !== host) return;
  const files = edit(draft.files);
  const gone = refused === undefined ? undefined : draft.files.find((f) => f.id === refused);
  kept.set(key, { ...draft, files, prompt: withoutFile(gone, draft.prompt)?.text ?? draft.prompt });
  showing.get(key)?.(files, gone);
}

/**
 * A new session's first message, sent once the session is open (the app sends it from the session's
 * own box): a bubble in its conversation while its files upload and it goes, asked again under its id
 * if the answer is lost. One that can't go comes back to the session's box (`leaveDraft`), and waits on
 * the host as its draft: never lost.
 */
async function sendFirst(client: HostApi, uid: string, words: string, files: Attachment[], named: boolean, on: string, onSent?: (r: SendResult) => void) {
  const waitFor = files.filter((f) => !f.path);
  let text = waitFor.length ? words : withAttachments(files, words);
  const id = addOutgoing(uid, text, 'sending', undefined, { base: client.base, named, on, lost: waitFor.map((f) => f.token ?? f.name), text: withAttachments(files.filter((f) => f.path), words) });
  // Asked for now, in the task that took the list: an upload landing later still answers its own promise.
  const uploads = waitFor.map((f) => uploadOf(f.id) ?? Promise.reject(new Error(`${f.name} didn't upload`)));
  const stopWatching = waitFor.length ? watchUploads(waitFor.map((f) => f.id), (upload) => updateOutgoing(id, { upload, uploads: waitFor.length })) : () => {};
  const back = (e: unknown, made: Attachment[]) => {
    // No answer: it may have arrived. It stands as not sent, under its id, its words in the box if that's empty.
    if (named && !(e instanceof ApiError) && made === files) {
      forBox.add(id);
      failSend(client.base, uid, { id, text, named, maybe: true, on, refusal: refusalOf(e) });
      removeOutgoing([id]);
      return showError(e, 'Session started. The first message did not send.');
    }
    const message = withAttachments(made, words);
    // The box takes it, open now or later: here and on the host, for another device or after a reload.
    if (!leaveDraft(client, uid, message) && window.dispatchEvent(new CustomEvent('ah:unsent', { cancelable: true, detail: { uid, text: message } }))) keepOther({ kind: 'draft', base: client.base, uid, text: message });
    removeOutgoing([id]);
    showError(e, 'Session started. The first message did not send.');
  };
  let at = Date.now();
  if (waitFor.length) {
    const landedPaths = await Promise.allSettled(uploads);
    stopWatching();
    const made = files.map((f) => {
      const i = waitFor.indexOf(f);
      const r = i < 0 ? null : landedPaths[i];
      return r?.status === 'fulfilled' ? { ...f, path: r.value } : f;
    });
    const failed = landedPaths.find((r) => r.status === 'rejected');
    if (failed) return back(failed.reason, made.filter((f) => f.path));
    text = withAttachments(made, words);
    files = made;
    at = Date.now();
    updateOutgoing(id, { text, upload: undefined });
  }
  try {
    let result: SendResult | null = null;
    try {
      result = await client.send(uid, text, true, named ? id : undefined);
    } catch (e) {
      // No answer isn't no (Composer's submit): asked again under its id, or looked for where it lands.
      if (e instanceof ApiError) throw e;
      if (named) result = await sendAgain(client, uid, text, id);
      else {
        const there = await landed(client, uid, { text, at });
        if (there) return updateOutgoing(id, { state: there, confirmedAt: Date.now() });
      }
      if (!result) throw e;
    }
    updateOutgoing(id, { state: result.outcome === 'queued' ? 'queued' : 'sent', confirmedAt: Date.now() });
    onSent?.(result);
  } catch (e) {
    back(e, files);
  }
}

/** Why the typed path can't be used; a new folder gets its own row instead. */
const DIR_PROBLEM: Partial<Record<DirState, string>> = {
  file: 'That’s a file, not a folder.',
  missing: 'No such folder. A new one goes inside a folder that exists.',
  outside: 'ah creates folders only inside the browsable folders (files.roots in the config).',
};

/** The settings sheet: one setting's own choices, or the rare ones together. */
type Page = 'more' | 'model' | 'effort' | 'mode' | 'space' | 'supervision' | 'setup';

type Remembered = { mode?: string; model?: string; effort?: string; /** Only when it's off: in a project you've trusted, ah answers an agent's folder-trust question unless you said not to. */ trust?: false };
const memKey = (preset: string) => `ah.launch.${preset}`;
function remembered(preset: string): Remembered {
  try {
    return JSON.parse(localStorage.getItem(memKey(preset)) ?? '{}');
  } catch {
    return {};
  }
}

export { lastCwd } from './lastCwd.ts';
/** A session's own setup, in this file as it opens the same page: so the first screen has neither (Session.tsx). */
export { Setup } from './SetupHead.tsx';

/** The project of the most recently active session, if any has one. */
export function newestProject(windows: Array<{ activity: number; projectPath?: string | null }>): string | null {
  const w = [...windows].filter((x) => x.projectPath).sort((a, b) => b.activity - a.activity)[0];
  return w?.projectPath ? canonicalProjectPath(w.projectPath) : null;
}

/** A folder as typed or listed, without its trailing slashes, for comparing two of them. */
/** What the host is asked about a folder and its setup: no answer by then is none for now, and holds nothing up. One that still comes is taken. */
const ANSWERS_MS = 5000;
const inTime = <T,>(answer: Promise<T>): Promise<T> => Promise.race([answer, new Promise<never>((_, late) => setTimeout(() => late(new Error('no answer')), ANSWERS_MS))]);

const trimmedPath = (p: string) => p.trim().replace(/\/+$/, '');

/** Whether each folder asked about here is a repository a worktree can be made of, by host, machine and path: drawn at once the next time. */
const trees = new Map<string, boolean>();
/** The machines, by host and machine, where a session starts in the folder itself unless it's told otherwise (`checkouts.autoIsolate` off). */
const shares = new Set<string>();
/** And how a new checkout of it is set up, as it was last said. */
const setups = new Map<string, SetupView>();
/** An older machine that can't say, or one that won't for that folder: an answer, and nothing to ask again for. */
const saysSo = (e: unknown) => e instanceof ApiError && ([400, 404, 501].includes(e.status) || e.code === 'outside_roots');

/** How many agents get a button of their own; the rest wait in the menu beside them. */
const FRONT = 3;
const USE_KEY = 'ah.agentUse';

/** Sessions started per agent from this device. */
function launches(): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(USE_KEY) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function countLaunch(id: string) {
  try {
    const use = launches();
    localStorage.setItem(USE_KEY, JSON.stringify({ ...use, [id]: (use[id] ?? 0) + 1 }));
  } catch {
    // private mode: the order just doesn't learn
  }
}

export function NewDialog(props: Props) {
  // One that was being started, taken from the line over the box: the whole form is that one's.
  const [taken, take] = useState(0);
  const its = taken ? { initialPrompt: '', initialPreset: undefined, initialMachine: undefined, placed: false, spaceContext: null } : {};
  return <NewForm key={taken} {...props} {...its} onTake={() => take((n) => n + 1)} />;
}
function NewForm({ hosts, initialHost, hostState, clientFor, initialCwd, initialPrompt = '', initialPreset, initialMachine, placed = false, spaceContext = null, spaces = [], onClose, onAgain, onCreated, onSent, onTake }: Props & { onTake: () => void }) {
  const [draftKey] = useState<DraftKey>(() => (initialPrompt && leftOne(clientFor) ? 'given' : 'session'));
  // Opened again with nothing of its own to say (a note's words): as it was left, on the host its files are on.
  const [left] = useState(() => {
    const again = comingBack;
    comingBack = undefined;
    // One Start was pressed for is that press's: this is another New session.
    const last = kept.get(draftKey);
    const here = last?.sent ? undefined : last;
    const draft = initialPrompt ? again : here?.prompt.trim() || here?.files.length ? here : (leftNew(clientFor) ?? here);
    return draft && hosts.includes(draft.host) ? draft : undefined;
  });
  const [host, setHost] = useState(left?.host ?? initialHost);
  const was = left?.chosen;
  const state = hostState(host) ?? hostState(hosts[0])!;
  const client = clientFor(host);
  // The machines joined to this page's own ah (HSE-7), and which one it starts on: '' is the host
  // itself. None joined: no choice, and nothing below differs.
  const home = hosts.find((h) => clientFor(h).base === '') ?? hosts[0];
  const homeClient = clientFor(home);
  const machines = machinesOf(hostState(home), PICK_MACHINE);
  const hub = machines.find((m) => m.kind === 'local');
  // Opened for a folder (a project's own +), that's the folder; and a machine that left is no choice.
  const [wasIn] = useState(() => (placed || (was?.folder?.machine && !machines.some((m) => m.id === was.folder!.machine)) ? undefined : was?.folder));
  const [machine, setMachine] = useState(wasIn?.machine ?? '');
  const on = machine ? machines.find((m) => m.id === machine) : undefined;
  // Its folders are that machine's. Everything else is asked of the ah it joined.
  const there = useMemo(() => (machine ? onMachine(client, machine) : client), [client, machine]);
  const where = `${host}/${machine}`;
  // What's installed there, less what Settings → Agents keeps out of the way.
  const listed = machine && !on ? [] : catalogOf(state, on).filter((p) => p.available && !p.hidden);
  // Shell or agent first; then which agent: the most used have buttons, the rest a menu.
  const [use] = useState(launches);
  // Those running as this opened: a button doesn't move under a finger as sessions come and go.
  const running = useMemo(() => state.windows.map((w) => w.agent), [host]);
  // What you used last; on a device that has never started anything, an agent (the most used
  // here, or one running on the host), since agents are what ah is for. Shell is one tap away.
  const [presetId, setPresetId] = useState(() => initialPreset ?? was?.agent ?? localStorage.getItem('ah.lastPreset') ?? frontAgents(listed.filter((p) => p.command), running, use, FRONT)[0]?.id ?? listed[0]?.id ?? 'shell');
  const presets = useKeepChosen(listed, presetId, where);
  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const shellPreset = presets.find((p) => !p.command);
  const agents = presets.filter((p) => p.command);
  const front = frontAgents(agents, running, use, FRONT);
  const rest = agents.filter((a) => !front.includes(a));
  const [lastAgent, setLastAgent] = useState(() => (preset?.command ? preset.id : (localStorage.getItem('ah.lastAgent') ?? front[0]?.id)));
  const pickAgent = (id: string) => {
    setPresetId(id);
    setLastAgent(id);
  };
  // Nothing to go on (no focused session, nothing started from this device): the project of
  // the session that was active last, rather than the home folder.
  const [cwd, setCwd] = useState(() => wasIn?.cwd ?? (initialCwd === '~' ? (newestProject(state.windows) ?? '~') : canonicalProjectPath(initialCwd)));
  // The folder as it was last chosen, and where: what another machine's folder is worked out from.
  const origin = useRef(wasIn?.origin ?? { machine: '', cwd });
  // You chose the machine or the folder: nothing here changes either again by itself.
  const touched = useRef(!!wasIn);
  const turn = useRef(0);
  const [settling, setSettling] = useState(machines.length > 0 && !wasIn);
  // Why it isn't starting on the machine used last.
  const [why, setWhy] = useState<string | null>(null);
  // This ah's folder for the project, while the one shown is another machine's: its Space goes by it.
  const [hubFolder, setHubFolder] = useState<{ machine: string; cwd: string; here: string } | null>(wasIn?.hub ?? null);
  const roots = (id: string) => machines.find((m) => m.id === id)?.roots ?? [];
  const hubId = hub?.id ?? '';
  /** Goes to `id` (the hub's own, or a joined one's), in the project's folder there, unless something newer took over. */
  async function settleOn(id: string, last: LastPlace, current: () => boolean) {
    const to = id === hubId ? '' : id;
    const from = { machine: origin.current.machine || hubId, cwd: origin.current.cwd };
    const next = await folderOn(id, from, last.folders, to ? onMachine(homeClient, id) : homeClient, roots(id));
    if (!current()) return;
    setMachine(to);
    setCwd(next);
    setHubFolder(to ? { machine: to, cwd: next, here: from.machine === hubId ? from.cwd : (last.folders[hubId] ?? next) } : null);
  }
  // Opens on the machine you last started a session on for this project.
  const joined = machines.length > 0;
  useEffect(() => {
    if (!joined || host !== home || touched.current) return setSettling(false);
    let live = true;
    const mine = turn.current;
    const current = () => live && turn.current === mine && !touched.current;
    void (async () => {
      if (initialMachine && machines.some((m) => m.id === initialMachine && m.kind !== 'local')) {
        origin.current = { machine: initialMachine, cwd };
        setMachine(initialMachine);
        return;
      }
      const last = await lastPlace(homeClient, cwd).catch((): LastPlace => ({ last: null, folders: {} }));
      if (!current()) return;
      const known = machineOfFolder(cwd, state.windows, state.history);
      // A folder only ever used on that machine, though no session there is listed any more.
      const only = last.last && last.last !== hubId && last.folders[last.last] === cwd && last.folders[hubId] !== cwd ? last.last : null;
      origin.current = { machine: known ?? only ?? '', cwd };
      const to = startMachine({ last: last.last, from: origin.current.machine || hubId, machines, agent: initialPreset, name: (id) => state.presets.find((p) => p.id === id)?.name ?? id });
      setWhy(to.why);
      // Files already attached are on this ah; one too old to send them on keeps the session with them.
      const stuck = () => to.machine !== hubId && filesNow.current.length > 0 && (state.features?.multiHostExecution ?? 0) < HOST_FILES;
      if (!stuck() && (to.machine !== hubId || origin.current.machine)) await settleOn(to.machine, last, () => current() && !stuck());
      if (!current() || !stuck()) return;
      setWhy(`${machines.find((m) => m.id === to.machine)?.name ?? 'That machine'} can't read attached files yet`);
      if (origin.current.machine) await settleOn(hubId, last, current);
    })().finally(() => live && turn.current === mine && setSettling(false));
    return () => {
      live = false;
    };
  }, [joined]);
  /** A folder you chose (or typed), where the form is now. */
  function pickFolder(next: string) {
    touched.current = true;
    turn.current++;
    origin.current = { machine, cwd: next };
    setSettling(false);
    setWhy(null);
    setHubFolder(null);
    setCwd(next);
  }
  // Until the Space is picked here, it follows the folder (spaces 3: the Space its project is attached to).
  const again = useRef(left?.again);
  const [spaceTouched, setSpaceTouched] = useState(!!spaceContext || !!again.current);
  const [spaceList, setSpaceList] = useState<SpaceView[]>(() => spaces.find((l) => l.host === host)?.list.spaces ?? []);
  const virtualSpaces = spaceList.filter((s) => s.kind === 'space').map((s) => s.name);
  const supportsSpaces2 = (state.features?.spaces ?? 0) >= 2;
  // spaces 3: a Space is only one made by hand, and a folder's project may be attached to one.
  const spaced = (state.features?.spaces ?? 0) >= 3;
  const [selectedSpace, setSelectedSpaceRaw] = useState<string>(() => spaceContext?.name ?? again.current?.space ?? ((spaced && attachedSpaceFor(spaceList, cwd, state.home)) || ''));
  useEffect(() => {
    if (!supportsSpaces2) {
      setSpaceList([]);
      return;
    }
    let live = true;
    client
      .spaces()
      .then((res) => {
        if (live) setSpaceList(res.spaces);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [client, supportsSpaces2]);
  const folderSpace = spaced ? attachedSpaceFor(spaceList, machine && hubFolder?.machine === machine && hubFolder.cwd === cwd ? hubFolder.here : cwd, state.home) : null;
  useEffect(() => {
    if (spaced && !spaceTouched) setSelectedSpaceRaw(folderSpace ?? '');
  }, [spaced, spaceTouched, folderSpace]);
  /** Picks the Space; on a spaces 3 host, a folder outside it moves to its first project (else its own folder). */
  const setSelectedSpace = (name: string) => {
    setSpaceTouched(true);
    setSelectedSpaceRaw(name);
    // A Space's projects are folders of this ah's.
    if (!spaced || !name || machine) return;
    const sp = spaceList.find((s) => s.name === name);
    if (!sp || attachedSpaceFor([sp], cwd, state.home) === name) return;
    const next = sp.projects?.[0] ?? sp.path;
    if (next) pickFolder(next);
  };
  const [label, setLabel] = useState(was?.label ?? '');
  // Where it goes unless you say otherwise: the default isn't there until something started in it.
  const [usualSession] = useState(state.sessions.includes(state.defaultSession) ? state.defaultSession : (state.sessions[0] ?? NEW_SESSION));
  const [session, setSession] = useState(was && (was.session === NEW_SESSION || state.sessions.includes(was.session)) ? was.session : usualSession);
  const [newSession, setNewSession] = useState(was?.newSession ?? (state.sessions.length ? '' : state.defaultSession));
  // What was chosen for the agent goes with the agent.
  const its = was && was.agent === preset?.id ? was : undefined;
  const [resume, setResume] = useState(its?.resume ?? false);
  // The worktree switch: null until touched, then what was chosen. Untouched, a host with
  // Checkouts isolates a coding agent in a repository by itself (CHK-1); an older host doesn't.
  const [worktreeTouched, setWorktree] = useState<boolean | null>(was?.worktree ?? null);
  /** The other way to start, when the host refused this one: in a checkout of its own, or in the folder itself. */
  const [instead, setInstead] = useState<'own' | 'here' | null>(null);
  // A dangerous mode is picked each time: never as it was left.
  const [mode, setMode] = useState(() => (its?.launch && !preset?.modes?.find((m) => m.id === its.launch!.mode)?.dangerous ? its.launch.mode : 'default'));
  const [pick, setPick] = useState<Pick>({ model: its?.launch?.model, effort: its?.launch?.effort });
  // You picked one of those here, on this agent; and what of it the machine you then picked doesn't have.
  const chose = useRef(!!its?.launch);
  const [lacks, setLacks] = useState<{ on: string; agent: string; what: string[] } | null>(null);
  const choosing = () => {
    chose.current = true;
    setLacks(null);
  };
  // Whose it will be. '' = as it comes: the Space's Chief's (its host gives it every session there, SPC-6), or
  // nobody's; 'chief' = a Chief of Staff itself; '<chiefUid>' = that one of the Space's Chiefs, asked for.
  const [supAsked, setSupAsked] = useState<string>(() => again.current?.supervision ?? (spaceContext?.chiefs.length === 1 ? spaceContext.chiefs[0].uid : ''));
  // (A host's own list doesn't say it's that host's: only the page's, of all of them, does.)
  const chiefs = selectedSpace ? chiefsInSpace(state.windows.filter((w) => w.supervision?.role === 'chief').map((w) => ({ ...w, host })), selectedSpace, host, spaced) : [];
  const owner = (state.features?.spaceChief ?? 0) > 0 ? spaceOwner(chiefs) : null;
  // The Space changed, or that Chief ended: what was asked for there is no answer here.
  const supChoice = supAsked === 'chief' || chiefs.some((c) => c.uid === supAsked) ? supAsked : '';
  // A prompt that carries uploads already (a note's, "Start a Session from This"): each a tile
  // and a chip where it is, as if attached here.
  const [initial] = useState(() => shownText(initialPrompt, new Map()));
  // Handed on from a session (Send to…): only its own ah knows it by its link, any other by its name.
  const [from] = useState(() => {
    const link = initialPrompt.split('\n', 1)[0]!;
    const it = hostState(initialHost)?.windows.find((w) => link === fromLine('', w.uid));
    return it && { link, name: fromLine(it.title, null) };
  });
  const [prompt, setPrompt] = useState(left?.prompt ?? initial.text);
  // Files for the first message: uploading to the machine it will run on now, before the session exists.
  // They follow it to another machine of the House; a peer lets them go.
  const [files, setFiles] = useState<Attachment[]>(() => left?.files ?? uploadedAttachments(initial.uploads, client));
  const filesNow = useRef(files);
  filesNow.current = files;
  const filesFollow = worksFor({ runsOn: on }, state.features, HOST_FILES);
  const noFiles = noFilesFor({ runsOn: on }, state.features);
  useEffect(() => {
    if (settling || !filesFollow) return;
    moveAttachments(onHost(client, machine), filesNow.current, (edit, refused) => editKept(draftKey, host, edit, refused));
  }, [settling, filesFollow, host, machine]);
  const started = useRef(false);
  const sent = useRef<string | null>(null);
  const asking = useRef<Again | undefined>(undefined);
  const stillOpen = useRef(true);
  useEffect(() => {
    stillOpen.current = true;
    return () => {
      stillOpen.current = false;
      // It doesn't take the place of the one set aside. Started, its press still counts on it (submitWith).
      const draft = kept.get('given');
      if (draftKey !== 'given' || !draft || sent.current) return;
      kept.delete(draftKey);
      dropWords('new', '', '', idOf(draftKey));
      if (draft.prompt !== initial.text || draft.files.length !== initial.uploads.length)
        toast({ text: 'Message closed', ms: 10_000, action: { label: 'Open', run: () => ((comingBack = draft), onAgain?.()) } });
    };
  }, []);
  useEffect(() => {
    const show = (files: Attachment[], refused?: Attachment) => {
      if (promptArea.current) loseChip(refused, promptArea.current, setPrompt);
      setFiles(files);
    };
    showing.set(draftKey, show);
    return () => {
      if (showing.get(draftKey) === show) showing.delete(draftKey);
    };
  }, [draftKey]);
  const fileInput = useRef<HTMLInputElement>(null);
  const promptArea = useRef<HTMLTextAreaElement>(null);
  // The first message's box is a composer too (composerCore.tsx, New session's role): @ completes
  // the files of the folder it will run in, and it can be dictated into.
  const [promptCaret, setPromptCaret] = useState(0);
  const syncPromptCaret = () => setPromptCaret(promptArea.current?.selectionStart ?? 0);
  const [extraArgs, setExtraArgs] = useState(its?.args ?? '');
  // What's here is what opening it again finds, until it starts a session.
  useEffect(() => {
    if (started.current) return;
    const folder = (touched.current || placed) && !settling ? { machine, cwd, origin: { ...origin.current }, hub: hubFolder } : undefined;
    const launch = chose.current ? { mode, ...pick } : undefined;
    const now: Kept = { host, prompt, files, chosen: { agent: preset?.id, launch, resume, args: extraArgs, folder, worktree: worktreeTouched, label, session, newSession }, ...(sent.current ? { sent: sent.current, asking: asking.current } : {}), ...(again.current ? { again: { ...again.current, space: selectedSpace, supervision: supAsked } } : {}) };
    kept.set(draftKey, now);
    keepNew(now, draftKey);
  }, [draftKey, host, prompt, files, preset?.id, mode, pick, resume, extraArgs, settling, machine, cwd, hubFolder, worktreeTouched, label, session, newSession, selectedSpace, supAsked]);
  const words = useWordsVersion();
  const others = othersOf('new', '', '');
  // A closed window's, found after this was drawn: in the box while there's nothing in it.
  useEffect(() => {
    if (started.current || draftKey === 'given' || prompt.trim() || files.length) return;
    const late = leftNew(clientFor);
    if (!late?.prompt.trim() && !late?.files.length) return;
    if (late.again && hosts.includes(late.host)) return putIn(late);
    setPrompt(late.prompt);
    if (late.host === host) setFiles(late.files);
  }, [words]);
  /** The form as that one was left. */
  function putIn(k: Kept) {
    if (draftKey === 'given') {
      const set = kept.get('session') ?? leftNew(clientFor);
      if (set && !set.sent) keepOther({ kind: 'new', base: '', uid: '', ...record(set) });
      kept.delete(draftKey);
      dropWords('new', '', '', idOf(draftKey));
    }
    kept.set('session', k);
    keepNew(k, 'session');
    onTake();
  }
  /** Words kept beside the box put in it, and what was there kept in their place. */
  function takeOther(o: Words) {
    const now = kept.get(draftKey);
    if (now) keepOther({ kind: 'new', base: '', uid: '', ...record(now) });
    dropOther(o);
    const whole = wasStarted(o) ? asKept(o, clientFor) : undefined;
    if (whole && hosts.includes(whole.host)) return putIn(whole);
    const back = shownText(o.text, new Map());
    setPrompt(back.text);
    setFiles(uploadedAttachments(back.uploads, client));
  }
  const [page, setPage] = useState<Page | null>(null);
  const [anchor, setAnchor] = useState<React.CSSProperties | undefined>(undefined);
  const [browsing, setBrowsing] = useState(false);
  const [projects, setProjects] = useState<string[]>([]);
  // What the typed path is, for the host it was asked of; `root` is where new projects go.
  const [place, setPlace] = useState<{ host: string; cwd: string; state: DirState; git?: boolean; hasHead?: boolean } | null>(null);
  // The folder it couldn't say anything of. `failed`: it couldn't look just now, which isn't an answer.
  const [unsaid, setUnsaid] = useState<{ key: string; failed: boolean } | null>(null);
  const [lookTry, setLookTry] = useState(0);
  const lookAgain = () => setLookTry((n) => n + 1);
  /** What's on its way already, for a press that waits for it too. */
  const looking = useRef<{ key: string; answer: ReturnType<HostApi['dir']> }>(undefined);
  const [root, setRoot] = useState<string | null>(null);
  const [gitInit, setGitInit] = useState(() => localStorage.getItem('ah.newGit') !== '0');
  const [outside, setOutside] = useState(false);
  const presses = useRef(left?.again?.presses ?? new Presses());
  const cwdInput = useRef<HTMLInputElement>(null);
  const caretToEnd = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(left?.again?.why ?? null);
  const screenRef = useRef<HTMLElement>(null);
  const { dismiss } = useAhDialog<HTMLElement>(screenRef, onClose);

  // Until then it's nobody's: an Enter in between was the message's underneath.
  useLayoutEffect(() => {
    const on = document.activeElement;
    if (on instanceof HTMLElement && on.closest('.session-body')) on.blur();
  }, []);
  // A screen is no dialog, so nothing moves the keyboard into it: start on the agent
  // chosen, where the arrows pick another (and never on the page underneath). Once.
  // No agent to choose (none installed): the Project field, or with a finger, where a
  // field would raise the on-screen keyboard, the screen itself, so Tab starts inside it.
  // Already inside it by the time the frame comes (in its message box, say): leave the
  // keyboard there, or what is typed next goes nowhere.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const box = screenRef.current;
      if (box && document.activeElement instanceof Node && box.contains(document.activeElement)) return;
      const finger = document.documentElement.hasAttribute('data-touch');
      const to = box?.querySelector<HTMLElement>('[data-autofocus]') ?? (finger ? null : cwdInput.current) ?? box;
      to?.focus({ preventScroll: true });
      // Its folder is a suggestion, selected as a Mac dialog's field is: typing replaces it.
      if (to === cwdInput.current) cwdInput.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, []);
  // Before it's painted: opened by an answer, an effect that waits would miss an Escape pressed right away.
  useLayoutEffect(() => {
    // A screen has no dialog to catch Escape, and focus may be anywhere: listen
    // on the window, after anything open inside it (a picker) had its turn. A dialog
    // over it (New Space, the palette) has its own Escape, and leaves this page be.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  useEffect(() => {
    let live = true;
    there.projects().then(
      (list) => live && setProjects(list),
      () => live && setProjects([]),
    );
    setRoot(null);
    return () => {
      live = false;
    };
  }, [there]);
  // A bare name that is one of the chips' projects ("acme-web") means that project, not
  // a folder of that name in the home directory: check and start there, chip lit.
  const path = bareProject(cwd, projects) ?? cwd;
  useEffect(() => {
    if (settling) return;
    let live = true;
    let t: ReturnType<typeof setTimeout>;
    const took = (d: Awaited<ReturnType<typeof there.dir>>) => {
      if (!live) return;
      clearTimeout(t);
      setOutside(false);
      setUnsaid(null);
      trees.set(`${where}|${path}`, !!d.git && d.hasHead !== false);
      shares[d.isolates === false ? 'add' : 'delete'](where);
      setPlace({ host: where, cwd: path, state: d.state, git: d.git, hasHead: d.hasHead });
      setRoot(d.root);
    };
    const check = () => {
      const asked = there.dir(path);
      looking.current = { key: `${where}|${path}`, answer: inTime(asked) };
      looking.current.answer
        .then(took)
        .catch((e) => {
          if (!live) return;
          asked.then(took, () => {});
          setPlace(null); // an older peer can't say
          const failed = !saysSo(e);
          setUnsaid({ key: `${where}|${path}`, failed });
          setOutside((e as { code?: string } | null)?.code === 'outside_roots');
          // Until its host is back.
          if (!failed) return;
          t = setTimeout(lookAgain, 5000);
          window.addEventListener('online', lookAgain);
        });
    };
    t = setTimeout(check, place ? 150 : 0);
    return () => {
      live = false;
      clearTimeout(t);
      window.removeEventListener('online', lookAgain);
    };
  }, [there, path, settling, lookTry]);

  // Per-agent memory of the last launch choices. A dangerous mode is never restored.
  const launching = useRef(its ? `${host}/${preset?.id}` : '');
  useEffect(() => {
    const now = `${host}/${preset?.id}`;
    if (!preset || launching.current === now) return;
    launching.current = now;
    chose.current = false;
    setExtraArgs('');
    setResume(false);
  }, [host, preset?.id]);
  // Each machine's agent has its own models and modes: what you chose goes along where it's there too,
  // and what isn't is said. The same when they change under the form (its CLI was updated).
  const offered = preset ? JSON.stringify([preset.modes, preset.models, preset.effort]) : '';
  useEffect(() => {
    if (!preset) return;
    const yours = chose.current;
    const { choice, lacks } = fitting(preset, yours ? { mode, ...pick } : remembered(preset.id), on ? state.presets.find((p) => p.id === preset.id) : undefined);
    setMode(choice.mode && (yours || !preset.modes?.find((m) => m.id === choice.mode)?.dangerous) ? choice.mode : 'default');
    setPick({ model: choice.model, effort: choice.effort });
    setLacks(yours && lacks.length ? { on: machine, agent: preset.name, what: lacks } : null);
  }, [host, machine, preset?.id, offered]);

  const modes = preset?.modes ?? [];
  const models = preset?.models ?? [];
  const isShell = preset?.id === 'shell' || !preset?.command;
  // On unless you turned it off for this agent, here on this device: kept as you press it, started or not.
  const [trusting, setTrusting] = useState<Record<string, boolean>>({});
  const trusts = !!preset && (trusting[preset.id] ?? remembered(preset.id).trust !== false);
  const asksTrust = !isShell && !!preset?.trust;
  const trustRow = useRef<HTMLLabelElement>(null);
  useStill(trustRow);
  function trustFolder(on: boolean) {
    if (!preset) return;
    setTrusting((now) => ({ ...now, [preset.id]: on }));
    const { trust: _, ...its } = remembered(preset.id);
    try {
      localStorage.setItem(memKey(preset.id), JSON.stringify(on ? its : { ...its, trust: false }));
    } catch {
      // private mode: it holds while this is open
    }
  }
  const activeMode = modes.find((m) => m.id === mode);
  const chosen = preset ? effectiveModel(preset, pick.model) : undefined;
  const levels = preset ? effortsFor(preset, chosen) : [];
  const recent = projects.slice(0, 6);
  // Shown: the last answer for this host, kept while the next check is in flight so nothing flickers.
  // Acted on: only an answer for exactly what is typed.
  const shown = place?.host === where ? place.state : null;
  const known = place?.host === where && place.cwd === path ? place.state : null;
  const supportsCheckouts = (state.features?.checkouts ?? 0) >= 1;
  const isolates = supportsCheckouts && !shares.has(where);
  const worktree = worktreeTouched ?? isolates;
  // The main checkout is shared: say who's already writing in it before adding another.
  const here = trimmedPath(path);
  const itsWindows = state.windows.filter((w) => (w.runsOn?.id ?? '') === machine);
  const writersHere = itsWindows.filter((w) => w.agent && w.agent !== 'shell' && trimmedPath(w.cwd) === here).length;
  // Whether a worktree can be made of it: the host's answer, the last one while the next is on its way. Before its first,
  // or while it can't look: what it said the last time, or a session at work on a branch there; else nobody knows yet.
  const wasRepo = trees.get(`${where}|${path}`) ?? (itsWindows.some((w) => w.branch && trimmedPath(w.projectPath) === here) || undefined);
  const isRepo = place?.host === where ? !!place.git && place.hasHead !== false : unsaid?.key !== `${where}|${path}` ? wasRepo : unsaid.failed && wasRepo === true;
  const isNew = shown === 'new';
  const trimmed = path.trim().replace(/\/+$/, '');
  const newName = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  const newParent = trimmed.slice(0, trimmed.lastIndexOf('/')) || '/';
  const naming = !!root && cwd === `${root.replace(/\/$/, '')}/`;

  function newFolder() {
    if (!root) return;
    caretToEnd.current = true;
    pickFolder(`${root.replace(/\/$/, '')}/`);
  }
  // After the prefill lands, before the next keystroke: focus with the caret after the slash.
  useLayoutEffect(() => {
    const input = cwdInput.current;
    if (!caretToEnd.current || !input) return;
    caretToEnd.current = false;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [cwd]);

  function attach(picked: FileList | File[] | null) {
    const list = picked ? [...picked] : [];
    if (!list.length || isShell) return;
    if (noFiles) return toast(noFiles);
    const at = host;
    // Into the draft, which this screen shows while it's open (`editKept`).
    void uploadAttachments(onHost(clientFor(at), machine), list, (edit, refused) => editKept(draftKey, at, edit, refused), placeFiles);
  }

  // What's attached is a chip where it was put, as in a session's box: its path goes there.
  follow(files, prompt);
  const chips: Chip[] = isShell ? [] : attachmentChips(files, prompt);
  const completion = useCompletion(isShell ? 'shell' : 'new-session', prompt, promptCaret);
  const suggestions = useSuggestions(find, there, '', completion.trigger, cwd && cwd !== '~' ? cwd : undefined);
  const picker = useCompletionPicker(completion, suggestions, (item, t) => {
    const at = t.start + item.value.length;
    setPrompt(prompt.slice(0, t.start) + item.value + prompt.slice(t.end));
    setPromptCaret(at);
    requestAnimationFrame(() => {
      promptArea.current?.focus();
      promptArea.current?.setSelectionRange(at, at);
    });
  });
  const mic = useComposerMic(
    isShell ? 'shell' : 'new-session',
    { text: prompt, caret: () => promptArea.current?.selectionStart ?? prompt.length, set: (t, at) => withCaret(promptArea, () => setPrompt(t), at) },
    { client, voice: state.features?.voice ?? 0 },
  );
  /** Files just attached: each its token, put in the prompt where the caret is. */
  function placeFiles(added: Attachment[]) {
    const taken = namesIn(filesNow.current, promptArea.current?.value ?? '');
    for (const f of added) f.token = uploadToken(f.name, taken);
    const tokens = added.map((f) => `@${f.token}`).join(' ');
    const at = promptArea.current?.selectionStart;
    setPrompt((t) => {
      const i = Math.min(at ?? t.length, t.length);
      const pad = i > 0 && !/\s/.test(t[i - 1]) ? ' ' : '';
      placedCaret.current = i + pad.length + tokens.length + 1;
      return `${t.slice(0, i)}${pad}${tokens}${t[i] === ' ' ? '' : ' '}${t.slice(i)}`;
    });
  }
  // The caret after the tokens, in the commit that put them there: a frame later it could land on
  // what came since (text selected to be typed over, collapsed to after the tokens: typed after them).
  const placedCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const caret = placedCaret.current;
    if (caret === null) return;
    placedCaret.current = null;
    promptArea.current?.setSelectionRange(caret, caret);
  }, [prompt]);
  /** A file taken off: its chip goes with it. */
  function removeFile(id: number) {
    const file = files.find((f) => f.id === id);
    const chip = file && attachmentChips([file], prompt)[0];
    if (chip) setTextAt(removeMention(prompt, chip));
    setFiles((l) => l.filter((f) => f.id !== id));
  }
  function setTextAt(next: { text: string; caret: number }) {
    setPrompt(next.text);
    requestAnimationFrame(() => {
      promptArea.current?.focus();
      promptArea.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  /** Another ah (a peer), or a machine joined to this one ('' is the ah itself). */
  function choosePlace(h: string, id: string) {
    if (h === host && id === machine) return;
    const mine = ++turn.current;
    if (origin.current.machine === machine) origin.current.cwd = path;
    touched.current = true;
    setWhy(null);
    if (h !== host) {
      // A folder only another machine has says nothing to a peer.
      if (machine && !origin.current.machine) setCwd(origin.current.cwd);
      setHubFolder(null);
      chooseHost(h);
      if (!id) {
        setMachine('');
        setSettling(false);
        return;
      }
    } else if (id && (state.features?.multiHostExecution ?? 0) < HOST_FILES) letFilesGo(`Attached files were left out: ${machines.find((m) => m.id === id)?.name ?? 'that machine'} can't read them yet`);
    setMachine(id);
    setSettling(true);
    const current = () => turn.current === mine;
    void lastPlace(homeClient, origin.current.cwd)
      .catch((): LastPlace => ({ last: null, folders: {} }))
      .then((last) => (current() ? settleOn(id || hubId, last, current) : undefined))
      .finally(() => current() && setSettling(false));
  }

  function letFilesGo(said: string) {
    if (files.length) {
      // Their chips go with them, from the last so each place still holds.
      setPrompt(attachmentChips(files, prompt).sort((a, b) => b.start - a.start).reduce((t, chip) => removeMention(t, chip).text, prompt));
      setFiles([]);
      toast(said);
    }
  }

  function chooseHost(h: string) {
    if (h === host) return;
    letFilesGo('Attach the files again: they went to the other machine');
    if (from) setPrompt((words) => aimed(words, host === initialHost ? from.link : from.name, h === initialHost ? from.link : from.name));
    setHost(h);
  }

  const fileDrop = useFileDrop(attach, !isShell);

  async function submitWith(forceWorktree?: boolean) {
    if (!preset) return;
    setBusy(true);
    setError(null);
    setInstead(null);
    // From here it's this press's, whatever else is written into the draft meanwhile (an upload that finishes).
    const press = crypto.randomUUID();
    sent.current = press;
    const asLeft = kept.get(draftKey);
    if (asLeft) {
      kept.set(draftKey, { ...asLeft, sent: press });
      dropWords('new', '', '', idOf(draftKey));
      keepNew({ ...asLeft, sent: press }, draftKey);
    }
    const mineNow = () => {
      const now = kept.get(draftKey);
      return now?.sent === press ? now : undefined;
    };
    /** Closed, one that was opened over a message left here has nowhere to come back to. */
    const over = () => draftKey === 'given' && !stillOpen.current;
    /** It's a draft again. */
    const back = (draft: Kept | undefined) => {
      sent.current = null;
      asking.current = undefined;
      if (over()) {
        if (mineNow()) kept.delete(draftKey);
      } else if (draft) {
        const again = { ...draft, sent: undefined, asking: undefined };
        kept.set(draftKey, again);
        keepNew(again, draftKey);
      }
      // Another has been begun since, or it was over one left here: beside that one's words, on this device until they're taken.
      if (asLeft && (over() || !draft)) keepOther({ kind: 'new', base: '', uid: '', ...record({ ...asLeft, again: again.current }) });
      dropWords('new', '', '', press);
    };
    /** Closed by now: said where you are, with its words when they're kept nowhere else. */
    const say = (why: string, keptHere: boolean) => {
      if (!stillOpen.current) sayNotStarted(why, keptHere ? '' : withAttachments((asLeft?.files ?? []).filter((f) => f.path), prompt.trim()));
    };
    try {
      // Pressed Start before the path was checked: if it means a new folder, say so first.
      let dirState = known;
      /** Whether a worktree can be made of it, as far as the host has said. */
      let forks = known === null ? null : offersTree;
      if (!dirState) {
        // Nor does the press that goes on without an answer wait for one for good.
        const d = await inTime(there.dir(path)).catch(() => null);
        dirState = d?.state ?? null;
        forks = d && !!d.git && d.hasHead !== false;
        if (dirState) setPlace({ host: where, cwd: path, state: dirState, git: d?.git, hasHead: d?.hasHead });
        if (dirState === 'new') {
          const own = mineNow();
          back(own);
          say(`There’s no folder ${path} yet. New session asks before it makes one.`, !!own && !over());
          setBusy(false);
          return;
        }
      }
      const create = dirState === 'new';
      localStorage.setItem('ah.lastPreset', preset.id);
      if (preset.command) {
        localStorage.setItem('ah.lastAgent', preset.id);
        countLaunch(preset.id);
      }
      localStorage.setItem(`ah.lastCwd.${host}`, path);
      if (create) localStorage.setItem('ah.newGit', gitInit ? '1' : '0');
      localStorage.setItem(memKey(preset.id), JSON.stringify({ mode, model: pick.model, effort: pick.effort, ...(trusts ? {} : { trust: false }) }));
      // Only send what differs from the harness's own defaults: fewer flags, same result.
      const model = pick.model && pick.model !== preset.defaultModel ? pick.model : undefined;
      const eff = pick.effort && (pick.effort !== preset.defaultEffort || model) ? pick.effort : undefined;
      // Untouched on a Checkouts host, or chosen in another folder and not offered in this one: the host
      // decides (a repository, a coding agent). Otherwise the switch.
      const worktreeChoice =
        forceWorktree !== undefined
          ? forceWorktree
          : create || isShell || resume
            ? false
            : supportsCheckouts && (worktreeTouched === null || (worktreeTouched && forks === false))
              ? undefined
              : worktree;
      const explicitSpace = selectedSpace.trim() || undefined;
      const supervision: Supervision | undefined =
        isShell
          ? undefined // A shell is nobody's.
          : supChoice === 'chief'
            ? { role: 'chief', ...(explicitSpace ? { space: explicitSpace } : {}) }
            : supChoice
              ? { role: 'worker', managedBy: supChoice, muteAlerts: true }
              : undefined;
      const asked = {
        preset: preset.id,
        cwd: canonicalProjectPath(path),
        ...(create ? { create: true, git: gitInit } : {}),
        label,
        // Another machine's tmux sessions are its own: the one it starts in by itself.
        session: machine ? '' : session === NEW_SESSION ? newSession : session,
        ...(worktreeChoice !== undefined ? { worktree: worktreeChoice } : {}),
        resume: resume && !!preset.resume,
        ...(mode !== 'default' ? { mode } : {}),
        ...(model ? { model } : {}),
        ...(eff ? { effort: eff } : {}),
        ...(extraArgs.trim() ? { extraArgs: extraArgs.trim() } : {}),
        ...(asksTrust && trusts ? { trust: true } : {}),
        // A folder elsewhere is in no Space by itself: the one shown is said.
        ...(spaced && !machine
          ? (() => {
              const send = spaceToSend(selectedSpace.trim(), attachedSpaceFor(spaceList, path, state.home));
              return send !== undefined ? { space: send } : {};
            })()
          : explicitSpace
            ? { space: explicitSpace }
            : {}),
        ...(supervision ? { supervision } : {}),
        ...(machine ? { placement: { hostId: machine } } : {}),
      };
      // Its message isn't among them: the host is sent that once the session is there, as it reads by then.
      const chosen = [host, machine, path, preset.id, label, session, newSession, resume, mode, model, eff, extraArgs.trim(), trusts, gitInit, worktreeTouched, forceWorktree, selectedSpace.trim(), supChoice];
      const ask = () => {
        const body = presses.current.press(chosen, asked);
        // On this device before it goes: a page that opens after this one asks for the same session, not another.
        const folder = { machine, cwd, origin: { ...origin.current }, hub: hubFolder };
        asking.current = { why: 'The page closed before this was answered. It may have started: look for it in the list first.', unsure: true, presses: presses.current, space: selectedSpace, supervision: supAsked, folder };
        const own = mineNow();
        if (own) kept.set(draftKey, { ...own, asking: asking.current });
        const now = own ?? asLeft;
        if (now) keepNew({ ...now, sent: press, asking: asking.current }, draftKey);
        return client.create(body);
      };
      let out = await ask();
      // What an unanswered press started has ended since, says the host: these words are for a new one.
      // It started, so a list that can't be read is no failure: then it's that one.
      const listed = presses.current.repeated ? await client.state().catch(() => null) : null;
      if (listed?.history.some((h) => h.kind === 'ended' && h.ref === out.uid)) {
        presses.current.over();
        out = await ask();
      }
      const { id, uid } = out;
      // Started: the session opens now, as the app's does, and the next New session opens empty. The
      // first message follows it there (sendFirst), its files as they were at Start: those still
      // uploading go once they're up.
      // Another New session opened since has a draft of its own.
      const files = isShell ? [] : (mineNow()?.files ?? filesNow.current);
      const words = prompt.trim();
      started.current = true;
      if (mineNow()) kept.delete(draftKey);
      startedHere(uid);
      onCreated(host, id, uid, stillOpen.current);
      if (words || files.length) void sendFirst(client, uid, words, files, (state.features?.sendId ?? 0) > 0, machine, onSent);
      // Its message has a place of its own by now.
      dropWords('new', '', '', press);
    } catch (err) {
      const maybe = presses.current.failed(err);
      const { unsure } = presses.current;
      const why = `${errorText(err)}${unsure ? ` ${maybe ? 'It' : 'The one before'} may have started: look for it in the list first.` : ''}`;
      again.current = { why, unsure, presses: presses.current, space: selectedSpace, supervision: supAsked };
      // Back in the form, open or not. Something else begun there since keeps its place, and its words go with what's said.
      const now = kept.get(draftKey);
      const own = mineNow();
      const free = !over() && (!!own || !now || (!showing.has(draftKey) && !now.prompt.trim() && !now.files.length));
      const mine = own ?? asLeft;
      // In the folder it was sent for, wherever it's opened again from.
      if (unsure) touched.current = true;
      const folder = { machine, cwd, origin: { ...origin.current }, hub: hubFolder };
      back(free && mine ? { ...mine, ...(mine.chosen ? { chosen: { ...mine.chosen, folder } } : {}), again: again.current } : undefined);
      say(why, free);
      setError(why);
      const code = (err as { code?: string } | null)?.code;
      setInstead(code === 'checkout_owned' ? 'own' : code === 'git_unanswered' ? 'here' : null);
      setBusy(false);
    }
  }

  // What the first message said, shown in place while the session starts (the app's "Starting X…").
  const [starting, setStarting] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!stood.takes()) return;
    if (stopped === 'known') setStoppedAt(null);
    setStarting(prompt.trim());
    if (await pastSetup()) await submitWith();
  }

  const problem = error && (
    <div className="form-error" role="alert">
      <p>{error}</p>
      {instead === 'here' && (
        <div className="form-error-ways">
          <button type="button" className="btn small" disabled={busy} onClick={() => void submitWith()}>Try again</button>
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={() => {
              setWorktree(false);
              void submitWith(false);
            }}
          >
            Start in the folder itself
          </button>
        </div>
      )}
      {instead === 'own' && !isShell && (
        <button
          type="button"
          className="btn small"
          disabled={busy}
          onClick={() => {
            setWorktree(true);
            void submitWith(true);
          }}
        >
          Start in isolated checkout instead
        </button>
      )}
    </div>
  );

  const who = preset?.name ?? 'The agent';
  const agentLine = useAgentLine(preset?.id);
  // Nothing else to explain: the line under the folder says what Send does.
  const placeIsCalm = !why && !(machine && !on) && !(on && cantStart(on)) && !isNew && !naming && !(on && outside && !settling) && !(shown && DIR_PROBLEM[shown]) && !(lacks && lacks.on === machine);
  const trustSays = `When ${who} asks whether to trust this folder, ah says yes for you in a project you’ve trusted before, and to its Space’s folder once you have. In a new one, you’re asked once.`;
  // Beside a folder's name, the folder it's in.
  const parentOf = (p: string) => {
    const up = p.replace(/\/[^/]+\/?$/, '') || '/';
    return !machine && state.home && (up === state.home || up.startsWith(`${state.home}/`)) ? `~${up.slice(state.home.length)}` : up;
  };
  // The rare ones, in one page: what isn't as it comes is said, else what's in there.
  const own = [label.trim(), extraArgs.trim(), !machine && session !== usualSession && (session === NEW_SESSION ? newSession.trim() || 'New tmux session' : session)].filter((v): v is string => !!v);
  // How it runs, all of it in sight: each setting its name and what it's at, one press from its choices
  // (or the press is the choice), which open where it is and close once one is made.
  const done = () => setPage(null);
  const chiefName = (c: Win) => c.title || c.name;
  const under = supChoice === 'chief' ? null : (chiefs.find((c) => c.uid === supChoice) ?? owner);
  const supervisor = supChoice === 'chief' ? 'Chief of Staff' : under ? chiefName(under) : 'Independent';
  const ownMode = !isShell && !!activeMode && activeMode.id !== 'default';
  const settings: { id: Page; name: string; value: string; /** It isn't as it comes. */ own?: boolean; danger?: boolean }[] = preset
    ? [
        ...(!isShell && (models.length > 0 || preset.modelArgs) ? [{ id: 'model' as const, name: 'Model', value: pick.model ? (chosen?.name ?? pick.model) : (models.find((m) => m.isDefault)?.name ?? 'Default'), own: !!pick.model }] : []),
        ...(!isShell && levels.length > 0 ? [{ id: 'effort' as const, name: 'Effort', value: pick.effort ? effortName(pick.effort) : preset.defaultEffort ? effortName(preset.defaultEffort) : 'Default', own: !!pick.effort }] : []),
        ...(modes.length > 1 ? [{ id: 'mode' as const, name: isShell ? 'Shell' : 'Permissions', value: activeMode?.name ?? 'Default', own: ownMode, danger: activeMode?.dangerous }] : []),
        ...(supportsSpaces2 && (virtualSpaces.length > 0 || selectedSpace) ? [{ id: 'space' as const, name: 'Space', value: selectedSpace || 'None', own: !!selectedSpace }] : []),
        ...(!isShell && (spaceContext || spaceTouched || selectedSpace) ? [{ id: 'supervision' as const, name: 'Supervision', value: supervisor, own: !!supChoice && supChoice !== owner?.uid }] : []),
      ]
    : [];
  // A worktree is a repository's: a Checkouts host says which folders are one (the last answer, while the next is on its way).
  const offersTree = !isNew && !resume && (supportsCheckouts ? !isShell && isRepo === true : true);
  // Not known yet: its room is held, unseen, so nothing under the settings moves when it's known. At the row's end once it's no,
  // until you choose another folder or machine. Known from the start, none is.
  const wondered = useRef(false);
  if (isRepo === undefined) wondered.current = true;
  const holdsTree = supportsCheckouts && !isShell && !isNew && !resume && (isRepo === undefined || (!isRepo && wondered.current && !touched.current));
  const treeRoom = useRef<HTMLSpanElement>(null);
  // Alone on its line it goes on holding that line.
  useLayoutEffect(() => {
    const el = treeRoom.current;
    if (!el) return;
    el.removeAttribute('data-no');
    if (isRepo === false && el.offsetTop === (el.previousElementSibling as HTMLElement | null)?.offsetTop) el.setAttribute('data-no', '');
  }, [isRepo, holdsTree, preset?.id]);
  const heldTree = holdsTree && (
    <span ref={treeRoom} className="ns-set held" aria-hidden="true">
      <span className="ns-set-name">Worktree</span> <span className="ns-set-value">{worktree ? 'Own' : 'Shared'}</span>
    </span>
  );
  // What a new checkout of this project gets before its agent starts: only a session with its own has one.
  const setupKey = `${where}|${path}`;
  const mayAsk = (state.features?.checkoutSetup ?? 0) >= 2 && supportsCheckouts && !isShell && !isNew && !resume && worktree;
  const hasSetup = mayAsk && offersTree;
  /** `failed`: it couldn't be read just now; `view` is what it was the last time, if there was one. */
  const [saidSetup, setSaidSetup] = useState<{ key: string; view: SetupView | null; failed?: boolean } | null>(null);
  const setupIs = saidSetup?.key === setupKey ? saidSetup : null;
  const setup = !hasSetup ? null : setupIs ? setupIs.view : (setups.get(setupKey) ?? null);
  const setSetup = (key: string, view: SetupView | null) => {
    if (view) setups.set(key, view);
    setSaidSetup({ key, view });
  };
  /** Reads it, and says whether that went well: a machine that's older has none to say, which is an answer. */
  type Read = { key: string; view: SetupView | null; failed: boolean };
  const readSetup = (late?: (r: Read) => void, signal?: AbortSignal): Promise<Read> => {
    const key = setupKey;
    const asked = setupCalls(there).view(path, signal);
    const got = (view: SetupView) => ({ key, view, failed: false });
    return inTime(asked).then(got, (e) => {
      asked.then((view) => late?.(got(view)), () => {});
      return saysSo(e) ? { key, view: null, failed: false } : { key, view: setups.get(key) ?? null, failed: true };
    });
  };
  const reading = useRef<{ key: string; answer: Promise<Read> }>(undefined);
  const [setupTry, setSetupTry] = useState(0);
  useEffect(() => {
    if (!hasSetup || known === null) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => setSetupTry((n) => n + 1);
    const took = (r: Read) => {
      if (!live) return;
      clearTimeout(timer);
      if (r.view && !r.failed) setups.set(r.key, r.view);
      setSaidSetup(r);
      // Until its host is back.
      if (r.failed) timer = setTimeout(again, 5000);
    };
    const over = new AbortController();
    reading.current = { key: setupKey, answer: readSetup(took, over.signal) };
    void reading.current.answer.then(took);
    window.addEventListener('online', again);
    return () => {
      live = false;
      over.abort();
      clearTimeout(timer);
      window.removeEventListener('online', again);
    };
  }, [there, setupKey, hasSetup, known !== null, setupTry]);
  const setupSays = setup?.project ? setupValue(setup) : null;
  const askSetup = setup && setupAsks(setup);
  /** The folder couldn't be looked at, so whether its project has one isn't known: only where a new session would get a checkout. */
  const folderUnread = !!unsaid?.failed && unsaid.key === setupKey && known === null && trees.get(setupKey) !== false && mayAsk;
  const setupFailed = folderUnread || (hasSetup && !!setupIs?.failed);
  /** A start that git didn't answer for says so itself, with its own ways on: once is enough. */
  const setupUnsaid = setupFailed && instead !== 'here';
  const setupSlow = useAfter(hasSetup && !setup && !setupIs && !folderUnread);
  /** Start was pressed before it was known what the project asks, and nothing began: said until the next press, also once that's `known`. */
  const [stoppedAt, setStoppedAt] = useState<string | null>(null);
  const stopped = mayAsk && stoppedAt === setupKey && (setupFailed ? 'unread' : askSetup ? 'asks' : 'known');
  /** The next press goes without it, and its button says so. */
  const without = stopped && stopped !== 'known';
  /** What Send would do, and that nothing lies over it: what's pressed right after the setup's page goes was pressed in that. */
  const stood = useStood(`${stopped} ${page === 'setup'}`, false);
  /** Pressed before that's known, it's looked at first. Answers whether to go on. */
  async function pastSetup(): Promise<boolean> {
    if (!mayAsk || setup || setupIs || without) return true;
    setBusy(true);
    try {
      let failed = false;
      const d = known === null ? await (looking.current?.key === setupKey ? looking.current.answer : inTime(there.dir(path))).catch((e) => ((failed = !saysSo(e)), null)) : null;
      if (failed && trees.get(setupKey) !== false) {
        // It was in sight already, or there's nobody to say it to.
        if (folderUnread || !stillOpen.current) return true;
        setUnsaid({ key: setupKey, failed });
        setStoppedAt(setupKey);
        return false;
      }
      if (d) setPlace({ host: where, cwd: path, state: d.state, git: d.git, hasHead: d.hasHead });
      // Whatever else is wrong with that folder, the start says it.
      if (d ? d.state !== 'dir' || !d.git : isRepo !== true) return true;
      const r = await (reading.current?.key === setupKey ? reading.current.answer : readSetup());
      if (r.view && !r.failed) setups.set(r.key, r.view);
      // Closed by now, there's nobody to ask: the session says that it has none.
      if (!stillOpen.current) return true;
      setSaidSetup(r);
      if (!r.failed && !(r.view && setupAsks(r.view))) return true;
      setStoppedAt(r.key);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const switches: { name: string; value: string; own: boolean; title: string; flip: () => void }[] = preset
    ? [
        ...(offersTree ? [{ name: 'Worktree', value: worktree ? 'Own' : 'Shared', own: worktree !== isolates, title: worktree ? 'Works on its own branch, in its own checkout' : 'Works in the main checkout', flip: () => setWorktree(!worktree) }] : []),
        ...(preset.resume ? [{ name: 'Conversation', value: resume ? 'The last one here' : 'New', own: resume, title: on ? 'Start a new conversation, or continue the last one in this folder' : `Start a new conversation, or continue the last one in this folder (${preset.resume})`, flip: () => setResume(!resume) }] : []),
      ]
    : [];
  const setupChip = useRef<HTMLButtonElement>(null);
  const openPage = (to: Page) => (e: React.MouseEvent<HTMLElement>) => {
    // Setup's is one page, at its own chip, whichever button opens it.
    setAnchor(anchorFor((to === 'setup' && setupChip.current) || e.currentTarget, true));
    setPage(to);
  };
  const pages: Record<Exclude<Page, 'more'>, () => React.ReactNode> = {
    setup: () => setup && <SetupPage key={setupKey} client={there} cwd={path} view={setup} machine={on?.name} onAnswered={(v) => (setStoppedAt(null), setSetup(setupKey, v))} onDone={done} onClose={() => setPage(null)} />,
    model: () => (
      <ModelPicker
        preset={preset}
        value={pick}
        onPick={(p) => {
          choosing();
          setPick(p);
          done();
        }}
        footer={
          <>
            <span>Default</span>
            <span>
              {models.find((m) => m.isDefault)?.name ?? 'the agent’s own'}
              {preset.defaultEffort ? ` · ${preset.defaultEffort}` : ''}
            </span>
          </>
        }
      />
    ),
    effort: () => (
      <EffortPicker
        levels={levels}
        value={pick.effort}
        onPick={(effort) => {
          choosing();
          setPick({ ...pick, effort });
          done();
        }}
      />
    ),
    mode: () => (
      <div className="picker" aria-label="Permissions">
        <div className="picker-title">{isShell ? 'Shell' : 'Permissions'}</div>
        {modes.map((m) => (
          <div key={m.id} className={`picker-row ${m.id === mode ? 'on' : ''}`}>
            <button
              type="button"
              className="picker-name"
              onClick={() => {
                choosing();
                setMode(m.id);
                done();
              }}
            >
              <span>
                {m.dangerous ? '⚠ ' : ''}
                {m.name}
                {m.description ? <span className="hint"> — {m.description}</span> : null}
              </span>
              {m.id === mode && <span className="check">✓</span>}
            </button>
          </div>
        ))}
      </div>
    ),
    space: () => (
      <div className="picker" aria-label="Space">
        <div className="picker-title">Space</div>
        {['', ...new Set([selectedSpace, ...virtualSpaces].filter(Boolean))].map((name) => (
          <div key={name} className={`picker-row ${name === selectedSpace ? 'on' : ''}`}>
            <button
              type="button"
              className="picker-name"
              onClick={() => {
                setSelectedSpace(name);
                done();
              }}
            >
              <span dir="auto">{name || (spaced ? 'No Space' : 'None (use folder)')}</span>
              {name === selectedSpace && <span className="check">✓</span>}
            </button>
          </div>
        ))}
      </div>
    ),
    supervision: () => (
      <div className="picker" aria-label="Supervision">
        <div className="picker-title">Supervision{selectedSpace ? ` (${selectedSpace})` : ''}</div>
        {[
          // Independent only where it's true: in a Space with a Chief, its host makes the session that Chief's.
          owner ? { id: '', name: `Supervised by ${chiefName(owner)}`, on: under === owner } : { id: '', name: 'Independent (no supervisor)', on: !supChoice },
          ...chiefs.filter((c) => c !== owner).map((c) => ({ id: c.uid, name: `Supervised by ${chiefName(c)}`, on: under === c })),
          { id: 'chief', name: `Chief of Staff${selectedSpace ? ` for ${selectedSpace}` : ''}`, on: supChoice === 'chief' },
        ].map((o) => (
          <div key={o.id} className={`picker-row ${o.on ? 'on' : ''}`}>
            <button
              type="button"
              className="picker-name"
              onClick={() => {
                if (!o.on) setSupAsked(o.id);
                done();
              }}
            >
              <span>{o.name}</span>
              {o.on && <span className="check">✓</span>}
            </button>
          </div>
        ))}
        {owner && <p className="hint picker-note">{chiefName(owner)} supervises every session in {selectedSpace}: it can answer what they ask, and you’re alerted once a request has waited two minutes. For one without a supervisor, choose No Space.</p>}
      </div>
    ),
  };
  const pageTitle = !page || page === 'more' ? 'More settings' : page === 'setup' ? 'Setup' : (settings.find((o) => o.id === page)?.name ?? '');
  const settingsRow = preset && (
    <div className="ns-settings" role="group" aria-label="Settings">
      {settings.map((o) => (
        <button key={o.id} type="button" className={`ns-set ${o.own ? 'own' : ''} ${o.danger ? 'danger' : ''}`} aria-haspopup="dialog" aria-expanded={page === o.id} onClick={openPage(o.id)}>
          <span className="ns-set-name">{o.name}</span> <span className="ns-set-value">{o.danger ? '⚠ ' : ''}{o.value}</span>
        </button>
      ))}
      {isRepo === undefined && heldTree}
      {switches.map((o) => (
        <button key={o.name} type="button" className={`ns-set ${o.own ? 'own' : ''}`} title={o.title} onClick={o.flip}>
          <span className="ns-set-name">{o.name}</span> <span className="ns-set-value">{o.value}</span>
        </button>
      ))}
      {setupSays ? (
        <button ref={setupChip} type="button" className={`ns-set ns-setup ${setupSays.asks ? 'own' : ''}`} aria-haspopup="dialog" aria-expanded={page === 'setup'} title={setup?.command?.line} onClick={openPage('setup')}>
          <span className="ns-set-name">Setup</span> <span className="ns-set-value">{setupSays.says}</span>
        </button>
      ) : hasSetup && !setupIs && !folderUnread && (
        <span className={`ns-set ${setupSlow ? 'waits' : 'held'}`} aria-hidden={!setupSlow} role={setupSlow ? 'status' : undefined}>
          <span className="ns-set-name">Setup</span> <span className="ns-set-value">Checking…</span>
        </span>
      )}
      <button type="button" className={`ns-set ${own.length ? 'own' : ''}`} aria-haspopup="dialog" aria-expanded={page === 'more'} onClick={openPage('more')}>
        <span className="ns-set-name">{own.length ? 'More' : isShell ? 'Name, tmux' : 'Name, arguments'}</span>
        {own.length > 0 && <> <span className="ns-set-value">{own.join(', ')}</span></>}
      </button>
      {isRepo === false && heldTree}
    </div>
  );
  const optionsSheet = page && createPortal(
    <Sheet label={pageTitle} title={pageTitle} className={`composer-options ns-more ${anchor && '--anchor-top' in anchor ? 'below' : ''}`} style={anchor} onClose={() => setPage(null)}>
      <div className="composer-options-head">
        <h2>{pageTitle}</h2>
        <button type="button" className="icon-btn" aria-label={`Close ${pageTitle}`} onClick={() => setPage(null)}><Icon name="close" /></button>
      </div>
      <div className="composer-options-body">
        {page !== 'more' ? pages[page]() : (
            <div className="more">
              <div className="fields">
                <label className="field">
                  <span>Name</span>
                  <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={preset?.command ? preset.id : 'shell'} maxLength={80} />
                </label>
                {!machine && (
                <label className="field">
                  <span>tmux session</span>
                  <select value={session} onChange={(e) => setSession(e.target.value)}>
                    {state.sessions.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                    <option value={NEW_SESSION}>New session…</option>
                  </select>
                </label>
                )}
              </div>
              {!machine && session === NEW_SESSION && (
                <label className="field">
                  <span>New session name</span>
                  <input value={newSession} onChange={(e) => setNewSession(e.target.value)} required autoCapitalize="off" />
                </label>
              )}
              {!isShell && (
                <label className="field">
                  <span>Additional arguments</span>
                  <input className="mono" value={extraArgs} onChange={(e) => setExtraArgs(e.target.value)} placeholder="--flag value" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={2048} />
                </label>
              )}
            </div>
        )}
      </div>
    </Sheet>,
    document.body,
  );
  // Past one line, an upright phone's words take the box's whole width over its buttons, as in a
  // session's (web/Composer.tsx), and keep it until the box is empty.
  const promptBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = promptBox.current;
    box?.toggleAttribute('data-tall', !!prompt && (box.hasAttribute('data-tall') || promptArea.current!.scrollHeight > 50));
  }, [prompt]);
  const promptField = (
    <div ref={promptBox} data-says={without ? '' : undefined} className={`ns-prompt composer composer-like ${document.documentElement.dataset.touch !== undefined ? 'mobile' : ''}`} {...fileDrop.handlers}>
      {fileDrop.over && <div className="drop-hint">{noFiles ?? 'Drop to attach to the first message'}</div>}
      {!isShell && <AttachmentTiles files={files} onRemove={removeFile} />}
      <div className="composer-row">
        {!isShell && (
          <button type="button" className="icon-btn composer-add" title={noFiles ?? 'Attach files (uploaded to the host now, sent with the first message)'} aria-label="Attach files" aria-disabled={!!noFiles || undefined} onClick={() => (noFiles ? toast(noFiles) : fileInput.current?.click())}>
            <Icon name="plus" size={20} />
          </button>
        )}
        <div className="composer-input">
          <textarea
            ref={promptArea}
            id="ns-prompt"
            className={chips.length ? 'prose has-mentions' : 'prose'}
            aria-label={isShell ? 'Command' : 'Message'}
            value={prompt}
            {...picker.field}
            onChange={(e) => {
              setPrompt(e.target.value);
              setPromptCaret(e.target.selectionStart ?? e.target.value.length);
            }}
            onSelect={syncPromptCaret}
            onClick={syncPromptCaret}
            onKeyDown={(e) => void picker.onKey(e)}
            onPaste={isShell ? undefined : pasteFiles((list) => attach(list))}
            rows={1}
            placeholder={isShell ? 'Optional. Sent once it starts.' : `Message ${who}`}
          />
          {picker.suggesting && completion.trigger && <SuggestList {...picker.list} items={suggestions} index={picker.index} kind={completion.trigger.kind} query={completion.trigger.query} onPick={picker.take} />}
          {chips.length > 0 && <MentionLayer area={promptArea} text={prompt} mentions={chips} onOpen={() => promptArea.current?.focus()} onRemove={(m) => m.file && removeFile(m.file.id)} onMove={setTextAt} />}
        </div>
        <div className="composer-actions">
          <ComposerMic mic={mic} />
          {(
            <ConfirmButton type="submit" className={`send-btn ${activeMode?.dangerous ? 'danger' : ''}`} disabled={busy || !preset || settling} aria-label={without ? undefined : `Start ${preset?.name ?? ''}`.trim()} title={`Start ${preset?.name ?? ''}`.trim()} {...(page !== 'setup' && stood.rest)}>
              {without ? <span>{setupFailed ? 'Start anyway' : 'Start without setup'}</span> : <Icon name="up" size={18} />}
            </ConfirmButton>
          )}
        </div>
      </div>
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => {
        attach(e.target.files);
        // Picking the same file again should attach it again.
        e.target.value = '';
      }} />
    </div>
  );

  const form = (
      <form onSubmit={submit}>
        <header className="ns-head">
          {(
            <button type="button" className="icon-btn ns-back" onClick={onClose} aria-label="Back" data-back>
              <Icon name="back" size={22} />
            </button>
          )}
          <h2>New session<span className="period">.</span></h2>
          {hosts.length > 1 && !joined && (
            <div className="seg" role="radiogroup" aria-label="Machine">
              {hosts.map((h) => (
                <button type="button" key={h} role="radio" aria-checked={h === host} className={h === host ? 'on' : ''} onClick={() => chooseHost(h)}>
                  {h}
                </button>
              ))}
            </div>
          )}
        </header>

        <div className={busy && !isNew ? 'ns-body starting' : 'ns-body'}>
        {/* While it starts, the first message stands where the conversation will have it, over the
            choices, which keep their room: the box doesn't move (the app's NewSessionScreen). */}
        {busy && !isNew && (
          <div className="ns-stage" role="status">
            {starting && <div className="ns-first">{starting}</div>}
            <p><span className="dot busy" aria-hidden="true" /> <span>Starting {who}…</span></p>
          </div>
        )}
        <div className="ns-who">
        {agents.length > 0 && (
          <div className="ns-agents-box">
          <div
            ref={agentLine}
            className="ns-agents"
            role="radiogroup"
            aria-label="Agent"
            onKeyDown={(e) => {
              if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
              const next = radioGridMove(e.currentTarget, e.target as HTMLElement, e.key);
              if (!next || next === e.target) return;
              e.preventDefault();
              next.focus();
              next.click();
            }}
          >
            {[...front, ...rest, ...(shellPreset ? [shellPreset] : [])].map((p) => (
              <button
                type="button"
                key={p.id}
                role="radio"
                aria-checked={p.id === preset?.id}
                className={`ns-tile ${p.id === preset?.id ? 'on' : ''}`}
                data-autofocus={p.id === preset?.id || undefined}
                tabIndex={p.id === preset?.id ? 0 : -1}
                style={{ '--agent': look(p.command ? p.id : null).color } as React.CSSProperties}
                onClick={() => (p.command ? pickAgent(p.id) : setPresetId(p.id))}
              >
                <span className="chip xl">
                  <AgentLogo id={p.command ? p.id : 'shell'} size={34} />
                </span>
                <span className="ns-tile-name" data-name={p.command ? p.name : 'Shell'}>{p.command ? p.name : 'Shell'}</span>
              </button>
            ))}
          </div>
          </div>
        )}
        {preset && <h3 className="ns-picked">{preset.command ? who : 'Shell'}</h3>}
        <div className="ns-where">
        <Popover
          up={false}
          className="ns-place"
          title="Where it starts"
          label={
            <>
              <span className="dim">in</span> <span className="ns-place-name mono">{path.split('/').filter(Boolean).pop() || path}</span>
              <Icon name="chevron-down" size={14} />
            </>
          }
        >
          {(close) => (
            <div className="picker ns-place-menu" aria-label="Where it starts">
              <div className="picker-title">Projects</div>
              {recent.map((p) => (
                <div key={p} className={`picker-row ${p === path ? 'on' : ''}`}>
                  <button
                    type="button"
                    className="picker-name"
                    title={p}
                    onClick={() => {
                      pickFolder(p);
                      close();
                    }}
                  >
                    <span>{p === '~' ? 'Home' : p.split('/').pop() || p}</span>
                    {p !== '~' && <span className="picker-path mono">{parentOf(p)}</span>}
                    {p === path && <span className="check">✓</span>}
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="picker-name"
                onClick={() => {
                  close();
                  setBrowsing(true);
                }}
              >
                <span>Choose a folder…</span>
              </button>
              <label className="field">
                <span>Path</span>
                <input className="mono" ref={cwdInput} value={cwd} onChange={(e) => pickFolder(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), close())} list="ah-projects" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="~/code/project" aria-label="Folder" />
              </label>
              {root && (
                <button type="button" className={`picker-name ${naming || isNew ? 'on' : ''}`} onClick={newFolder}>
                  <span>New folder in {root}…</span>
                </button>
              )}
            </div>
          )}
        </Popover>
        {(joined || machine) && (
          <Popover
            up={false}
            className="ns-place"
            title="Machine it runs on"
            label={
              <>
                <span className="dim">on</span> <span className="ns-place-name">{on?.name ?? (machine ? 'a machine that’s gone' : host === home ? (hub?.name ?? host) : host)}</span>
                <Icon name="chevron-down" size={14} />
              </>
            }
          >
            {(close) => (
              <div className="picker" aria-label="Machine">
                <div className="picker-title">Machine</div>
                {[
                  ...machines.map((m) => ({ key: m.id, name: m.name, host: home, id: m.kind === 'local' ? '' : m.id, no: m.kind === 'local' ? null : cantStart(m) })),
                  ...(joined ? [] : [{ key: home, name: home, host: home, id: '', no: null }]),
                  // Peers: ahs of their own, with their own sessions.
                  ...hosts.filter((h) => h !== home).map((h) => ({ key: `peer:${h}`, name: h, host: h, id: '', no: null })),
                ].map((m) => {
                  const now = m.host === host && m.id === machine;
                  return (
                    <div key={m.key} className={`picker-row ${now ? 'on' : ''}`}>
                      <button
                        type="button"
                        className="picker-name"
                        disabled={!!m.no}
                        onClick={() => {
                          choosePlace(m.host, m.id);
                          close();
                        }}
                      >
                        <span>{m.name}</span>
                        {m.no && <span className="picker-state">{m.no}</span>}
                        {now && <span className="check">✓</span>}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </Popover>
        )}
        </div>
        {placeIsCalm && <p className="ns-lead">{isShell ? 'Send starts it, with a command or without.' : 'Send starts it, with a message or without.'}</p>}
        </div>
        {(why || (machine && !on) || (on && cantStart(on))) && (
          <p className="hint" role="status">
            {machine && !on ? MACHINE_GONE : on ? (cantStart(on) === 'Draining' ? `${on.name} takes no new sessions now.` : `${on.name} is unavailable.`) : `${why}. This starts on ${hub?.name ?? host}.`}
          </p>
        )}
        <datalist id="ah-projects">
          {projects.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        {isNew ? (
          <div className="new-dir">
            <Icon name="folder-plus" size={16} />
            <span className="grow">
              Creates <b>{newName}</b> in {newParent}
            </span>
            <label className="check">
              <input type="checkbox" switch="" checked={gitInit} onChange={(e) => setGitInit(e.target.checked)} />
              <span>git init</span>
            </label>
          </div>
        ) : naming ? (
          <p className="hint dir-note">Type a name for the new folder.</p>
        ) : on && outside && !settling ? (
          <p className="hint dir-note">
            Sessions on {on.name} start in {(on.roots ?? []).join(', ')}.
          </p>
        ) : (
          shown && DIR_PROBLEM[shown] && <p className="hint dir-note">{DIR_PROBLEM[shown]}</p>
        )}
        {lacks && lacks.on === machine && (
          <p className="hint" role="status">
            {lacks.agent} on {on?.name ?? hub?.name ?? host} doesn't have {lacks.what.join(' or ')}: its own default is used.
          </p>
        )}
        {settingsRow}
        {offersTree && supportsCheckouts && !worktree && (
          <p className="hint">{writersHere > 0 ? `In the main checkout, where ${writersHere === 1 ? '1 agent is' : `${writersHere} agents are`} already writing.` : 'In the main checkout, shared with anything else working in it.'}</p>
        )}
        {activeMode?.description && activeMode.id !== 'default' && <p className={activeMode.dangerous ? 'warn' : 'hint'}>{activeMode.description}</p>}
        {asksTrust && (
          <label ref={trustRow} className="check ns-trust" title={trustSays}>
            <input type="checkbox" checked={trusts} aria-description={trustSays} onChange={(e) => trustFolder(e.target.checked)} />
            <span className="ns-trust-says">
              <span>Trust the folder automatically</span>
              <span className="ns-trust-once" aria-hidden="true">A new project asks you once.</span>
            </span>
          </label>
        )}
        {/* The last of them: it's known a moment after the rest, and moves nothing. */}
        {(askSetup || setupUnsaid || stopped === 'known') && (
          <p className="hint ns-setup-asks" role={stopped ? 'alert' : undefined}>
            {stopped && <strong>Not started yet. </strong>}
            {stopped === 'known' && setup && 'Its setup is known now.'}
            {setupUnsaid && `${setupUnread(folderUnread, !!setup)} `}
            {askSetup && `${askSetup} `}
            {setupUnsaid && <button type="button" className="linkish" onClick={() => (folderUnread ? lookAgain() : setSetupTry((n) => n + 1))}>Try again</button>}
            {setupUnsaid && askSetup && ' '}
            {askSetup && <button type="button" className="linkish" aria-haspopup="dialog" onClick={openPage('setup')}>{setup?.proposal || setup?.state === 'changed' ? 'Look at it' : 'Set it up'}</button>}
          </p>
        )}
        {browsing && createPortal(
          <FolderBrowser client={there} home={machine ? null : state.home} machine={on?.name} start={path} onPick={(p) => (pickFolder(p), setBrowsing(false))} onClose={() => setBrowsing(false)} />,
          document.body,
        )}
        {!again.current?.unsure && problem}
        </div>

        <div className={busy && !isNew ? 'ns-dock starting' : 'ns-dock'}>
        <OtherWords others={others} onUse={takeOther} started={wasStarted} />
        {/* Beside Start, which would make another one if anything was chosen differently since. */}
        {again.current?.unsure && problem}
        {promptField}
        </div>
      </form>
  );

  return (
    <section ref={screenRef} className="ns-screen new-session" aria-label="New session" tabIndex={-1} data-confirm data-focus-owner data-screen="over">
      <SheetBar onClose={dismiss} title="New session" />
      {form}
      {optionsSheet}
    </section>
  );
}

/**
 * The host's folders, one level at a time: where you are (each step of the way a button), what's
 * above it by name, the folders in it, and a button that says which one it takes. At the top of
 * what ah may open, the other places it may, and how to reach a folder outside them.
 */
function FolderBrowser({ client, home, machine, start, onPick, onClose }: { client: HostApi; /** The home folder there, when it's known. */ home: string | null; /** A joined host's name: sessions start only in its folders. */ machine?: string; start: string; onPick: (path: string) => void; onClose: () => void }) {
  const [at, setAt] = useState(start && start !== '~' ? start : '');
  const [listing, setListing] = useState<FsListing | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    client.fs.list(at, false).then(
      (l) => live && setListing(l),
      (e) => {
        if (!live) return;
        // One it can't open (outside its folders, or gone): say so, and show the ones it can.
        setError(at && (e as { status?: number }).status === 403 ? (machine ? `Sessions on ${machine} start in these folders, not in ${at}.` : `${at} is outside the folders ah can browse. Type its path under “Where it starts” to use it.`) : errorText(e));
        if (at) setAt('');
      },
    );
    return () => {
      live = false;
    };
  }, [client, at]);
  const go = (path: string) => {
    setError('');
    setAt(path);
  };
  const short = (p: string) => (home === null ? p : p === home ? '~' : p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
  const nameOf = (p: string) => (p === (home ?? '~') || p === '~' ? 'Home' : p.split('/').filter(Boolean).pop() || '/');
  const folders = (listing?.entries ?? []).filter((e) => e.type === 'dir');
  const here = listing?.path ?? '';
  const roots = (listing?.roots ?? []).filter((r) => !r.includes('/.cache/') && r !== short(here));
  // Each folder down to this one, from the first that can be opened.
  const steps = short(here)
    .split('/')
    .map((name, i, all) => ({ name: name || '/', path: all.slice(0, i + 1).join('/') || '/' }))
    .filter((s, i) => i === 0 || s.name !== '/');
  const open = (p: string) => (listing?.roots ?? []).some((r) => p === r || p.startsWith(`${r}/`));
  return (
    <Sheet label="Choose a folder" title="Choose a folder" onClose={onClose}>
      <header className="composer-options-head">
        <h2>Choose a folder</h2>
      </header>
      <div className="picker folder-browser" aria-label="Folders">
        {error && <p className="note" role="status">{error}</p>}
        {listing && (
          <nav className="folder-path mono" aria-label="Where you are">
            {steps.map((s, i) => (
              <span key={s.path}>
                {i > 0 && s.path !== `/${s.name}` && <span className="dim">/</span>}
                {i === steps.length - 1 ? (
                  <strong aria-current="location">{s.name}</strong>
                ) : open(s.path) ? (
                  <button type="button" onClick={() => go(s.path)}>
                    {s.name}
                  </button>
                ) : (
                  <span className="dim">{s.name}</span>
                )}
              </span>
            ))}
          </nav>
        )}
        {listing?.parent && (
          <button type="button" className="picker-name folder-row" onClick={() => go(listing.parent!)}>
            <Icon name="up" size={15} />
            <span>Up to {nameOf(listing.parent)}</span>
          </button>
        )}
        {folders.map((f) => (
          <button type="button" key={f.name} className="picker-name folder-row" aria-label={`Open ${f.name}`} onClick={() => go(`${here.replace(/\/$/, '')}/${f.name}`)}>
            <Icon name="files" size={15} />
            <span className="grow">{f.name}</span>
            <Icon name="chevron-right" size={13} />
          </button>
        ))}
        {listing && folders.length === 0 && <p className="hint">No folders inside {nameOf(here)}.</p>}
        {listing && !listing.parent && (
          <>
            {roots.length > 0 && <div className="picker-title">Other places</div>}
            {roots.map((r) => (
              <button type="button" key={r} className="picker-name folder-row" aria-label={`Open ${r}`} onClick={() => go(r)}>
                <Icon name="files" size={15} />
                <span className="grow mono">{r}</span>
                <Icon name="chevron-right" size={13} />
              </button>
            ))}
            {!error && <p className="hint">{machine ? `Sessions on ${machine} start in these folders.` : 'These are the folders ah can browse. For one anywhere else, type its path under “Where it starts”.'}</p>}
          </>
        )}
        <div className="actions">
          <button type="button" className="btn primary" disabled={!here} title={short(here)} onClick={() => onPick(short(here))}>
            Use {here ? nameOf(here) : 'this folder'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
