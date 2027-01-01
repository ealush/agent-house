// A claimed sender's mark: the picture the host chose for what it says it is, drawn as sent.
// This page knows no list of types or intents: whatever path the host resolved is what stands
// here, so a new kind of agent needs no new page. A path that isn't this host's own avatar
// route, or a picture that won't load (an older host, a type it doesn't have), gives way to
// the sender's chosen emoji, and then to nothing: the name and its doubt stand either way.
import { useState } from 'react';
import type { MessageFrom } from '../server/feed/schema.ts';

/** A path this page will draw: the host's own avatar route, nothing a sender could point elsewhere. */
export const avatarSrc = (from: Pick<MessageFrom, 'avatar'>, base = ''): string | null =>
  from.avatar && /^\/api\/avatars\/[\w-]+(?:\/[\w-]+)*\.png$/.test(from.avatar) ? base + from.avatar : null;

export function ClaimedAvatar({ from, base = '', size = 22 }: { from: MessageFrom; base?: string; size?: number }) {
  const [failed, setFailed] = useState<string | null>(null);
  const src = avatarSrc(from, base);
  if (src && failed !== src)
    return <img className="claimed-avatar" src={src} width={size} height={size} alt="" aria-hidden draggable={false} onError={() => setFailed(src)} />;
  return from.icon ? (
    <span className="from-chip-icon" aria-hidden>
      {from.icon}
    </span>
  ) : null;
}
