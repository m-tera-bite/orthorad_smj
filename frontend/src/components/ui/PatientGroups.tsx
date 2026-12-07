import { ReactNode, useEffect, useRef, useState } from "react";

/** Shared by the staff Pacientes page and the partner portal's Pacientes. */

export interface GroupablePatient {
  patient_name: string;
  last_appointment: string | null;
  services?: string[];
}

export type PatientSort = "date_desc" | "date_asc" | "name_asc" | "name_desc";

const SORT_LABELS: Record<PatientSort, string> = {
  date_desc: "Cita más reciente",
  date_asc: "Cita más antigua",
  name_asc: "Nombre (A–Z)",
  name_desc: "Nombre (Z–A)",
};

const MONTHS = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

function dayKey(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** "12 de Diciembre" — with the year only when it isn't the current one. */
function dayLabel(iso: string) {
  const d = new Date(iso);
  const base = `${d.getDate()} de ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === new Date().getFullYear() ? base : `${base} de ${d.getFullYear()}`;
}

function initial(name: string) {
  const c = name.trim().normalize("NFD").replace(/[̀-ͯ]/g, "").charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : "#";
}

export interface PatientGroup<T> {
  key: string;
  label: string;
  items: T[];
}

/** Sorts patients and splits them into groups: by the day of their latest
 * appointment when sorting by date, by first letter when sorting by name. */
export function groupPatients<T extends GroupablePatient>(patients: T[], sort: PatientSort): PatientGroup<T>[] {
  const byDate = sort.startsWith("date");
  const dir = sort.endsWith("desc") ? -1 : 1;
  const sorted = [...patients].sort((a, b) => {
    if (byDate) {
      const ta = a.last_appointment ? Date.parse(a.last_appointment) : 0;
      const tb = b.last_appointment ? Date.parse(b.last_appointment) : 0;
      if (ta !== tb) return (ta - tb) * dir;
      return a.patient_name.localeCompare(b.patient_name, "es");
    }
    return a.patient_name.localeCompare(b.patient_name, "es", { sensitivity: "base" }) * dir;
  });

  const groups: PatientGroup<T>[] = [];
  for (const p of sorted) {
    const key = byDate
      ? (p.last_appointment ? dayKey(p.last_appointment) : "none")
      : initial(p.patient_name);
    const label = byDate
      ? (p.last_appointment ? dayLabel(p.last_appointment) : "Sin citas")
      : key;
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(p);
    else groups.push({ key, label, items: [p] });
  }
  return groups;
}

/** Patients that requested at least one of the selected services. */
export function filterByServices<T extends GroupablePatient>(patients: T[], selected: string[]): T[] {
  if (selected.length === 0) return patients;
  return patients.filter((p) => (p.services ?? []).some((s) => selected.includes(s)));
}

export function allServices(patients: GroupablePatient[]): string[] {
  const set = new Set<string>();
  patients.forEach((p) => (p.services ?? []).forEach((s) => set.add(s)));
  return [...set].sort((a, b) => a.localeCompare(b, "es"));
}

/** Big, faint day (or letter) heading with a rule, above each group. */
export function GroupSeparator({ label, count, noun }: { label: string; count: number; noun: [string, string] }) {
  return (
    <div className="flex items-center gap-4 pt-2">
      <h2 className="font-montserrat font-bold text-[30px] leading-none text-primary/25 whitespace-nowrap">
        {label}
      </h2>
      <div className="flex-1 h-px bg-primary/15" />
      <span className="text-text/40 font-quicksand text-xs whitespace-nowrap">
        {count} {count === 1 ? noun[0] : noun[1]}
      </span>
    </div>
  );
}

/** Sort select + services filter, shown next to the search box. */
export function PatientToolbar({
  sort,
  onSort,
  services,
  selected,
  onSelected,
}: {
  sort: PatientSort;
  onSort: (s: PatientSort) => void;
  services: string[];
  selected: string[];
  onSelected: (s: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const control =
    "border border-divider rounded-[10px] bg-white text-text font-quicksand text-sm px-3 py-2.5 focus:outline-none focus:border-secondary";
  const toggle = (s: string) =>
    onSelected(selected.includes(s) ? selected.filter((x) => x !== s) : [...selected, s]);

  return (
    <div className="flex items-center gap-3 flex-wrap">
      <label className="flex items-center gap-2 text-text/70 font-quicksand text-sm">
        Ordenar por
        <select value={sort} onChange={(e) => onSort(e.target.value as PatientSort)} className={control}>
          {(Object.keys(SORT_LABELS) as PatientSort[]).map((k) => (
            <option key={k} value={k}>{SORT_LABELS[k]}</option>
          ))}
        </select>
      </label>

      <div className="relative" ref={ref}>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className={`${control} flex items-center gap-2 ${selected.length ? "border-secondary text-primary" : ""}`}
          aria-expanded={open}
        >
          {selected.length === 0
            ? "Todos los servicios"
            : selected.length === 1
              ? selected[0]
              : `${selected.length} servicios`}
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" className="text-text/50">
            <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
        {open && (
          <div className="absolute z-30 mt-1 w-72 bg-white border border-divider rounded-[10px] shadow-lg py-2 max-h-80 overflow-y-auto">
            {services.length === 0 ? (
              <p className="px-4 py-2 text-text/50 font-quicksand text-sm">Sin servicios registrados</p>
            ) : (
              services.map((s) => (
                <label key={s} className="flex items-center gap-3 px-4 py-1.5 cursor-pointer hover:bg-background font-quicksand text-sm text-text">
                  <input
                    type="checkbox"
                    checked={selected.includes(s)}
                    onChange={() => toggle(s)}
                    className="accent-[#3f6e7a] w-4 h-4 flex-shrink-0"
                  />
                  {s}
                </label>
              ))
            )}
            {selected.length > 0 && (
              <button
                type="button"
                onClick={() => onSelected([])}
                className="w-full text-left px-4 pt-2 mt-1 border-t border-divider text-secondary font-quicksand text-xs underline"
              >
                Quitar filtro de servicios
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** One group: separator + card grid. */
export function PatientGroupSection({
  label,
  count,
  noun,
  children,
}: {
  label: string;
  count: number;
  noun: [string, string];
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4">
      <GroupSeparator label={label} count={count} noun={noun} />
      <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))" }}>
        {children}
      </div>
    </section>
  );
}
