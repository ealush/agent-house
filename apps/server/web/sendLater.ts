// "Send later": the quick times a message to a session can wait for, as the app's Send Later
// sheet offers them (apps/ios Models/SendLater.swift). Pure: the clock is a parameter.
import { localInput } from './jobDraft.ts';

export type LaterChoice = { id: string; label: string; at: number };

const atHour = (from: Date, days: number, hour: number) => {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
};

/** In an hour; this evening (6 pm) while it is before 5 pm; tomorrow morning (9 am); Monday morning from Friday on. */
export function laterChoices(now: Date): LaterChoice[] {
  const t = Math.floor(now.getTime() / 1000);
  const out: LaterChoice[] = [{ id: 'hour', label: 'In an hour', at: t + 3600 }];
  if (now.getHours() < 17) out.push({ id: 'evening', label: 'This evening', at: atHour(now, 0, 18) });
  out.push({ id: 'tomorrow', label: 'Tomorrow morning', at: atHour(now, 1, 9) });
  const day = now.getDay();
  if (day === 5 || day === 6 || day === 0) out.push({ id: 'monday', label: 'Monday morning', at: atHour(now, (8 - day) % 7 || 1, 9) });
  return out;
}

/** The field's value for a choice (datetime-local, this device's time). */
export const laterInput = (at: number) => localInput(at);

/** The job that sends `text` to `uid` at `at`: done once the agent has it, and it says so when it lands. */
export function sendLaterRequest(uid: string, title: string, text: string, at: number) {
  const first = text.split('\n').map((l) => l.trim()).find(Boolean) ?? 'Message';
  return {
    name: `Send to ${title}: ${first}`.slice(0, 120),
    action: { kind: 'send' as const, target: uid, text },
    trigger: { kind: 'at' as const, at },
    policy: { until: 'delivered', notify: true },
  };
}
