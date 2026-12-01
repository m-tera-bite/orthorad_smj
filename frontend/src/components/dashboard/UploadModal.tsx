import { useEffect, useRef, useState } from "react";
import api from "../../api/client";
import { useUpload, PendingUpload, JobPhase } from "../../context/UploadContext";

export type { ReportFile } from "../../context/UploadContext";
import type { ReportFile } from "../../context/UploadContext";

export interface AppointmentOption {
  id: number;
  time?: string;
  patient_name: string;
  service_name: string;
  date_of_birth?: string | null;
  report_access_code?: string | null;
  existingFiles?: ReportFile[];
}

interface Props {
  appointments: AppointmentOption[];
  onClose: () => void;
  onUploaded: (appointmentId: number, uploadedAt: string, newFiles: ReportFile[]) => void;
  onFileDeleted?: (appointmentId: number, fileId: number) => void;
}

export default function UploadModal({ appointments, onClose, onUploaded, onFileDeleted }: Props) {
  const {
    jobs,
    startJob,
    addFilesToJob,
    removeFileFromJob,
    setNotifyPatient: setJobNotifyPatient,
    retryFailed,
    minimizeJob,
    reopenJob,
    dismissJob,
  } = useUpload();

  const [selectedId, setSelectedId] = useState<number | "">(appointments[0]?.id ?? "");
  const [existingFiles, setExistingFiles] = useState<ReportFile[]>(
    appointments[0]?.existingFiles ?? []
  );
  const [draftFiles, setDraftFiles] = useState<File[]>([]);
  const [draftNotifyPatient, setDraftNotifyPatient] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const job = jobs.find((j) => j.appointmentId === selectedId) ?? null;
  const isJobForSelected = !!job;
  // Another appointment's upload is currently transferring bytes — starting
  // this one won't be blocked, it'll just queue behind it.
  const runningElsewhere = jobs.find((j) => j.phase === "running" && j.appointmentId !== selectedId);

  // Reopening the modal (e.g. from the minimized bar) onto a job already in
  // progress should clear its minimized flag exactly once, on mount.
  //
  // A job that already finished successfully and was NOT minimized is
  // leftover state (its files are already listed under "Archivos subidos"),
  // so drop it instead — otherwise its done files reappear as if they were
  // about to be uploaded again and new files get attached to a finished job.
  useEffect(() => {
    if (!job) return;
    if (job.phase === "success" && !job.minimized) dismissJob(job.appointmentId);
    else reopenJob(job.appointmentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Same cleanup when switching appointments in the selector.
  const lastSelectedRef = useRef(selectedId);
  useEffect(() => {
    if (lastSelectedRef.current === selectedId) return;
    lastSelectedRef.current = selectedId;
    if (job && job.phase === "success") dismissJob(job.appointmentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Parents rebuild `appointments` on every render, so only the selection
  // change may reset the draft — otherwise any parent update (e.g. after
  // deleting an existing file) would silently wipe the files just picked.
  useEffect(() => {
    if (!isJobForSelected) {
      setDraftFiles([]);
      setDraftNotifyPatient(false);
    }
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  useEffect(() => {
    const appt = appointments.find((a) => a.id === selectedId);
    setExistingFiles(appt?.existingFiles ?? []);
  }, [selectedId, appointments]);

  // Auto-close (not minimize) once a job we're currently displaying finishes
  // successfully while the modal is open. Tracks the *transition* into
  // "success" rather than the static phase — otherwise reopening the modal
  // on a job that already finished while minimized (e.g. clicking the mini
  // bar right after it completes) would see phase "success" on the very
  // first render and close itself immediately.
  const prevPhaseRef = useRef<JobPhase | null>(null);
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = job ? job.phase : null;
    if (job && prevPhase === "running" && job.phase === "success") {
      // Clear the finished job so reopening this appointment starts fresh.
      dismissJob(job.appointmentId);
      onClose();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.phase, selectedId]);

  async function handleDelete(fileId: number) {
    if (!selectedId) return;
    setDeletingId(fileId);
    setError(null);
    try {
      await api.delete(`/appointments/${selectedId}/report/files/${fileId}/`);
      setExistingFiles((prev) => prev.filter((f) => f.id !== fileId));
      onFileDeleted?.(Number(selectedId), fileId);
    } catch {
      setError("No se pudo eliminar el archivo.");
    } finally {
      setDeletingId(null);
    }
  }

  // Keep each entry's index in the underlying list so removing one still
  // targets the right file even when some are hidden below.
  const allPending: { p: PendingUpload; index: number }[] = job
    ? job.files.map((p, index) => ({ p, index }))
    : draftFiles.map((file, index) => ({ p: { file, status: "pending", progress: 0 }, index }));
  // Once a job has fully succeeded its files are already in "Archivos
  // subidos" — don't list them a second time as pending.
  const visiblePending =
    job?.phase === "success" ? allPending.filter(({ p }) => p.status !== "done") : allPending;
  const pendingFiles: PendingUpload[] = visiblePending.map(({ p }) => p);
  const notifyPatient = job ? job.notifyPatient : draftNotifyPatient;
  const uploading = job?.phase === "running";
  const isQueued = job?.phase === "queued";

  function handleNotifyChange(value: boolean) {
    if (job) setJobNotifyPatient(job.appointmentId, value);
    else setDraftNotifyPatient(value);
  }

  function addFiles(list: FileList | null) {
    if (!list || list.length === 0) return;
    const files = Array.from(list);
    if (job) addFilesToJob(job.appointmentId, files);
    else setDraftFiles((prev) => [...prev, ...files]);
  }

  function removePending(index: number) {
    if (job) removeFileFromJob(job.appointmentId, index);
    else setDraftFiles((prev) => prev.filter((_, i) => i !== index));
  }

  function handleUpload() {
    if (!selectedId || pendingFiles.length === 0) return;
    if (job) {
      // Re-run the job for failed/canceled files AND any files added after
      // it stopped (runJob skips the ones already done).
      if (!uploading && !isQueued && (hasErrors || hasNewFiles)) retryFailed(job.appointmentId);
    } else {
      const current = appointments.find((a) => a.id === selectedId);
      startJob(Number(selectedId), current?.patient_name ?? "la cita", draftFiles, draftNotifyPatient, onUploaded);
      setDraftFiles([]);
    }
  }

  function handleCloseOrMinimize() {
    if (job) {
      const hasUnresolved = job.files.some((f) => f.status === "error" || f.status === "canceled");
      if (job.phase === "running" || job.phase === "queued" || hasUnresolved) minimizeJob(job.appointmentId);
      else dismissJob(job.appointmentId);
    }
    onClose();
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    addFiles(e.dataTransfer.files);
  }

  const isSingle = appointments.length === 1;
  const current = appointments.find((a) => a.id === selectedId);
  const hasExisting = existingFiles.length > 0;
  const hasPending = pendingFiles.length > 0;
  const hasErrors = pendingFiles.some((p) => p.status === "error" || p.status === "canceled");
  const hasNewFiles = pendingFiles.some((p) => p.status === "pending");
  const remainingCount = pendingFiles.filter((p) => p.status !== "done").length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ backgroundColor: "rgba(92,51,23,0.4)" }}
      onClick={(e) => e.target === e.currentTarget && handleCloseOrMinimize()}
    >
      <div className="bg-background-alt rounded-[10px] w-full max-w-md mx-4 shadow-xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-primary px-6 py-4 flex items-center justify-between flex-shrink-0">
          <h2 className="text-white font-montserrat font-bold text-[18px]">
            {isSingle ? "Gestionar Archivos" : "Subir Resultado"}
          </h2>
          <div className="flex items-center gap-3">
            {(uploading || isQueued) && (
              <button
                onClick={() => { minimizeJob(job!.appointmentId); onClose(); }}
                title="Minimizar"
                className="text-alternative hover:text-white transition-colors text-lg leading-none"
              >
                ─
              </button>
            )}
            <button onClick={handleCloseOrMinimize} className="text-alternative hover:text-white transition-colors text-xl leading-none">×</button>
          </div>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto">
          {/* Appointment info */}
          {isSingle ? (
            <div className="bg-background rounded-[10px] px-4 py-3">
              <p className="text-xs font-quicksand text-text/50 mb-0.5">Cita</p>
              <p className="text-primary font-montserrat font-semibold text-sm">
                {current?.patient_name} — {current?.service_name}
              </p>
            </div>
          ) : (
            <div>
              <label className="block text-primary font-quicksand font-semibold text-sm mb-2">Paciente / Cita</label>
              <select
                value={selectedId}
                onChange={(e) => setSelectedId(Number(e.target.value))}
                className="w-full border border-divider rounded-[10px] px-4 py-2.5 text-text font-quicksand text-sm focus:outline-none focus:border-secondary bg-white"
              >
                {appointments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.time ? `${a.time} — ` : ""}{a.patient_name} ({a.service_name})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Patient access code */}
          {current?.report_access_code && (
            <div className="bg-background rounded-[10px] px-4 py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-quicksand text-text/50 mb-0.5">Código de expediente del paciente</p>
                <p className="text-primary font-montserrat font-bold text-sm tracking-wide">
                  {current.report_access_code}
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigator.clipboard.writeText(current.report_access_code!)}
                className="text-xs text-[#3f6e7a] underline font-quicksand flex-shrink-0"
              >
                Copiar
              </button>
            </div>
          )}

          {/* Existing files */}
          {hasExisting && (
            <div>
              <p className="text-primary font-quicksand font-semibold text-sm mb-2">
                Archivos subidos ({existingFiles.length})
              </p>
              <ul className="space-y-2">
                {existingFiles.map((f) => (
                  <li key={f.id} className="flex items-center gap-3 bg-background rounded-[10px] px-3 py-2.5">
                    <svg className="text-secondary flex-shrink-0" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                      <path d="M13 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V9z" strokeLinecap="round" strokeLinejoin="round" />
                      <polyline points="13 2 13 9 20 9" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span className="flex-1 font-quicksand text-sm text-text truncate min-w-0">
                      {f.original_name}
                    </span>
                    {f.status === "pending" && (
                      <span className="text-secondary font-quicksand text-xs flex-shrink-0">
                        Procesando…
                      </span>
                    )}
                    {f.status === "failed" && (
                      <span className="text-red-500 font-quicksand text-xs flex-shrink-0">
                        Error al subir
                      </span>
                    )}
                    {f.status === "stored" && f.url && (
                      <a
                        href={f.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-[#3f6e7a] underline font-quicksand flex-shrink-0"
                      >
                        Ver
                      </a>
                    )}
                    <button
                      onClick={() => handleDelete(f.id)}
                      disabled={deletingId === f.id}
                      className="text-text/30 hover:text-red-500 transition-colors flex-shrink-0 disabled:opacity-40"
                      title="Eliminar archivo"
                    >
                      {deletingId === f.id ? (
                        <svg className="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <circle cx="12" cy="12" r="10" opacity="0.25" />
                          <path d="M12 2a10 10 0 0110 10" strokeLinecap="round" />
                        </svg>
                      ) : (
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
                          <path d="M10 11v6M14 11v6" strokeLinecap="round" />
                          <path d="M9 6V4h6v2" />
                        </svg>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Drop zone */}
          <div>
            <label className="block text-primary font-quicksand font-semibold text-sm mb-2">
              {hasExisting ? "Agregar más archivos" : "Archivo"}
            </label>
            <div
              className={`border-2 border-dashed rounded-[10px] px-4 py-6 text-center cursor-pointer transition-colors ${
                dragging
                  ? "border-secondary bg-secondary/10"
                  : "border-alternative bg-background hover:border-secondary"
              }`}
              onClick={() => inputRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
            >
              <input
                ref={inputRef}
                type="file"
                className="hidden"
                accept="image/*,.pdf,.dcm"
                multiple
                onChange={(e) => {
                  addFiles(e.target.files);
                  // Reset so picking the same file again still fires onChange.
                  e.target.value = "";
                }}
              />
              <svg className="mx-auto text-alternative mb-2" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <p className="text-text font-quicksand text-sm">
                Arrastra o <span className="text-secondary underline">selecciona</span> archivos
              </p>
              <p className="text-text/50 font-quicksand text-xs mt-1">Imágenes, PDF o DICOM</p>
            </div>

            {/* Pending file queue */}
            {hasPending && (
              <ul className="mt-2 space-y-1">
                {visiblePending.map(({ p, index: i }) => (
                  <li key={i} className="bg-secondary/5 rounded-[8px] px-3 py-2">
                    <div className="flex items-center gap-2">
                      <span className="flex-1 font-quicksand text-sm text-text truncate min-w-0">
                        {p.file.name}
                      </span>
                      {p.status === "pending" && (
                        <span className="text-text/40 font-quicksand text-xs flex-shrink-0">
                          {(p.file.size / 1024).toFixed(0)} KB
                        </span>
                      )}
                      {p.status === "uploading" && (
                        <span className="text-secondary font-quicksand text-xs flex-shrink-0">
                          {p.progress}%
                        </span>
                      )}
                      {p.status === "done" && (
                        <svg className="text-secondary flex-shrink-0" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="20 6 9 17 4 12" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                      {p.status === "error" && (
                        <span
                          className="text-red-500 font-quicksand text-xs min-w-0 max-w-[220px] truncate"
                          title={p.error}
                        >
                          Error{p.error ? `: ${p.error}` : ""}
                        </span>
                      )}
                      {p.status === "canceled" && (
                        <span className="text-text/50 font-quicksand text-xs flex-shrink-0">
                          Cancelado
                        </span>
                      )}
                      {p.status !== "uploading" && (
                        <button
                          onClick={() => removePending(i)}
                          className="text-text/40 hover:text-red-500 transition-colors flex-shrink-0 text-base leading-none"
                        >
                          ×
                        </button>
                      )}
                    </div>
                    {p.status === "uploading" && (
                      <div className="mt-1.5 h-1 bg-secondary/15 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-secondary transition-all duration-150"
                          style={{ width: `${p.progress}%` }}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {hasPending && (
            <div className="space-y-1.5">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={notifyPatient}
                  onChange={(e) => handleNotifyChange(e.target.checked)}
                  className="accent-action-dark"
                />
                <span className="text-text font-quicksand text-sm">
                  También notificar al paciente por correo
                </span>
              </label>
              {!current?.date_of_birth && (
                <p className="text-amber-600 text-xs font-quicksand pl-6">
                  ⚠ Este paciente no tiene fecha de nacimiento registrada — no podrá usar el
                  portal de resultados hasta agregarla.
                </p>
              )}
            </div>
          )}

          {error && <p className="text-red-600 text-sm font-quicksand">{error}</p>}
          {isQueued && (
            <p className="text-secondary text-sm font-quicksand">
              En cola — se iniciará en cuanto termine la subida en curso.
            </p>
          )}
          {!isJobForSelected && runningElsewhere && hasPending && (
            <p className="text-amber-600 text-sm font-quicksand">
              Ya hay una subida en curso para {runningElsewhere.appointmentLabel}. Esta se agregará
              a la cola y comenzará automáticamente cuando termine.
            </p>
          )}

          {/* Actions */}
          <div className="flex gap-3 pt-1">
            <button
              onClick={handleCloseOrMinimize}
              className="flex-1 border border-primary text-primary py-2.5 rounded-[10px] font-quicksand font-semibold text-sm hover:bg-primary hover:text-white transition-colors"
            >
              {!hasPending && hasExisting ? "Cerrar" : "Cancelar"}
            </button>
            {hasPending && (
              <button
                onClick={handleUpload}
                disabled={!selectedId || uploading || (isQueued && !hasErrors)}
                className="flex-1 bg-action-dark text-white py-2.5 rounded-[10px] font-quicksand font-semibold text-sm hover:bg-action-dark/80 transition-colors disabled:opacity-50"
              >
                {uploading
                  ? "Subiendo..."
                  : isQueued && !hasErrors
                  ? "En cola…"
                  : hasErrors && !hasNewFiles
                  ? `Reintentar${remainingCount > 1 ? ` (${remainingCount})` : ""}`
                  : `Subir${remainingCount > 1 ? ` (${remainingCount})` : ""}`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
