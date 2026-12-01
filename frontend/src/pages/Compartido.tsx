import { FormEvent, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import axios from "axios";
import api from "@/api/client";
import { asset } from "@/lib/asset";
import { isViewable } from "@/components/ui/ReportFileList";
import { apiError } from "@/components/shares/common";

interface SharedFile {
  id: number;
  name: string;
}

interface ShareInfo {
  status: string;
  email_hint: string;
  shared_by: string;
  expires_at: string;
  verified: boolean;
  patient_name?: string;
  services?: string[];
  scheduled_at?: string;
  recipient_name?: string;
  message?: string;
  files?: SharedFile[];
}

// The verified session lives only for this browser tab's session. Storage
// can be unavailable (private mode, blocked site data) — then the person
// simply verifies again on reload.
function readSession(token: string) {
  try {
    return sessionStorage.getItem(`share:${token}`) ?? "";
  } catch {
    return "";
  }
}
function writeSession(token: string, value: string) {
  try {
    if (value) sessionStorage.setItem(`share:${token}`, value);
    else sessionStorage.removeItem(`share:${token}`);
  } catch {
    /* storage unavailable — fine */
  }
}

function formatDate(iso: string, withTime = false) {
  return new Date(iso).toLocaleString("es-GT", {
    day: "numeric",
    month: "long",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
}

/** Public page for an outside person who was shared a report's files. */
export default function Compartido() {
  const { token = "" } = useParams();
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [step, setStep] = useState<"start" | "code">("start");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fileBusy, setFileBusy] = useState<number | null>(null);

  const sessionHeader = () => {
    const s = readSession(token);
    return s ? { "X-Share-Session": s } : {};
  };

  useEffect(() => {
    api
      .get(`/shared/${token}/`, { headers: sessionHeader() })
      .then(({ data }) => setInfo(data))
      .catch((err) => setFatal(apiError(err, "Este enlace no es válido.")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function requestCode() {
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.post(`/shared/${token}/code/`);
      setStep("code");
      setNotice(`Enviamos un código a ${data.email_hint}. Vence en ${data.minutes} minutos.`);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 410) {
        setFatal(apiError(err, "Este enlace ya no está activo."));
      } else {
        setError(apiError(err, "No se pudo enviar el código."));
        // A code may already be on its way (sent < 1 min ago).
        if (axios.isAxiosError(err) && err.response?.status === 429) setStep("code");
      }
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.post(`/shared/${token}/verify/`, { code: code.trim() });
      writeSession(token, data.session);
      setInfo((prev) => ({ ...(prev as ShareInfo), ...data, verified: true }));
    } catch (err) {
      setError(apiError(err, "No se pudo verificar el código."));
    } finally {
      setBusy(false);
    }
  }

  async function openFile(f: SharedFile, download: boolean) {
    setError(null);
    setFileBusy(f.id);
    // Open the tab synchronously (inside the click) so pop-up blockers
    // allow it, then point it at the short-lived link once we have it.
    const tab = download ? null : window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const { data } = await api.post(
        `/shared/${token}/files/${f.id}/link/`,
        { download },
        { headers: sessionHeader() }
      );
      if (tab) {
        tab.location.href = data.url;
      } else {
        const a = document.createElement("a");
        a.href = data.url;
        a.rel = "noreferrer";
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } catch (err) {
      tab?.close();
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        writeSession(token, "");
        setInfo((prev) => (prev ? { ...prev, verified: false } : prev));
        setStep("start");
      }
      if (axios.isAxiosError(err) && err.response?.status === 410) {
        setFatal(apiError(err, "Este enlace ya no está activo."));
      }
      setError(apiError(err, "No se pudo abrir el archivo."));
    } finally {
      setFileBusy(null);
    }
  }

  const card = "w-full max-w-lg bg-white border border-divider rounded-2xl overflow-hidden shadow-sm";
  const primaryBtn =
    "w-full bg-[#3f6e7a] text-white py-3 rounded-xl font-quicksand font-semibold text-sm hover:opacity-90 transition-opacity disabled:opacity-50";

  return (
    <div className="min-h-[80vh] flex items-center justify-center px-4 py-12 bg-background">
      <div className={card}>
        <div className="px-6 sm:px-8 pt-8 pb-6 text-center">
          <img src={asset("images/logo.png")} alt="OrthoRad" className="h-14 w-auto mx-auto mb-5" />
          <h2 className="font-montserrat font-bold text-primary text-xl mb-1">Resultados compartidos</h2>
          {info && !fatal && (
            <p className="text-text text-sm font-quicksand">
              {info.shared_by} te compartió resultados radiológicos.
            </p>
          )}
        </div>

        <div className="px-6 sm:px-8 pb-8 font-quicksand text-sm text-text space-y-4">
          {fatal ? (
            <p className="text-center text-text">{fatal}</p>
          ) : !info ? (
            <p className="text-center text-text/50">Cargando…</p>
          ) : info.verified ? (
            <>
              <div className="bg-background rounded-xl px-4 py-3 space-y-1">
                <p>
                  Paciente: <strong className="text-primary">{info.patient_name}</strong>
                </p>
                {info.services?.length ? <p>Estudio: {info.services.join(", ")}</p> : null}
                {info.scheduled_at && <p>Fecha: {formatDate(info.scheduled_at)}</p>}
              </div>
              {info.message && (
                <p className="whitespace-pre-line border-l-2 border-alternative pl-3 text-text/80">{info.message}</p>
              )}
              {info.files?.length ? (
                <ul className="divide-y divide-divider border border-divider rounded-xl">
                  {info.files.map((f) => {
                    const dot = f.name.lastIndexOf(".");
                    const [base, ext] = dot > 0 ? [f.name.slice(0, dot), f.name.slice(dot)] : [f.name, ""];
                    return (
                      <li key={f.id} className="flex items-center gap-3 px-4 py-3">
                        <span className="min-w-0 flex-1 flex" title={f.name}>
                          <span className="truncate">{base}</span>
                          <span className="flex-shrink-0">{ext}</span>
                        </span>
                        {isViewable(f.name) && (
                          <button
                            type="button"
                            disabled={fileBusy === f.id}
                            onClick={() => openFile(f, false)}
                            className="text-[#3f6e7a] underline flex-shrink-0 disabled:opacity-50"
                          >
                            Ver
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={fileBusy === f.id}
                          onClick={() => openFile(f, true)}
                          title="Descargar"
                          aria-label={`Descargar ${f.name}`}
                          className="text-[#3f6e7a] hover:text-primary flex-shrink-0 disabled:opacity-50"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M12 3v12M7 10l5 5 5-5M4 19h16" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-center text-text/60">No hay archivos disponibles en este momento.</p>
              )}
              <p className="text-xs text-text/50 text-center">
                Este acceso vence el {formatDate(info.expires_at)}. Tus accesos y descargas quedan registrados.
              </p>
            </>
          ) : step === "start" ? (
            <>
              <p className="text-center">
                Para proteger la información del paciente, enviaremos un código de verificación a{" "}
                <strong>{info.email_hint}</strong>.
              </p>
              <button type="button" onClick={requestCode} disabled={busy} className={primaryBtn}>
                {busy ? "Enviando…" : "Enviar código"}
              </button>
            </>
          ) : (
            <form onSubmit={verify} className="space-y-4">
              {notice && <p className="text-center">{notice}</p>}
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                className="w-full text-center tracking-[0.5em] font-mono text-2xl border border-divider rounded-xl px-4 py-3 focus:outline-none focus:border-secondary"
              />
              <button type="submit" disabled={busy || code.length !== 6} className={primaryBtn}>
                {busy ? "Verificando…" : "Ver archivos"}
              </button>
              <button
                type="button"
                onClick={requestCode}
                disabled={busy}
                className="w-full text-secondary text-xs underline disabled:opacity-50"
              >
                Enviar un código nuevo
              </button>
            </form>
          )}
          {error && !fatal && <p className="text-red-600 text-center">{error}</p>}
        </div>
      </div>
    </div>
  );
}
