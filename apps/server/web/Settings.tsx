import { Fragment, Suspense, lazy, useEffect, useLayoutEffect } from 'react';
import { NotifySettings } from './NotifyDialog.tsx';
import { Security } from './Security.tsx';
import { SubscriptionsPanel } from './Subscriptions.tsx';
import { EnvironmentPanel } from './Environment.tsx';
import { SpacesPanel } from './SpacesSettings.tsx';
import { HostsPanel } from './HostsSettings.tsx';
import { VoicePanel } from './Voice.tsx';
import type { State } from './api.ts';

// Settings with a side panel (its sections: settingsMenu.ts). Sections are hash-addressable
// (#settings/subscriptions) so anything in the app can link straight at one.
import { SearchSettingsPanel } from './SearchSettings.tsx';
import { AppearancePanel } from './Appearance.tsx';
import { SystemPanel } from './System.tsx';
import { AgentsPanel } from './AgentsSettings.tsx';
import { ShortcutsPanel } from './CommandPalette.tsx';
import { Glide } from './Glide.tsx';
import { Icon } from './icons.tsx';
import { PageHead } from './PageTitle.tsx';
import { openSection, placeSettingsScroll, sectionHash, useSectionPart, type Section } from './settingsMenu.ts';
import { GROUPS, sectionsOf } from './settingsSections.ts';
import { getMode } from './theme.ts';
import { themeInUse } from './themeName.ts';
const StoragePanel = lazy(() => import('./Storage.tsx'));
const OutsideAgentsPanel = lazy(() => import('./OutsideAgents.tsx').then((m) => ({ default: m.OutsideAgentsPanel })));

/**
 * `phone`: iOS Settings' shape. Bare #settings is the list of sections, grouped and
 * tiled; a section is a page of its own, named in the sheet's bar with Back to the
 * list (App.tsx). On a desktop bare #settings is the first section, beside the same list.
 */
export function Settings({ onLocked, onNotifyChange, phone = false, features, state }: { onLocked: () => void; onNotifyChange: (active: boolean) => void; phone?: boolean; features?: Record<string, number>; state?: State | null }) {
  const named = useSectionPart();
  const sections = sectionsOf(features);
  const part = sections.some((s) => s.id === named) ? named : null;
  const section: Section = part ?? 'appearance';

  // In a narrow desktop window the sections are one row that scrolls: the one you're on stays in view.
  useEffect(() => {
    document.querySelector('.settings-nav .nav-item.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [section]);

  const go = (id: Section) => {
    location.hash = sectionHash(id);
  };
  useLayoutEffect(() => {
    if (phone) placeSettingsScroll(part);
  }, [phone, part]);

  if (phone && !part) return <SettingsList sections={sections} />;

  return (
    <div className={`page settings ${phone ? 'settings-page' : ''}`} data-title="Settings">
      {!phone && <PageHead title="Settings" />}

      <div className="settings-body">
        {!phone && <nav className="settings-nav" aria-label="Settings sections" data-rove>
          <Glide match=".nav-item.on" className="side-glide" />
          {GROUPS.map((g) => (
            <Fragment key={g}>
              <h2 className="settings-nav-name">{g}</h2>
              {sections.filter((s) => s.group === g).map((s) => (
                <button key={s.id} className={`nav-item ${section === s.id ? 'on' : ''}`} aria-current={section === s.id ? 'page' : undefined} title={s.detail} onClick={() => go(s.id)}>
                  <Icon name={s.icon} />
                  <span className="grow">{s.label}</span>
                </button>
              ))}
            </Fragment>
          ))}
        </nav>}

        <div className="settings-content">
          {section === 'security' && <Security onLocked={onLocked} />}
          {section === 'hosts' && state && <HostsPanel state={state} />}
          {section === 'appearance' && <AppearancePanel narrow={phone} host={!!state?.omarchy} />}
          {section === 'shortcuts' && <ShortcutsPanel />}
          {section === 'notifications' && (
            <div className="sec-card">
              <h2 className="sr-only">Notifications</h2>
              <NotifySettings onChange={onNotifyChange} />
            </div>
          )}
          {section === 'agents' && <AgentsPanel />}
          {section === 'outside-agents' && <Suspense fallback={<p className="hint">Loading outside agents…</p>}><OutsideAgentsPanel /></Suspense>}
          {section === 'subscriptions' && <SubscriptionsPanel />}
          {section === 'voice' && <VoicePanel features={features} />}
          {section === 'environment' && <EnvironmentPanel />}
          {section === 'spaces' && <SpacesPanel />}
          {section === 'search' && <SearchSettingsPanel />}
          {section === 'storage' && <Suspense fallback={<p className="hint">Loading storage…</p>}><StoragePanel state={state} /></Suspense>}
          {section === 'system' && <SystemPanel features={features} />}
        </div>
      </div>
    </div>
  );
}

/** Each section's tile, as iOS Settings colors its icons: one saturated color in both themes
 *  (the theme's pastel status colors left a white glyph at 1.7:1 in the dark), each at least
 *  3:1 under white. */
const TILE: Record<Section, string> = {
  appearance: '#d6336c',
  shortcuts: '#636b7a',
  notifications: '#d93a3a',
  security: '#1a73e8',
  hosts: '#3a5bc7',
  agents: '#c26a0a',
  'outside-agents': '#7b3fc4',
  subscriptions: '#1e8e4e',
  voice: '#7b3fc4',
  environment: '#636b7a',
  spaces: '#0f7c8a',
  search: '#636b7a',
  storage: '#636b7a',
  system: '#636b7a',
};

function SettingsList({ sections }: { sections: ReturnType<typeof sectionsOf> }) {
  const theme = getMode();
  return (
    <div className="page settings settings-list" data-title="Settings">
      {GROUPS.map((g) => (
        <section key={g} className="ios-group">
          <h2 className="ios-group-name">{g}</h2>
          <ul className="ios-list">
            {sections.filter((s) => s.group === g).map((s) => (
              <li key={s.id}>
                <button className="ios-row" onClick={() => openSection(s.id)}>
                  <span className="ios-tile" style={{ background: TILE[s.id] }}>
                    <Icon name={s.icon} size={16} />
                  </span>
                  <span className="ios-words">
                    <span className="ios-label">{s.label}</span>
                    {s.id === 'appearance' && <span className="ios-value">{themeInUse(theme).name}</span>}
                  </span>
                  <span className="ios-chevron" aria-hidden>
                    <Icon name="back" size={16} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
