import type { Overview } from './auth.ts';

export type AuditEntry = Overview['audit'][number];

/** What the security log's events say in Settings. Every event the server writes has its words here (a test holds it). */
export const EVENT_TEXT: Record<string, string> = {
  'auth.signin': 'Signed in',
  'auth.signout': 'Signed out',
  'auth.failed': 'Failed sign-in',
  'auth.passkey_added': 'Passkey added',
  'auth.passkey_removed': 'Passkey removed',
  'auth.code_issued': 'Setup code issued',
  'auth.password_set': 'Master password set',
  'auth.password_removed': 'Master password removed',
  'auth.host_code_issued': 'Code issued for another machine to join',
  'auth.token_created': 'API token created',
  'auth.token_removed': 'API token revoked',
  'session.create': 'Started a session',
  'session.resume': 'Resumed a session',
  'session.kill': 'Terminated a session',
  'session.send': 'Sent a message',
  'session.approve': 'Approved a prompt',
  'session.deny': 'Denied a prompt',
  'session.choose': 'Answered a prompt',
  'session.questions': "Answered an agent's questions",
  'session.interrupt': 'Stopped a turn',
  'session.fork': 'Forked a session',
  'session.relaunch': 'Relaunched a session',
  'session.settings': 'Changed model or effort',
  'session.switch': 'Switched branch',
  'session.branch': 'Created a branch',
  'file.upload': 'Uploaded a file',
  'snapshot.restore': 'Restored a snapshot',
  'snapshot.toggle': 'Turned snapshots on or off',
  'preview.start': 'Started a preview',
  'preview.stop': 'Stopped a preview',
  'prompts.clear': 'Cleared prompt history',
  'search.rebuild': 'Rebuilt the search index',
  'subscription.save': 'Saved a chat subscription',
  'subscription.remove': 'Removed a chat subscription',
  'subscription.default': 'Changed the default subscription',
  'env.save': 'Saved a session variable',
  'env.remove': 'Removed a session variable',
  'system.restart': 'Restarted the server',
  'system.rebuild': 'Rebuilt and restarted',
  'system.uploads.clear': 'Cleared the uploads folder',
  'system.hooks.install': 'Installed agent hooks',
  'system.hooks.uninstall': 'Removed agent hooks',
  'system.desktop.install': 'Added ah to the app launcher',
  'system.desktop.uninstall': 'Removed ah from the app launcher',
  'trust.forget': 'Stopped trusting a folder',
  'worktree.remove': 'Removed a worktree',
  'host.pair': 'Asked for a code to add a machine',
  'host.joined': 'A machine joined',
  'host.change': 'Renamed or paused a machine',
  'host.test': 'Tested a machine',
  'host.revoke': 'Removed a machine',
  'auth.device_added': 'Device added',
  'auth.device_removed': 'Device removed',
  'auth.preview_session': 'Opened a preview',
  'session.answer': 'Answered a prompt',
  'session.gate': 'Answered a sign-in or setup step',
  'session.questions.chat': 'Chose to talk about a question',
  'session.send.failed': 'A message wasn’t sent',
  'session.send-now': 'Sent a queued message at once',
  'session.send-now.failed': 'A queued message wasn’t sent',
  'session.mode': 'Changed what a session may do',
  'session.rename': 'Renamed a session',
  'session.restore': 'Brought back a session',
  'session.forget': 'Forgot a session',
  'session.move': 'Moved a session to another machine',
  'session.space': 'Changed a session’s Space',
  'session.supervision': 'Changed who manages a session',
  'session.supervise': 'Changed who manages a session',
  'session.forward': 'Sent a question to your devices',
  'queue.move': 'Reordered queued messages',
  'queue.remove': 'Removed a queued message',
  'queue.restore': 'Put a message back in the queue',
  'queue.clear': 'Cleared queued messages',
  'chat.send': 'Asked a chat',
  'chat.summarize': 'Asked for a summary',
  'job.create': 'Created a job',
  'job.edit': 'Edited a job',
  'job.pause': 'Paused a job',
  'job.resume': 'Resumed a job',
  'job.cancel': 'Cancelled a job',
  'job.run': 'Started a job',
  'job.ask': 'Asked you to decide',
  'job.decide': 'Decided what a job asked',
  'job.withdraw': 'Withdrew a question',
  'job.resolve': 'Settled a job that was unsure',
  'notice.add': 'Posted a notice',
  'notice.dismiss': 'Dismissed a notice',
  'interruptions.dismiss': 'Dismissed interrupted sessions',
  'interruptions.restore': 'Brought back interrupted sessions',
  'recovery.auto': 'Turned automatic retries on or off',
  'recovery.retry': 'Retried a session',
  'recovery.pause': 'Paused a session’s retries',
  'recovery.resume': 'Resumed a session’s retries',
  'recovery.cancel': 'Cancelled a session’s retries',
  'recovery.control': 'Changed a session’s retries',
  'fleet.mail.send': 'Sent mail between sessions',
  'fleet.mail.ack': 'Marked mail as read',
  'fleet.mail.delete': 'Deleted mail',
  'fleet.task.create': 'Created a task',
  'fleet.task.update': 'Updated a task',
  'fleet.task.delete': 'Deleted a task',
  'fleet.task.restore': 'Brought back a task',
  'note.create': 'Created a note',
  'note.delete': 'Deleted a note',
  'note.export': 'Saved a note as a file',
  'note.handoff': 'Sent a note to an agent',
  'space.create': 'Created a Space',
  'space.rename': 'Renamed a Space',
  'space.remove': 'Removed a Space',
  'space.restore': 'Restored a Space',
  'space.projects': 'Changed a Space’s projects',
  'space.preferences': 'Changed a Space’s preferences',
  'space.memory.save': 'Saved a Space’s memory',
  'space.memory.delete': 'Deleted a Space’s memory',
  'space.knowledge.promote': 'Added to a Space’s memory',
  'space.artifact': 'Added a file to a Space',
  'project.create': 'Created a project',
  'review.approve': 'Marked a layer reviewed',
  'review.accept': 'Accepted a verdict',
  'review.github': 'Reviewed on GitHub',
  'review.stack': 'Started a review',
  'review.pull': 'Opened pull requests',
  'review.link': 'Linked a stack on GitHub',
  'review.remove': 'Removed a review',
  'review.removeLayer': 'Removed a pull request from a review',
  'review.checks.rerun': 'Ran checks again',
  'review.merge': 'Merged a pull request',
  'review.merge-stack': 'Merged a stack',
  'review.close': 'Closed a pull request',
  'review.retarget': 'Changed a pull request’s base',
  'review.ready': 'Marked as ready for review',
  'review.dispatch': 'Sent findings to an agent',
  'review.resolve': 'Resolved a finding',
  'terminal.open': 'Opened a terminal',
  'terminal.run': 'Ran a command in a terminal',
  'terminal.type': 'Typed a command in a terminal',
  'terminal.close': 'Closed a terminal',
  'file.mkdir': 'Created a folder',
  'checkout.pin': 'Kept or released a checkout',
  'checkout.check': 'Checked a checkout',
  'checkout.recreate': 'Restored a checkout',
  'checkout.remove': 'Removed a checkout',
  'checkout.change': 'Changed a checkout',
  'checkouts.gc': 'Cleaned up checkouts',
  'worktree.remove-bulk': 'Removed worktrees',
  'kept.remove': 'Removed kept work',
  'migration.start': 'Started moving a session',
  'migration.receive': 'Received a session',
  'migration.restore': 'Brought back a moved session',
  'migration.rollback': 'Undid a move',
  'migration.retry': 'Retried a move',
  'migration.cancel': 'Cancelled a move',
  'portable.export': 'Exported a conversation',
  'portable.continue': 'Continued with another agent',
  'portable.retry': 'Retried continuing with another agent',
  'portable.cancel': 'Cancelled continuing with another agent',
  'voice.dictate': 'Dictated',
  'voice.refine': 'Cleaned up dictation',
  'voice.speak': 'Read text aloud',
  'voice.settings': 'Changed voice settings',
  'push.subscribe': 'Turned on notifications in a browser',
  'push.unsubscribe': 'Turned off notifications in a browser',
  'push.apns.register': 'Turned on notifications on a device',
  'push.apns.unregister': 'Turned off notifications on a device',
  'push.relay.register': 'Turned on notifications on a device',
  'push.relay.unregister': 'Turned off notifications on a device',
  'push.relay.test': 'Sent a test notification',
  'harnesses.add': 'Added an agent',
  'harnesses.remove': 'Removed an agent',
  'harnesses.hide': 'Hid an agent',
  'harnesses.show': 'Showed an agent',
  'harnesses.check': 'Checked agent versions',
  'search.enable': 'Turned on search',
  'search.disable': 'Turned off search',
  'system.update': 'Started an update',
  'system.update.house': 'Started an update of every machine',
  'system.logging.on': 'Turned on logging',
  'system.logging.off': 'Turned off logging',
  'system.logging.bundle': 'Collected logs',
  'system.screen-audit.clear': 'Cleared the screen audit',
};

const PAST: Record<string, string> = { add: 'added', cancel: 'cancelled', create: 'created', delete: 'deleted', dismiss: 'dismissed', edit: 'edited', export: 'exported', forget: 'forgotten', merge: 'merged', move: 'moved', pause: 'paused', remove: 'removed', rename: 'renamed', restore: 'restored', resume: 'resumed', save: 'saved', send: 'sent', start: 'started', update: 'updated' };
/** An event from a newer host still reads as words: "job.create" → "Job created". */
export const eventText = (e: string) => EVENT_TEXT[e] ?? (e.charAt(0).toUpperCase() + e.slice(1)).replace(/\.(\w+)$/, (_, v: string) => ` ${PAST[v] ?? v}`).replace(/[._-]+/g, ' ');

/** The log's own names for where something came from, in words. An address or a person's sign-in stays as it is. */
const PLAIN: Record<string, string> = { local: 'this host', '127.0.0.1': 'this host', '::1': 'this host', '::ffff:127.0.0.1': 'this host', native: 'the app', startup: 'this host', 'host CLI': 'this host' };
const plain = (said: unknown) => (typeof said === 'string' ? (PLAIN[said] ?? said.replace(/^passkey:/, 'passkey ').replace(/^device /, '')) : said);

/** What kind of caller asked (`Asker`, server/http.ts): `from` can't tell a browser on this machine from a shell on it. */
function askedBy(asker: unknown): string | null {
  const a = (asker && typeof asker === 'object' ? asker : {}) as { kind?: string; device?: string | null; name?: string; uid?: string; title?: string };
  switch (a.kind) {
    case 'person': return a.device ?? 'you, signed in';
    case 'preview': return a.device ?? 'a preview in the app';
    case 'session': return a.uid ? `session “${a.title ?? a.uid}”` : 'a session';
    case 'terminal': return 'the command line';
    case 'token': return a.name ? `API token “${a.name}”` : 'API token';
    case 'open': return 'sign-in off';
    case 'unknown': return 'unknown caller';
    default: return null;
  }
}

/** Who or what an entry of the security log is about. */
export const whose = (a: AuditEntry) => [askedBy(a.asker), a.device, a.label, plain(a.via), a.reason, plain(a.from), plain(a.by)].filter(Boolean).join(' · ');

/** The log with the same thing over and over as one line: its newest time, and how often in a row. */
export function inARow(audit: AuditEntry[]): Array<{ a: AuditEntry; n: number }> {
  const runs: Array<{ a: AuditEntry; n: number }> = [];
  for (const a of audit) {
    const last = runs.at(-1);
    if (last && last.a.event === a.event && whose(last.a) === whose(a)) last.n++;
    else runs.push({ a, n: 1 });
  }
  return runs;
}
