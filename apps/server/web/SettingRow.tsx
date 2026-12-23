import type { ReactNode } from 'react';

/** A setting on a line: what it is at the start, its control at the end; the control goes under it where they don't both fit. */
export function SettingRow({ name, sub, children }: { name: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-row">
      <div className="stack">
        <span className="name">{name}</span>
        {sub && <span className="sub">{sub}</span>}
      </div>
      {children}
    </div>
  );
}
