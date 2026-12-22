import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Header, Menu, MenuItem, MenuSection, Popover, Separator } from 'react-aria-components';
import { menuRoot, type AhMenuProps, type MenuAction, type MenuEntry } from './AhMenu.tsx';
import { ActionSheet } from './sheet.tsx';
import { Icon } from './icons.tsx';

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

function entries(items: MenuEntry[], close: () => void): ReactNode {
  return items.map((e, i) => {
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

export function AhMenuView({ label, trigger, returnFocus, open, onOpenChange, items, sheet, className = '' }: AhMenuProps) {
  // React Aria gives focus back to what had it before the menu opened (the terminal, for a menu
  // opened by a chord). When that can't take it (a row's ···, hidden once its menu is shut),
  // focus would be lost: it goes to the button, or to the menu's `returnFocus`.
  // On the current choice when there is one, as a native menu opens; else the first item.
  const body = useRef<HTMLDivElement>(null);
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
  // goes back to the button, as the popover's does.
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheet]);
  const menu = (
    <Menu ref={body} aria-label={label} className={`menu ah-menu ${sheet ? 'sheet' : ''} ${className}`} autoFocus="first" onClose={close}>
      {entries(items, close)}
    </Menu>
  );
  if (sheet) return createPortal(<ActionSheet label={label} onClose={close}>{menu}</ActionSheet>, menuRoot(trigger));
  return (
    <Popover triggerRef={trigger} isOpen={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())} placement="bottom end" offset={6} containerPadding={8} className="ah-menu-popover no-sheet-drag" UNSTABLE_portalContainer={menuRoot(trigger)} aria-label={label}>
      {menu}
    </Popover>
  );
}
