import type { ReactNode } from "react";
import "./Brand.css";

export interface BrandProps {
  /** Product/app title. */
  title: string;
  /** Optional tagline shown under the title. */
  tag?: string;
  /** Optional logo glyph or node shown to the left. */
  logo?: ReactNode;
}

/** App identity block: logo glyph + title + tagline. Sits at the left of a top bar. */
export function Brand({ title, tag, logo }: BrandProps) {
  return (
    <div className="ds-brand">
      {logo != null && <span className="ds-brand__logo">{logo}</span>}
      <div>
        <h1 className="ds-brand__title">{title}</h1>
        {tag && <p className="ds-brand__tag">{tag}</p>}
      </div>
    </div>
  );
}
