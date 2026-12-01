import { FormEvent, useState } from "react";
import api from "@/api/client";
import type { ListedFile } from "@/components/ui/ReportFileList";
import { ModalShell, FilePicker, apiError } from "./common";

interface Props {
  reportId: number;
  patientName: string;
  files: ListedFile[];
  onClose: () => void;
  onShared?: () => void;
}

/** Share a report's files with an outside email (no OrthoRad account). */
export default function ShareDialog({ reportId, patientName, files, onClose, onShared }: Props) {
  const shareable = files.filter((f) => (f.status ?? "stored") === "stored");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState<number[]>(shareable.map((f) => f.id));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ email: string; emailSent: boolean } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (selected.length === 0) {
      setError("Selecciona al menos un archivo.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { data } = await api.post("/shares/", {
        report: reportId,
        recipient_email: email.trim(),
        recipient_name: name.trim(),
        message: message.trim(),
        file_ids: selected,
      });
      setDone({ email: data.recipient_email, emailSent: data.email_sent });
      onShared?.();
    } catch (err) {
      setError(apiError(err, "No se pudo compartir. Verifica el correo e intenta de nuevo."));
    } finally {
      setSaving(false);
    }
  }

  const inputClass =
    "w-full border border-divider rounded-[10px] px-4 py-2.5 text-text font-quicksand text-sm focus:outline-none focus:border-secondary bg-white";
  const labelClass = "block text-primary font-quicksand font-semibold text-sm mb-1";

  return (
    <ModalShell title="Compartir resultados" onClose={onClose} busy={saving}>
      {done ? (
        <div className="space-y-4 font-quicksand text-sm text-text">
          {done.emailSent ? (
            <p>
              Enviamos el enlace a <strong>{done.email}</strong>. Vence en 14 días; al abrirlo se le
              pedirá un código que llegará a ese mismo correo.
            </p>
          ) : (
            <p className="text-red-600">
              El acceso para <strong>{done.email}</strong> quedó creado, pero el correo no se pudo
              enviar. Revisa el historial de compartidos y revoca o vuelve a compartir.
            </p>
          )}
          <button
            type="button"
            onClick={onClose}
            className="w-full bg-[#3f6e7a] text-white py-2.5 rounded-[10px] font-quicksand font-semibold text-sm hover:opacity-90"
          >
            Listo
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-text font-quicksand text-sm">
            Resultados de <strong>{patientName}</strong>. La persona recibirá un enlace válido por
            14 días y deberá verificar su correo con un código para abrirlo.
          </p>
          <div>
            <label className={labelClass}>Correo del destinatario *</label>
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputClass}
              placeholder="correo@ejemplo.com"
            />
          </div>
          <div>
            <label className={labelClass}>Nombre (opcional)</label>
            <input value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>Mensaje (opcional)</label>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={2}
              maxLength={1000}
              className={inputClass}
            />
          </div>
          <div>
            <label className={labelClass}>Archivos que podrá ver *</label>
            {shareable.length === 0 ? (
              <p className="text-text/60 font-quicksand text-sm">Este reporte aún no tiene archivos listos.</p>
            ) : (
              <FilePicker files={shareable} selected={selected} onChange={setSelected} />
            )}
            <p className="text-text/50 font-quicksand text-xs mt-1">
              Podrás cambiar qué archivos ve más adelante sin enviar un enlace nuevo.
            </p>
          </div>
          {error && <p className="text-red-600 text-sm font-quicksand">{error}</p>}
          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="flex-1 border border-primary text-primary py-2.5 rounded-[10px] font-quicksand font-semibold text-sm hover:bg-primary hover:text-white transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving || shareable.length === 0}
              className="flex-1 bg-[#3f6e7a] text-white py-2.5 rounded-[10px] font-quicksand font-semibold text-sm hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Enviando…" : "Compartir"}
            </button>
          </div>
        </form>
      )}
    </ModalShell>
  );
}
