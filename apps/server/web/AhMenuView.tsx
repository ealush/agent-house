import { useCallback, useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Header, Menu, MenuItem, MenuSection, Popover, Separator, SubmenuTrigger } from 'react-aria-components';
import { menuRoot, useLevels, useSteady, type AhMenuProps, type MenuAction, type MenuEntry, type MenuSub } from './AhMenu.tsx';
import { ActionSheet } from './sheet.tsx';
import { Icon } from './icons.tsx';
// Nothing of a menu's: it comes with it once the page is idle, instead of with its first load.
import './menuGlide.ts';
import './pressLight.ts';
import './rollDigits.ts';
// "Copy details" and its builder come with it too, fetched ahead while the host is up:
// a failure is exactly when a late part may not be fetchable, and where it hasn't
// arrived there is no button at all, never one that does nothing.
import './CopyDetails.tsx';

// AhMenu's behaviour, on React Aria's Menu (loaded on its own, AhMenu.tsx). Styled by the
// stylesheet's .menu rules, as the hand-built menus were.

function Item({ a, close }: { a: MenuAction; close: () => void }) {
  return (
    <MenuItem
      id={a.id}
      textValue={a.label}
      aria-label={a.ariaLabel}
      isDisabled={a.disabled}
      shouldCloseOnSelect={!a.keepOpen}
      className={`ah-item ${a.danger ? 'danger' : ''} ${a.className ?? ''}`}
      onAction={() => {
        if (!a.keepOpen) close();
        a.onAction();
      }}
    >
      {a.icon}
      <span className={a.labelClassName ?? 'grow'}>
        {a.detail ? (
          <>
            <span>{a.label}</span>
            <span className="menu-item-detail">{a.detail}</span>
          </>
        ) : (
          a.label
        )}
      </span>
      {a.checked && (
        <span className="check" aria-hidden>
          <Icon name="check" size={15} />
        </span>
      )}
      {a.end}
    </MenuItem>
  );
}

/** A line with a second level: a flyout beside it, or (a phone's sheet, `into`) the sheet turns to it. */
function Sub({ e, close, into, left }: { e: MenuSub; close: () => void; into?: (id: string) => void; left?: boolean }) {
  const line = (
    <MenuItem id={e.id} textValue={e.label} shouldCloseOnSelect={false} className="ah-item" data-sub={e.id} data-left={left ? '' : undefined} {...(into ? { onAction: () => into(e.id) } : {})}>
      {e.icon}
      <span className="grow">{e.label}</span>
      <Icon name="chevron-right" size={14} />
    </MenuItem>
  );
  if (into) return line;
  return (
    <SubmenuTrigger>
      {line}
      <Popover shouldSkipAnimation className="ah-menu-popover opens" data-sub="" placement={left ? 'left top' : 'right top'} offset={-2} crossOffset={-6} containerPadding={8}>
        <Behind sub={e.sub} close={close} />
      </Popover>
    </SubmenuTrigger>
  );
}

/** Up from its row's foot: it grows out of its own bottom (styles.css .opens). */
const LOW = { '--open-y': 1 } as CSSProperties;

/** What a flyout holds: drawn while it's open only, so its lines are held from then. */
function Behind({ sub, close }: { sub: MenuEntry[]; close: () => void }) {
  const items = useSteady(sub, 'sub');
  return (
    <Menu className="menu ah-menu" onClose={close}>
      {entries(items, close)}
    </Menu>
  );
}

function entries(items: MenuEntry[], close: () => void, into?: (id: string) => void, left?: boolean): ReactNode {
  return items.map((e, i) => {
    if ('sub' in e) return <Sub key={e.id} e={e} close={close} into={into} left={left} />;
    if ('separator' in e) return <Separator key={`sep-${i}`} className="menu-sep" />;
    if ('section' in e)
      return (
        <MenuSection
          key={e.id}
          id={e.id}
          className={e.className}
          style={e.style}
          aria-label={e.label ?? e.section}
          {...(e.radio ? { selectionMode: 'single' as const, selectedKeys: e.items.filter((a) => a.checked).map((a) => a.id), onSelectionChange: () => {} } : {})}
        >
          {e.section && (
            <Header className={`menu-section-label ${e.labelClassName ?? ''}`} title={e.labelTitle}>
              {e.section}
            </Header>
          )}
          {e.items.map((a) => (
            <Item key={a.id} a={a} close={close} />
          ))}
        </MenuSection>
      );
    // An on/off item is its own one-item group with a selection, so it's a menuitemcheckbox.
    if (e.checked !== undefined)
      return (
        <MenuSection key={e.id} id={`${e.id}-group`} aria-label={e.label} selectionMode="multiple" selectedKeys={e.checked ? [e.id] : []} onSelectionChange={() => {}}>
          <Item a={e} close={close} />
        </MenuSection>
      );
    return <Item key={e.id} a={e} close={close} />;
  });
}

/** Where the button was when its menu opened: the page may still settle around it, and the menu's lines stay under
 *  your finger. A window of another size places it anew; a phone's or tablet's only when it's turned, as its
 *  keyboard makes the window lower too. */
function useStandingPlace(): (button: Element) => DOMRect {
  const stood = useRef<{ rect: DOMRect; size: string } | null>(null);
  return useCallback((button) => {
    const size = 'touch' in document.documentElement.dataset ? `${innerWidth}` : `${innerWidth} ${innerHeight}`;
    if (stood.current?.size !== size) stood.current = { rect: button.getBoundingClientRect(), size };
    return stood.current.rect;
  }, []);
}

export function AhMenuView({ label, trigger, returnFocus, open, onOpenChange, items, sheet, align = 'end', beside, className = '' }: AhMenuProps) {
  // React Aria gives focus back to what had it before the menu opened (the terminal, for a menu
  // opened by a chord). When that can't take it (a row's ···, hidden once its menu is shut),
  // focus would be lost: it goes to the button, or to the menu's `returnFocus`.
  // On the current choice when there is one, as a native menu opens; else the first item.
  const body = useRef<HTMLDivElement>(null);
  const level = useLevels(items);
  const placeOf = useStandingPlace();
  const at = open && !sheet && trigger.current ? placeOf(trigger.current) : undefined;
  // Beside its row: down from the row's top, or near the window's foot up from its bottom.
  const low = !!beside && (at?.bottom ?? 0) > innerHeight / 2;
  // A second level opens to the right, or to the left where the window ends; its line's arrow points there.
  const left = !!at && (beside ? at.right + 260 : align === 'end' ? at.right : at.left + 260) + 260 > innerWidth;
  // The sheet keeps the first level's height when it turns, so the way back is always in one place;
  // a longer list scrolls under it.
  const tall = useRef(0);
  const into = (id: string) => {
    tall.current = Math.max(body.current?.offsetHeight ?? 0, 340);
    level.into(id);
  };
  useEffect(() => {
    const id = requestAnimationFrame(() => body.current?.querySelector<HTMLElement>('[role=menuitemradio][aria-checked=true]')?.focus());
    return () => cancelAnimationFrame(id);
  }, []);
  const close = () => {
    onOpenChange(false);
    window.setTimeout(() => {
      const a = document.activeElement;
      if (a && a !== document.body) return;
      const t = trigger.current;
      const row = t?.closest('.list-row')?.querySelector<HTMLElement>('button.list-row-main, a.list-row-main');
      for (const to of [t?.checkVisibility?.({ visibilityProperty: true }) !== false ? t : null, returnFocus?.current, row]) {
        to?.focus({ preventScroll: true });
        if (to && document.activeElement === to) return;
      }
    }, 60);
  };
  // A sheet isn't React Aria's popover: Escape (a hardware keyboard) closes it here, and focus
  // goes back to the button, as the popover's does. Heard on its way down: the page around the
  // button may keep an open menu's keys to itself (a question's), and it's nobody else's Escape.
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      if (level.sub) level.back();
      else close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [sheet, level.sub?.id]);
  // Back from a second level: on the line it was opened from.
  // React Aria draws a menu's lines a pass after the menu itself, so it may take a frame.
  useEffect(() => {
    if (!level.from || level.sub) return;
    let frame = 0;
    const land = (tries: number) => {
      const line = body.current?.querySelector<HTMLElement>(`[data-sub="${level.from}"]`);
      if (line) line.focus();
      else if (tries) frame = requestAnimationFrame(() => land(tries - 1));
    };
    land(5);
    return () => cancelAnimationFrame(frame);
  }, [level.from, level.sub]);
  // On the page itself: a header or a pane clips what's inside it.
  if (sheet)
    return createPortal(
      <ActionSheet label={label} onClose={close}>
        <Menu
          key={level.sub?.id ?? 'first'}
          ref={body}
          aria-label={level.sub ? `${label}: ${level.sub.label}` : label}
          className={`menu ah-menu sheet ${level.sub ? 'turn-in' : level.from ? 'turn-back' : ''} ${className}`}
          style={level.sub ? { height: tall.current } : undefined}
          // Back from a level, the keyboard goes to its line (below), not to the first.
          autoFocus={level.from && !level.sub ? undefined : 'first'}
          onClose={close}
        >
          {level.sub && (
            <MenuItem id="menu-back" textValue={level.sub.label} aria-label={`Back from ${level.sub.label}`} shouldCloseOnSelect={false} className="ah-item menu-back" onAction={level.back}>
              <Icon name="back" size={18} />
              <span className="grow">{level.sub.label}</span>
            </MenuItem>
          )}
          {entries(level.entries, close, into)}
        </Menu>
      </ActionSheet>,
      menuRoot(trigger),
    );
  const menu = (
    <Menu ref={body} aria-label={label} className={`menu ah-menu ${className}`} autoFocus="first" onClose={close}>
      {entries(items, close, undefined, left)}
    </Menu>
  );
  return (
    <Popover shouldSkipAnimation triggerRef={trigger} isOpen={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())} placement={beside ? (low ? 'right bottom' : 'right top') : `bottom ${align}`} data-align={align} offset={beside ? 12 : 6} containerPadding={8} getTargetRect={placeOf} className="ah-menu-popover opens no-sheet-drag" style={low ? LOW : undefined} UNSTABLE_portalContainer={menuRoot(trigger)} aria-label={label}>
      {menu}
    </Popover>
  );
}
