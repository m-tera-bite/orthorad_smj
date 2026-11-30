import type { CSSProperties } from "react";

/**
 * Lists an appointment's services one per line (never truncated), so a
 * multi-service appointment is readable without hovering. `names` comes from
 * the API's `service_list`; `fallback` is the joined `service_name`, used if
 * an older response has no list.
 */
export function ServiceLines({ names, fallback }: { names?: string[]; fallback?: string }) {
  const list = names?.length ? names : fallback ? [fallback] : [];
  if (list.length <= 1) return <span className="leading-snug">{list[0] ?? "—"}</span>;
  return (
    <ul className="space-y-1">
      {list.map((name, i) => (
        <li key={i} className="flex items-start gap-1.5 leading-snug">
          <span aria-hidden className="mt-[0.45em] w-1 h-1 rounded-full bg-secondary flex-shrink-0" />
          <span>{name}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Alternating band per appointment: every other appointment gets a faint
 * warm tint plus a stronger strip on its left edge, so it's clear which
 * lines (e.g. several services) belong to the same appointment.
 * `highlight` (e.g. an in-progress appointment) overrides the tint.
 *
 * `row` goes on the <tr> (or row <div>); `strip` on the row's first cell —
 * browsers don't reliably paint box-shadow on <tr> itself.
 */
export function appointmentBand(index: number, highlight?: string) {
  const banded = index % 2 === 1;
  const stripColor = highlight
    ? "rgba(63,110,122,0.55)"
    : banded
      ? "rgba(160,103,58,0.45)"
      : "transparent";
  const row: CSSProperties = {
    backgroundColor: highlight ?? (banded ? "rgba(207,172,140,0.17)" : "#ffffff"),
  };
  const strip: CSSProperties = { boxShadow: `inset 3px 0 0 ${stripColor}` };
  return { row, strip };
}

/** Table-row classes: top-align cells so the date/patient line up with the
 * first service, and keep a thin divider between appointments. */
export const appointmentRowClass = "[&>td]:align-top border-b border-divider/70 last:border-b-0";
