import { createContext, useContext } from 'react';
import { Icon, type IconName } from './icons.tsx';

/** The device as a small picture of its kind (api.ts deviceName: iPhone, iPad, Android, Mac, Linux…). */
const deviceIcon = (device: string): IconName => (/iphone|android|phone/i.test(device) ? 'phone' : /ipad|tablet/i.test(device) ? 'tablet' : 'computer');

/**
 * Handoff, like Apple's: the session you were just using on another device, for a quarter of an
 * hour. Its own row says so wherever it's listed, and opening the row continues it here; its menu
 * stops the row saying it. Nothing moves when it comes or goes.
 */
export type Handoff = { key: string; device: string; dismiss: () => void };
export const HandoffContext = createContext<Handoff | null>(null);

/** Beside a session's title: the device it was last used on. `words`: "From iPad" too, where there's room. */
export function FromDevice({ session, words = false }: { session: string; words?: boolean }) {
  const h = useContext(HandoffContext);
  if (h?.key !== session) return null;
  return (
    <span className="from-device" title={`Continue from ${h.device}`}>
      <Icon name={deviceIcon(h.device)} size={14} />
      <span className={words ? undefined : 'sr-only'}>From {h.device}</span>
    </span>
  );
}
