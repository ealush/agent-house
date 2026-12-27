import type { ReactNode } from 'react';

/**
 * A page's title with the brand's full stop, and what you can do there at its end. `detail` is for
 * something that changes (counts, a date range), never for what the page is: that belongs in its
 * empty state.
 */
export function PageHead({ title, detail, children }: { title: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="grow">
        <h1 className="page-title">
          {title}
          <span className="period">.</span>
        </h1>
        {detail && <p className="tagline">{detail}</p>}
      </div>
      {children && <div className="page-acts">{children}</div>}
    </header>
  );
}
