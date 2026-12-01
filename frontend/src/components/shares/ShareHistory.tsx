import { useEffect, useState } from "react";
import api from "@/api/client";
import type { ListedFile } from "@/components/ui/ReportFileList";
import { FilePicker, ModalShell, apiError, formatDateTime } from "./common";

interface ShareEvent {
  id: number;
  kind: string;
  kind_display: string;
  file_name: string;
  actor_email: string;
  created_at: string;
}

export interface Share {
  id: number;
  recipient_email: string;
  recipient_name: string;
  message: string;
  status: "active" | "expired" | "revoked";
  shared_by: string;
  shared_by_role: "staff" | "partner";
  created_by_email: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoked_by_email: string;
  first_accessed_at: string | null;
  last_accessed_at: string | null;
  files: { id: number; name: string }[];
  events: ShareEvent[];
  can_manage: boolean;
}

const STATUS: Record<Share["status"], { label: string; cls: string }> = {
  active: { label: "Activo", cls: "bg-[#3f6e7a]" },
  expired: { label: "Vencido", cls: "bg-text/50" },
  revoked: { label: "Revocado", cls: "bg-red-600" },
};

// Events shown in the timeline (code requests are noise for the reader).
const SHOWN = new Set([
  "created",
  "email_sent",
  "email_failed",
  "files_updated",
  "accessed",
  "file_viewed",
  "file_downloaded",
  "revoked",
]);

const EVENT_DOT: Record<string, string> = {
  accessed: "bg-[#3f6e7a]",
  file_viewed: "bg-[#4f8a7b]",
  file_downloaded: "bg-primary",
  revoked: "bg-red-600",
  email_failed: "bg-red-600",
};

interface Props {
  reportId: number;
  patientName: string;
  files: ListedFile[];
  onClose: () => void;
}

/** Per-report share history: who it was shared with, by whom, and what the
 * recipient did (opened the link, viewed / downloaded which files). */
export default function ShareHistory({ reportId, patientName, files, onClose }: Props) {
  const [shares, setShares] = useState<Share[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get("/shares/", { params: { report: reportId } })
      .then(({ data }) => setShares(data))
      .catch((err) => setError(apiError(err, "No se pudo cargar el historial.")));
  }, [reportId]);

  const replace = (s: Share) => setShares((prev) => prev?.map((x) => (x.id === s.id ? s : x)) ?? null);

  return (
    <ModalShell title="Historial de compartidos" onClose={onClose} wide>
      <p className="text-text font-quicksand text-sm mb-4">
        Resultados de <strong>{patientName}</strong>
      </p>
      {error && <p className="text-red-600 text-sm font-quicksand">{error}</p>}
      {!shares && !error && <p className="text-text/50 font-quicksand text-sm">Cargando…</p>}
      {shares && shares.length === 0 && (
        <p className="text-text/60 font-quicksand text-sm">Este reporte no se ha compartido con nadie.</p>
      )}
      <div className="space-y-4">
        {shares?.map((s) => (
          <ShareCard key={s.id} share={s} files={files} onChange={replace} />
        ))}
      </div>
    </ModalShell>
  );
}

function ShareCard({
  share,
  files,
  onChange,
}: {
  share: Share;
  files: ListedFile[];
  onChange: (s: Share) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<number[]>(share.files.map((f) => f.id));
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = STATUS[share.status];
  const stored = files.filter((f) => (f.status ?? "stored") === "stored");
  const events = share.events.filter((e) => SHOWN.has(e.kind));

  async function saveFiles() {
    if (selected.length === 0) {
      setError("Deja al menos un archivo visible, o revoca el acceso.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.patch(`/shares/${share.id}/files/`, { file_ids: selected });
      onChange(data);
      setEditing(false);
    } catch (err) {
      setError(apiError(err, "No se pudieron guardar los cambios."));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.post(`/shares/${share.id}/revoke/`);
      onChange(data);
      setConfirmRevoke(false);
    } catch (err) {
      setError(apiError(err, "No se pudo revocar el acceso."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white border border-divider rounded-[10px] p-4 font-quicksand text-sm text-text">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-montserrat font-bold text-primary break-all">
            {share.recipient_name ? `${share.recipient_name} · ` : ""}
            {share.recipient_email}
          </p>
          <p className="text-xs text-text/70 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span>Compartido por</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-montserrat font-bold uppercase tracking-wide ${
                share.shared_by_role === "partner"
                  ? "bg-[#3f6e7a]/10 text-[#3f6e7a]"
                  : "bg-secondary/15 text-primary"
              }`}
            >
              {share.shared_by_role === "partner" ? "Clínica asociada" : "Personal OrthoRad"}
            </span>
            {share.shared_by_role === "partner" && (
              <span className="font-semibold text-primary">{share.shared_by}</span>
            )}
            {share.created_by_email && <span className="break-all">{share.created_by_email}</span>}
            <span className="text-text/50">· {formatDateTime(share.created_at)}</span>
          </p>
          <p className="text-xs text-text/60">
            {share.status === "revoked" && share.revoked_at
              ? `Revocado ${formatDateTime(share.revoked_at)}${share.revoked_by_email ? ` por ${share.revoked_by_email}` : ""}`
              : `${share.status === "expired" ? "Venció" : "Vence"} ${formatDateTime(share.expires_at)}`}
          </p>
        </div>
        <span className={`flex-shrink-0 rounded-[10px] text-white font-montserrat font-bold text-[11px] px-2.5 py-1 ${status.cls}`}>
          {status.label}
        </span>
      </div>

      <p className="mt-3 text-xs">
        <span className="font-semibold text-primary">Acceso: </span>
        {share.first_accessed_at
          ? `primer acceso ${formatDateTime(share.first_accessed_at)}${
              share.last_accessed_at && share.last_accessed_at !== share.first_accessed_at
                ? ` · último ${formatDateTime(share.last_accessed_at)}`
                : ""
            }`
          : "aún no ha abierto el enlace"}
      </p>

      <div className="mt-3">
        <p className="text-xs font-semibold text-primary mb-1">Archivos visibles</p>
        {editing ? (
          <div className="space-y-2">
            <FilePicker files={stored} selected={selected} onChange={setSelected} />
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                  setSelected(share.files.map((f) => f.id));
                  setError(null);
                }}
                className="border border-primary text-primary rounded-[10px] px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={saveFiles}
                className="bg-[#3f6e7a] text-white rounded-[10px] px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {busy ? "Guardando…" : "Guardar"}
              </button>
            </div>
          </div>
        ) : share.files.length ? (
          <ul className="space-y-0.5">
            {share.files.map((f) => (
              <li key={f.id} className="break-all">• {f.name}</li>
            ))}
          </ul>
        ) : (
          <p className="text-text/50">Ninguno</p>
        )}
      </div>

      {events.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-semibold text-primary mb-1">Actividad</p>
          <ol className="space-y-1 border-l border-divider ml-1 pl-3">
            {events.map((e) => (
              <li key={e.id} className="relative text-xs leading-snug">
                <span
                  aria-hidden
                  className={`absolute -left-[16.5px] top-[5px] w-1.5 h-1.5 rounded-full ${EVENT_DOT[e.kind] ?? "bg-divider"}`}
                />
                <span className="text-text/50">{formatDateTime(e.created_at)}</span> — {e.kind_display}
                {e.file_name ? `: ${e.file_name}` : ""}
              </li>
            ))}
          </ol>
        </div>
      )}

      {error && <p className="text-red-600 text-xs mt-3">{error}</p>}

      {share.can_manage && share.status === "active" && !editing && (
        <div className="mt-4 flex flex-wrap gap-2 justify-end">
          {confirmRevoke ? (
            <>
              <span className="text-xs text-text self-center mr-auto">
                ¿Revocar el acceso de {share.recipient_email}?
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmRevoke(false)}
                className="border border-primary text-primary rounded-[10px] px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                No
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={revoke}
                className="bg-red-600 text-white rounded-[10px] px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {busy ? "Revocando…" : "Sí, revocar"}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="border border-[#3f6e7a] text-[#3f6e7a] rounded-[10px] px-3 py-1.5 text-xs font-semibold hover:opacity-75"
              >
                Editar archivos visibles
              </button>
              <button
                type="button"
                onClick={() => setConfirmRevoke(true)}
                className="border border-red-600 text-red-600 rounded-[10px] px-3 py-1.5 text-xs font-semibold hover:opacity-75"
              >
                Revocar acceso
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
