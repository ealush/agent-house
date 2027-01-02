// What you say to a running session: messages, answers to its prompts, pickers and
// questions, its launch settings, Stop, plus your draft, focus and recent prompts.
import type { IncomingMessage } from 'node:http';
import type { Caller } from '../auth.ts';
import { projectFiles, slashCommands } from '../complete.ts';
import { devlog, messageDetail } from '../devlog.ts';
import { isUnknown, SENDER_UNKNOWN } from '../envelope.ts';
import { actorUid, askerOf, byPerson, callerTag, ownerAsks, personDevice, HttpError, MESSAGE_BODY, MESSAGE_MAX, readJson, saysWho, send, str } from '../http.ts';
import { namedByHub, yoursOnly } from '../hosts/decision.ts';
import { PERSON_ONLY } from '../supervision.ts';
import type { Core } from '../core.ts';
import { draftParts, type Drafts, type DraftWriter } from '../drafts.ts';
import { route, type Audit, type Route } from './router.ts';
import { DomainError, failure } from '../errors.ts';
import { markYours } from '../yours.ts';
import { avatarBytes } from '../avatars.ts';

export type InputRouteDeps = {
  audit: Audit;
  core: Core;
  drafts: Drafts;
  external: import('../external/service.ts').ExternalRegistry;
};

/** The prompt the caller saw (`askId`) and answers, optional: older clients send none. */
const promptSeen = (body: any): string | undefined => (body.prompt === undefined || body.prompt === null ? undefined : str(body.prompt, 'prompt', 64));

export function inputRoutes({ audit, core, drafts, external }: InputRouteDeps): Route[] {
  /** A yes that's yours alone, asked for by someone else: by which rule, never the command (its session's conversation has it). */
  const refused = (req: IncomingMessage, uid: string) => (err: unknown): never => {
    if (err instanceof DomainError && err.code === 'guardrail_blocked') audit(req, 'session.approve.refused', { uid, rule: err.more?.rule });
    throw err;
  };
  /** A person's sign-in, for telling their own draft from one of another device. Through a hub it's known by its device's name. */
  const signinOf = (req: IncomingMessage, caller: Caller | null): string | undefined =>
    !byPerson(req, caller) ? undefined : caller?.kind === 'session' ? caller.session.id : `hub:${personDevice(req, caller) ?? ''}`;
  /** Who puts words in a box, by what ah knows of the call. Null where sign-in is off: nobody can be told apart. */
  const writerOf = (req: IncomingMessage, caller: Caller | null): DraftWriter => {
    const asker = askerOf(req);
    if (asker.kind === 'open') return null;
    if (asker.kind === 'person') return { by: { kind: 'you' }, name: asker.device ?? '', signin: signinOf(req, caller) };
    // An agent's words come as a message, with its name on it: never already typed in your box.
    if (asker.kind === 'session' || asker.kind === 'preview') throw new HttpError(403, yoursOnly('write in a session’s message box'), PERSON_ONLY);
    return { by: { kind: 'unknown' }, name: SENDER_UNKNOWN };
  };
  return [
    // A claimed sender's picture, as this host resolved it (server/avatars.ts): versioned, so
    // its bytes never change and a client may keep it for good. Any other name is not here.
    route('GET', /^\/api\/avatars\/v1\/([\w.-]+)$/, async ({ res, m }) => {
      const bytes = await avatarBytes(m[1]);
      if (!bytes) throw new HttpError(404, 'no such avatar');
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': bytes.length, 'cache-control': 'private, max-age=31536000, immutable' });
      return res.end(bytes);
    }),
    route('POST', /^\/api\/sessions\/([\w:.-]{1,80})\/send$/, async ({ req, res, m, caller }) => {
      const body = await readJson(req, MESSAGE_BODY);
      // `id`: the client's name for this message, so a retry (an answer lost on a phone's
      // network) is recognized rather than typed twice. Optional; it becomes the queue id.
      const id = body.id === undefined ? undefined : str(body.id, 'id', 40);
      if (id !== undefined && !/^[\w-]{1,40}$/.test(id)) throw new HttpError(400, 'invalid id');
      const text = str(body.text, 'text', MESSAGE_MAX);
      const prompt = promptSeen(body);
      // A claimed name is read only for a caller ah can't name; known callers are refused, never silently renamed.
      const says = saysWho(req);
      const claimed = body.from !== undefined || body.icon !== undefined || body.type !== undefined || body.intent !== undefined;
      if (claimed && !isUnknown(says)) throw new HttpError(400, 'from is only for a sender without a session: a session, and you signed in, already have a name', 'invalid_sender');
      const by = isUnknown(says) && claimed ? core.claimedSender(body.from, body.icon, body.type, body.intent) : says;
      if (isUnknown(says)) await external.allowClaim(typeof by === 'object' ? by?.claims : undefined);
      let out;
      try {
        out = await core.send(m[1], text, body.enter !== false, undefined, { id, prompt, by, actorUid: actorUid(req), person: byPerson(req, caller), device: personDevice(req, caller) });
      } catch (err) {
        audit(req, 'session.send.failed', { ref: m[1], ...failure(err) });
        if (devlog.enabled) devlog.event('send', { ref: m[1], id, outcome: 'failed', error: (err as Error).message, ...(await messageDetail(text)) });
        throw err;
      }
      if (byPerson(req, caller)) markYours(core.registry, core.registry.uidOf(m[1]) ?? m[1]);
      audit(req, 'session.send', { ref: m[1], window: out.windowId, outcome: out.outcome, resumed: out.resumed });
      if (devlog.enabled) devlog.event('send', { ref: m[1], id, ...out, enter: body.enter !== false, ...(await messageDetail(text)) });
      return send(res, 200, out);
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/answer$/, async ({ req, res, m, caller }) => {
      const body = await readJson(req);
      const answer = body.answer;
      if (answer !== 'approve' && answer !== 'deny') throw new HttpError(400, 'answer must be approve or deny');
      const prompt = promptSeen(body);
      const { judged } = await core.answer(m[1], answer, prompt, actorUid(req), ownerAsks(req)).catch(refused(req, m[1]));
      if (byPerson(req, caller)) markYours(core.registry, m[1]);
      audit(req, `session.${answer}`, { uid: m[1], ...(judged ? { judged } : {}) });
      devlog.event('answer', { uid: m[1], answer, prompt });
      return send(res, 200, { ok: true });
    }),
    route('GET', /^\/api\/sessions\/([\w-]{1,40})\/commands$/, async ({ res, m }) => {
      const { preset, cwd } = await core.sessionPlace(m[1]);
      return send(res, 200, preset ? await slashCommands(preset, cwd) : []);
    }),
    route('GET', /^\/api\/sessions\/([\w-]{1,40})\/files$/, async ({ res, url, m }) => {
      const { cwd } = await core.sessionPlace(m[1]);
      const q = (url.searchParams.get('q') ?? '').slice(0, 200);
      return send(res, 200, await projectFiles(cwd, q));
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/choose$/, async ({ req, res, m, caller }) => {
      const body = await readJson(req);
      const key = str(body.key, 'key', 8);
      const option = await core.choose(m[1], key, actorUid(req), promptSeen(body), byPerson(req, caller), personDevice(req, caller), ownerAsks(req)).catch(refused(req, m[1]));
      if (byPerson(req, caller)) markYours(core.registry, m[1]);
      audit(req, 'session.choose', { uid: m[1], key, label: option.label.slice(0, 80), ...(option.judged ? { judged: option.judged } : {}) });
      return send(res, 200, { ok: true, label: option.label });
    }),
    // The screen in front of an agent's prompt: what it asks to have typed (a code, an
    // API key — never logged), Esc back a step where it says so, or the address a
    // browser elsewhere ended on after a sign-in that hands back to this host.
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/gate$/, async ({ req, res, m, caller }) => {
      const body = await readJson(req);
      const actor = actorUid(req);
      // A sign-in's callback address carries its one-time code: never in the audit log.
      if (body.callback !== undefined) {
        const { status } = await core.answerGate(m[1], { callback: str(body.callback, 'callback', 8192) }, actor, ownerAsks(req));
        if (byPerson(req, caller)) markYours(core.registry, m[1]);
        audit(req, 'session.gate', { uid: m[1], callback: true, status });
        return send(res, 200, { ok: true, status });
      }
      if (body.back === true) await core.answerGate(m[1], { back: true }, actor, ownerAsks(req));
      else await core.answerGate(m[1], { text: str(body.text, 'text', 4000) }, actor, ownerAsks(req));
      if (byPerson(req, caller)) markYours(core.registry, m[1]);
      audit(req, 'session.gate', { uid: m[1], ...(body.back === true ? { back: true } : { typed: true }) });
      return send(res, 200, { ok: true });
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/questions$/, async ({ req, res, m, caller }) => {
      const body = await readJson(req);
      const actor = actorUid(req);
      const answerOf = (a: any) => ({
        picked: Array.isArray(a?.picked) ? a.picked.slice(0, 9) : [],
        ...(a?.text !== undefined ? { text: str(a.text, 'text', 2000) } : {}),
        ...(a?.notes !== undefined ? { notes: str(a.notes, 'notes', 2000) } : {}),
      });
      const prompt = promptSeen(body);
      if (body.chat === true) {
        // "Chat about this": decline the questions and talk it over instead.
        await core.chatAboutQuestions(m[1], body.question === undefined ? undefined : str(body.question, 'question', 2000), actor, prompt, ownerAsks(req));
        if (byPerson(req, caller)) markYours(core.registry, m[1]);
        audit(req, 'session.questions.chat', { uid: m[1] });
        return send(res, 200, { ok: true });
      }
      if (body.current) {
        // One question: the one the dialog shows now.
        const current = body.current as { question?: unknown; answer?: unknown };
        await core.answerDialogQuestion(m[1], str(current.question, 'question', 2000), answerOf(current.answer), actor, prompt, ownerAsks(req));
        if (byPerson(req, caller)) markYours(core.registry, m[1]);
        audit(req, 'session.questions', { uid: m[1], count: 1 });
        return send(res, 200, { ok: true });
      }
      if (!Array.isArray(body.answers) || body.answers.length > 8) throw new HttpError(400, 'answers must be a list');
      const answers = body.answers.map(answerOf);
      await core.answerQuestions(m[1], answers, actor, prompt, ownerAsks(req));
      if (byPerson(req, caller)) markYours(core.registry, m[1]);
      audit(req, 'session.questions', { uid: m[1], count: answers.length });
      return send(res, 200, { ok: true });
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/switch$/, async ({ req, res, m }) => {
      const body = await readJson(req);
      const change = {
        ...(body.model !== undefined ? { model: str(body.model, 'model', 80) } : {}),
        ...(body.effort !== undefined ? { effort: str(body.effort, 'effort', 20) } : {}),
      };
      const out = await core.switchLaunch(m[1], change, actorUid(req));
      audit(req, 'session.switch', { uid: m[1], ...change, outcome: out.outcome });
      return send(res, 200, out);
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/mode$/, async ({ req, res, m }) => {
      const mode = str((await readJson(req)).mode, 'mode', 40);
      const out = await core.switchMode(m[1], mode, actorUid(req), ownerAsks(req));
      audit(req, 'session.mode', { uid: m[1], mode, switched: out.switched });
      return send(res, 200, out);
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/settings$/, async ({ req, res, m }) => {
      const setting = (await readJson(req)).setting;
      if (setting !== 'model' && setting !== 'effort' && setting !== 'mode') throw new HttpError(400, 'unknown setting');
      const out = await core.openSettings(m[1], setting, actorUid(req));
      audit(req, 'session.settings', { uid: m[1], setting, outcome: out.outcome });
      return send(res, 200, out);
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/relaunch$/, async ({ req, res, m, caller }) => {
      const body = await readJson(req);
      const change = {
        ...(body.model !== undefined ? { model: str(body.model, 'model', 80) } : {}),
        ...(body.effort !== undefined ? { effort: str(body.effort, 'effort', 20) } : {}),
        ...(body.mode !== undefined ? { mode: str(body.mode, 'mode', 40) } : {}),
      };
      if (body.interrupt !== undefined && typeof body.interrupt !== 'boolean') throw new HttpError(400, 'interrupt must be a boolean');
      const interrupt = body.interrupt === true;
      const out = await core.relaunch(m[1], change, actorUid(req), { interrupt, owner: ownerAsks(req), by: ownerAsks(req) ? 'you' : callerTag(req), ...namedByHub(body) });
      if (byPerson(req, caller)) markYours(core.registry, out.uid);
      audit(req, 'session.relaunch', { uid: m[1], ...change, ...(interrupt ? { interrupt } : {}), window: out.id });
      return send(res, 200, out);
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/interrupt$/, async ({ req, res, m }) => {
      await core.interrupt(m[1], actorUid(req));
      audit(req, 'session.interrupt', { uid: m[1] });
      return send(res, 200, { ok: true });
    }),
    // Forward a session's prompt or attention request to the user's devices (Web Push / APNs).
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/forward$/, async ({ req, res, m }) => {
      const body = await readJson(req);
      const title = body.title === undefined ? undefined : str(body.title, 'title', 200);
      const note = body.note === undefined ? undefined : str(body.note, 'note', 1000);
      if (isUnknown(saysWho(req))) await external.allowClaim();
      const out = await core.forwardPrompt(m[1], { title, note, actorUid: actorUid(req), by: saysWho(req) });
      audit(req, 'session.forward', { uid: m[1], hasAsk: !!out.ask, answerable: out.answerable });
      return send(res, 200, out);
    }),
    // Handoff: the session this device is on, so another device can offer to continue it.
    route('POST', /^\/api\/focus$/, async ({ req, res }) => {
      const body = await readJson(req);
      const key = str(body.key, 'key', 120);
      if (!/^(?:[\w.-]{1,64}\/)?[\w-]{1,40}$/.test(key)) throw new HttpError(400, 'invalid key');
      core.setFocus({ key, device: str(body.device ?? '', 'device', 40).replace(/[^\w .-]/g, '').slice(0, 24) || 'browser', client: str(body.client ?? '', 'client', 40) });
      return send(res, 200, { ok: true });
    }),
    // Unsent composer text, so a draft follows you between devices (server/drafts.ts), and its session to
    // the id a relaunch gave it: a device that hadn't caught up still saves under the old one.
    route('GET', /^\/api\/sessions\/([\w-]{1,40})\/draft$/, ({ req, res, m, caller }) => send(res, 200, { draft: drafts.get(core.draftId(m[1]), signinOf(req, caller)) })),
    route('PUT', /^\/api\/sessions\/([\w-]{1,40})\/draft$/, async ({ req, res, m, caller }) => {
      const body = await readJson(req, MESSAGE_BODY);
      const writer = writerOf(req, caller);
      const text = str(body.text ?? '', 'text', MESSAGE_MAX);
      const uid = core.draftId(m[1]);
      // Nobody ah can name writes over what you've written, or empties it: it'd be gone wherever no page has it open.
      if (writer && writer.by.kind !== 'you' && drafts.yours(uid)) throw new HttpError(403, yoursOnly('change what you’ve written there'), PERSON_ONLY);
      // `over`: the draft it was written over, so another device's it never saw isn't lost to it. Left out, it's written as ever.
      const over = body.over as number | null | undefined;
      if (over !== undefined && over !== null && !Number.isSafeInteger(over)) throw new HttpError(400, 'over must be the time of a draft, or null');
      const unseen = over === undefined ? null : drafts.unseen(uid, over, text, str(body.client ?? '', 'client', 40), writer?.signin);
      if (unseen) throw new HttpError(409, `another draft is there by now, from ${unseen.device}`, 'draft_newer', { draft: unseen });
      const draft = drafts.set(uid, text, str(body.device ?? '', 'device', 40), str(body.client ?? '', 'client', 40), draftParts(body.parts), writer);
      // Words put in your box by anyone else are said to be, there and in the log: from here they're in it, on disk or not.
      if (writer && writer.by.kind !== 'you') audit(req, 'session.draft', { uid, ...(text.trim() ? {} : { cleared: true }) });
      if (!(await drafts.save())) throw new HttpError(500, "the draft couldn't be saved: the host's disk didn't take it");
      return send(res, 200, { draft });
    }),
    route('GET', /^\/api\/prompts$/, ({ res }) => send(res, 200, core.recentPrompts())),
    route('DELETE', /^\/api\/prompts$/, ({ req, res }) => {
      core.clearPrompts();
      audit(req, 'prompts.clear');
      return send(res, 200, { ok: true });
    }),
  ];
}
