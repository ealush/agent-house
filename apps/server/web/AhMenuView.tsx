import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Header, Menu, MenuItem, MenuSection, Popover, Separator } from 'react-aria-components';
import type { AhMenuProps, MenuAction, MenuEntry } from './AhMenu.tsx';
import { ActionSheet } from './sheet.tsx';

// AhMenu's behaviour, on React Aria's Menu (loaded on its own, AhMenu.tsx). Styled by the
// stylesheet's .menu rules, as the hand-built menus were.

function Item({ a, close }: { a: MenuAction; close: () => void }) {
  return (
    <MenuItem
      id={a.id}
      textValue={a.label}
      aria-label={a.ariaLabel}
      isDisabled={a.disabled}
      className={`ah-item ${a.danger ? 'danger' : ''} ${a.className ?? ''}`}
      onAction={() => {
        close();
        a.onAction();
      }}
    >
      {a.icon}
      <span className={a.labelClassName ?? 'grow'}>{a.label}</span>
      {a.checked !== undefined && a.checked && (
        <span className="check" aria-hidden>
          ✓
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
        <MenuSection key={e.id} id={e.id} className={e.className} style={e.style} aria-label={e.section}>
          <Header className="menu-section-label">{e.section}</Header>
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

export function AhMenuView({ label, trigger, open, onOpenChange, items, sheet, className = '' }: AhMenuProps) {
  const close = () => onOpenChange(false);
  // A sheet isn't React Aria's popover: Escape (a hardware keyboard) closes it here, and focus
  // goes back to the button, as the popover's does.
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      onOpenChange(false);
      trigger.current?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheet]);
  const menu = (
    <Menu aria-label={label} className={`menu ah-menu ${sheet ? 'sheet' : ''} ${className}`} autoFocus="first" onClose={close}>
      {entries(items, close)}
    </Menu>
  );
  // On the page itself: a header or a pane clips what's inside it.
  if (sheet) return createPortal(<ActionSheet label={label} onClose={close}>{menu}</ActionSheet>, document.body);
  return (
    <Popover triggerRef={trigger} isOpen={open} onOpenChange={onOpenChange} placement="bottom end" offset={6} containerPadding={8} className="ah-menu-popover" aria-label={label}>
      {menu}
    </Popover>
  );
}
