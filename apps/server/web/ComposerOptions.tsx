import { memo, useEffect, useMemo, useState } from 'react';
import { COMING, effortName, Popover } from './ModelPicker.tsx';
import { Icon } from './icons.tsx';
import { partOf } from './part.tsx';
import { useCommand } from './shortcuts.tsx';
import type { Launch } from './useLaunch.ts';

// What it opens loads once the page is idle. Opened before that, the menu is there at once, and has the keys, and fills as it comes.
const SettingsMenu = partOf(() => import('./pickerPages.tsx').then((m) => m.SettingsMenu));

export type Section = 'settings' | 'model' | 'effort' | 'permissions';

/** What a session has to choose: a model, an effort, permissions. */
export const offers = ({ preset, models, levels }: Pick<Launch, 'preset' | 'models' | 'levels'>) => ({
  model: !!preset && !!(models.length || preset.modelArgs || preset.settingsCommands?.model),
  effort: !!preset && !!(levels.length || preset.settingsCommands?.effort),
  modes: (preset?.modes?.length ?? 0) > 1,
});

/** Whether a session has settings to show (the box's options button lists them). */
export const hasSettings = (launch: Pick<Launch, 'preset' | 'models' | 'levels'>): boolean => Object.values(offers(launch)).some(Boolean);

/** What the box's placeholder says a message goes out with (the app's): the model, and the effort, once chosen. */
export function inForce({ modelLabel, effort }: Pick<Launch, 'modelLabel' | 'effort'>): string[] {
  return [modelLabel, effort ? effortName(effort) : null].filter((v): v is string => !!v);
}

/**
 * The box's one options button, and its menu: each setting with what it's at, and what the session
 * committed; over your words, on the box, as all it opens.
 */
export const ComposerOptions = memo(function ComposerOptions({ launch, settings, commits, onCommits, active, open, onOpen, short }: { launch: Launch; /** The session has any to choose. */ settings: boolean; commits: number; onCommits: () => void; active: boolean; open: boolean; onOpen: (open: boolean) => void; /** No room for what it's at: its button is the sign alone. */ short: boolean }) {
  const [section, setSection] = useState<Section>('settings');
  const held = useMemo(() => ({ open, set: onOpen }), [open, onOpen]);
  const show = (to: Section) => {
    setSection(to);
    onOpen(true);
  };
  const has = offers(launch);
  useCommand('pick-model', () => show('model'), settings && active && has.model);
  useCommand('pick-effort', () => show('effort'), settings && active && has.effort);
  useEffect(() => {
    if (!open) setSection('settings');
  }, [open]);
  if (!settings && !commits) return null;

  const values = settings ? inForce(launch) : [];
  return (
    <Popover className="icon-btn composer-options-btn" name={['Session settings', values.join(', ')].filter(Boolean).join(': ')} title={settings ? ['Model, effort and permissions', values.join(', ')].filter(Boolean).join('\n') : 'Commits'} label={!short && values.length ? <span>{values.join(' · ')}</span> : <Icon name="sliders" size={18} />} keepFocus dialog="Session settings" held={held}>
      {() => (
        <SettingsMenu meanwhile={COMING} sorry="picker" launch={launch} settings={settings} commits={commits} onCommits={onCommits} section={section} onSection={setSection} close={() => onOpen(false)} />
      )}
    </Popover>
  );
});
