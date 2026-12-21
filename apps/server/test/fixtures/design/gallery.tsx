// Standalone Vite entry for test/ui/design-gallery.test.ts. No production route.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import '@fontsource-variable/rubik';
import '@fontsource-variable/jetbrains-mono';
import '../../../web/tokens.css';
import '../../../web/styles.css';
import '../../../web/site-theme.css';
import './gallery.css';
import { Icon } from '../../../web/icons.tsx';
import { QueueCount, StateLabel, StatusPill } from '../../../web/states.tsx';
import { Pressable } from '../../../web/Pressable.tsx';
import { initTheme, setThemeMode, getResolved } from '../../../web/theme.ts';
import { installCaretDirection } from '../../../web/caretDir.ts';
import type { StatusLabel } from '../../../web/statusColors.ts';

initTheme();
installCaretDirection();

function Gallery() {
  const [light, setLight] = useState(getResolved() === 'light');
  const [hebrew, setHebrew] = useState(false);
  const line = hebrew ? 'בדוק גם את timeout בקובץ payments.ts' : 'Check the timeout in payments.ts too.';
  const sample = (name: string, states: StatusLabel[]) => (
    <section>
      <h2>{name}</h2>
      <div className="samples">{states.map((label) => <StateLabel key={label} label={label} />)}</div>
    </section>
  );
  return (
    <main className="design-gallery">
      <header>
        <h1>Agent House<span className="period">.</span></h1>
        <Pressable className="btn" aria-pressed={light} onClick={() => {
          setLight(!light);
          setThemeMode(light ? 'dark' : 'light');
        }}>Light</Pressable>
        <Pressable className="btn" aria-pressed={hebrew} onClick={() => setHebrew(!hebrew)}>Hebrew</Pressable>
      </header>
      <div className="gallery-surface">
        {sample('Session', ['needs you', 'working', 'limited', 'done', 'new output', 'idle', 'ended'])}
        {sample('Delivery', ['sending', 'queued', 'checking delivery', 'failed', 'delivered'])}
        {sample('Connection and errors', ['offline', 'unavailable', 'error'])}
        <section>
          <h2>Inbox</h2>
          <div className="sample-row">
            <div><strong>Sign-in storage</strong><div dir="auto">{hebrew ? 'איפה לשמור את נתוני ההתחברות?' : 'Where should we store sign-in sessions?'}</div></div>
            <StatusPill w={{ status: 'waiting', agent: 'claude' }} />
          </div>
          <div className="sample-row">
            <div><strong>Payments review</strong><div>studio · orbit-api</div></div>
            <div className="samples"><StatusPill w={{ status: 'busy', agent: 'claude' }} /><QueueCount count={1} /></div>
          </div>
        </section>
        <section>
          <h2>Message</h2>
          <div className="sample-field">
            <textarea key={line} aria-label="Message" defaultValue={line} rows={2} />
            <div><Icon name="file" size={16} /><code>payments.ts</code></div>
          </div>
        </section>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Gallery />);
