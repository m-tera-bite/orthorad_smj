import type { ReactNode } from "react";
import axios from "axios";
import type { ListedFile } from "@/components/ui/ReportFileList";

/** Error text from an API failure: the server's `detail`, the first field
 * error, or a fallback. */
export function apiError(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as Record<string, unknown> | undefined;
    if (data && typeof data.detail === "string") return data.detail;
    const first = data && Object.values(data)[0];
    if (typeof first === "string") return first;
    if (Array.isArray(first) && typeof first[0] === "string") return first[0];
  }
  return fallback;
}

export function ModalShell({
  title,
  onClose,
  busy,
  wide,
  children,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(92,51,23,0.4)" }}
      onClick={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div
        className={`bg-background-alt rounded-[10px] w-full ${wide ? "max-w-2xl" : "max-w-md"} max-h-[90vh] flex flex-col overflow-hidden shadow-xl`}
      >
        <div className="bg-primary px-6 py-4 flex items-center justify-between flex-shrink-0">
          <h2 className="text-white font-montserrat font-bold text-[17px]">{title}</h2>
          <button
            onClick={onClose}
            disabled={busy}
            aria-label="Cerrar"
            className="text-white/70 hover:text-white transition-colors text-xl leading-none disabled:opacity-50"
          >
            ×
          </button>
        </div>
        <div className="p-6 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

/** Checkbox list of report files; the extension always stays visible. */
export function FilePicker({
  files,
  selected,
  onChange,
}: {
  files: Pick<ListedFile, "id" | "original_name">[];
  selected: number[];
  onChange: (ids: number[]) => void;
}) {
  const toggle = (id: number) =>
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className="border border-divider rounded-[10px] bg-white divide-y divide-divider/70 max-h-48 overflow-y-auto">
      {files.map((f) => {
        const name = f.original_name || "Archivo";
        const dot = name.lastIndexOf(".");
        const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
        return (
          <label key={f.id} className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-background">
            <input
              type="checkbox"
              checked={selected.includes(f.id)}
              onChange={() => toggle(f.id)}
              className="accent-[#3f6e7a] w-4 h-4 flex-shrink-0"
            />
            <span className="font-quicksand text-sm text-text min-w-0 flex" title={name}>
              <span className="truncate">{base}</span>
              <span className="flex-shrink-0">{ext}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}

export function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString("es-GT", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
