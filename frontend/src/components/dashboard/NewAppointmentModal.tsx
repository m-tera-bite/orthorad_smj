import { useEffect, useRef, useState } from "react";
import api from "../../api/client";
import DatePicker from "../ui/DatePicker";

interface ServiceCategory {
  id: number;
  name: string;
}

interface Service {
  id: number;
  name: string;
  duration_minutes: number;
  category: ServiceCategory | null;
}

interface PartnerOption {
  id: number;
  name: string;
  is_active: boolean;
}

export interface EditableAppointment {
  id: number;
  patient_name: string;
  patient_email: string;
  patient_phone: string;
  date_of_birth: string | null;
  service: number | null;
  services?: number[];
  referring_partner: number | null;
  scheduled_at: string;
  room: string;
  notes: string;
}

interface PatientMatch {
  patient_name: string;
  patient_email: string;
  patient_phone: string;
  date_of_birth: string | null;
  appointment_count: number;
  last_appointment: string | null;
}

interface Props {
  onClose: () => void;
  onSaved: () => void;
  defaultEmail?: string;
  appointment?: EditableAppointment;
}

function toDatetimeLocal(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function nowDatetimeLocal() {
  const pad = (n: number) => String(n).padStart(2, "0");
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function NewAppointmentModal({ onClose, onSaved, defaultEmail = "", appointment }: Props) {
  const isEdit = Boolean(appointment);
  const [services, setServices] = useState<Service[]>([]);
  const [partners, setPartners] = useState<PartnerOption[]>([]);
  const [form, setForm] = useState(() =>
    appointment
      ? {
          patient_name: appointment.patient_name,
          patient_email: appointment.patient_email,
          patient_phone: appointment.patient_phone,
          date_of_birth: appointment.date_of_birth ?? "",
          referring_partner: appointment.referring_partner ? String(appointment.referring_partner) : "",
          scheduled_at: toDatetimeLocal(appointment.scheduled_at),
          room: appointment.room,
          notes: appointment.notes,
        }
      : {
          patient_name: "",
          patient_email: defaultEmail,
          patient_phone: "",
          date_of_birth: "",
          referring_partner: "",
          scheduled_at: nowDatetimeLocal(),
          room: "1",
          notes: "",
        }
  );
  // Ids of the selected services, in the order they were picked.
  const [selectedIds, setSelectedIds] = useState<number[]>(() =>
    appointment?.services?.length
      ? appointment.services
      : appointment?.service
        ? [appointment.service]
        : []
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSchedule, setShowSchedule] = useState(false);

  // Patient-search-to-reuse (create mode only)
  const [matches, setMatches] = useState<PatientMatch[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const nameFieldRef = useRef<HTMLDivElement>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (isEdit) return;
    function handleClickOutside(e: MouseEvent) {
      if (nameFieldRef.current && !nameFieldRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isEdit]);

  useEffect(() => {
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, []);

  function handlePatientNameChange(value: string) {
    set("patient_name", value);
    if (isEdit) return;
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const query = value.trim();
    if (query.length < 2) {
      setMatches([]);
      setDropdownOpen(false);
      return;
    }
    searchTimer.current = setTimeout(async () => {
      setSearching(true);
      try {
        const { data } = await api.get(`/appointments/patients/?q=${encodeURIComponent(query)}`);
        setMatches(data);
        setDropdownOpen(true);
      } catch {
        setMatches([]);
      } finally {
        setSearching(false);
      }
    }, 300);
  }

  function applyMatch(m: PatientMatch) {
    setForm((prev) => ({
      ...prev,
      patient_name: m.patient_name,
      patient_email: m.patient_email,
      patient_phone: m.patient_phone,
      date_of_birth: m.date_of_birth ?? "",
    }));
    setDropdownOpen(false);
  }

  useEffect(() => {
    api.get("/appointments/services/").then(({ data }) => setServices(data));
    api
      .get("/partners/")
      .then(({ data }) => setPartners(data.filter((p: PartnerOption) => p.is_active)))
      .catch(() => setPartners([]));
  }, []);

  function set(field: string, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  function toggleService(id: number) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (selectedIds.length === 0 || !form.scheduled_at) {
      setError("Selecciona al menos un servicio y la fecha.");
      return;
    }
    setLoading(true);
    setError(null);
    const payload = {
      ...form,
      date_of_birth: form.date_of_birth || null,
      services: selectedIds,
      referring_partner: form.referring_partner ? Number(form.referring_partner) : null,
    };
    try {
      if (isEdit && appointment) {
        await api.patch(`/appointments/${appointment.id}/`, payload);
      } else {
        await api.post("/appointments/", payload);
      }
      onSaved();
      onClose();
    } catch {
      setError(isEdit ? "No se pudieron guardar los cambios." : "No se pudo crear la cita. Verifica los datos.");
    } finally {
      setLoading(false);
    }
  }

  const inputClass =
    "w-full border border-divider rounded-[10px] px-4 py-2.5 text-text font-quicksand text-sm focus:outline-none focus:border-secondary bg-white";
  const labelClass = "block text-primary font-quicksand font-semibold text-sm mb-1";

  const grouped = services.reduce((acc, s) => {
    const key = s.category?.name ?? "Otros";
    if (!acc[key]) acc[key] = [];
    acc[key].push(s);
    return acc;
  }, {} as Record<string, Service[]>);

  const selectedServices = selectedIds
    .map((id) => services.find((s) => s.id === id))
    .filter((s): s is Service => Boolean(s));
  const totalMinutes = selectedServices.reduce((sum, s) => sum + s.duration_minutes, 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ backgroundColor: "rgba(92,51,23,0.4)" }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="bg-background-alt rounded-[10px] w-full max-w-lg mx-4 overflow-hidden shadow-xl max-h-[90vh] flex flex-col">
        <div className="bg-primary px-6 py-4 flex items-center justify-between flex-shrink-0">
          <h2 className="text-white font-montserrat font-bold text-[18px]">{isEdit ? "Editar Cita" : "Nueva Cita"}</h2>
          <button onClick={onClose} className="text-alternative hover:text-white transition-colors text-xl leading-none">×</button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
          <div className="grid grid-cols-2 gap-4">
            {/* Patient name — full width, with search-to-reuse dropdown */}
            <div className="col-span-2 relative" ref={nameFieldRef}>
              <label className={labelClass}>Nombre del paciente *</label>
              <input
                required
                type="text"
                autoComplete="off"
                value={form.patient_name}
                onChange={(e) => handlePatientNameChange(e.target.value)}
                onFocus={() => { if (matches.length > 0) setDropdownOpen(true); }}
                className={inputClass}
                placeholder="Nombre completo"
              />
              {!isEdit && dropdownOpen && (
                <div className="absolute left-0 right-0 top-full z-50 mt-1 bg-white rounded-[10px] shadow-xl border border-divider max-h-64 overflow-y-auto">
                  {searching ? (
                    <p className="px-4 py-3 text-text/50 text-sm font-quicksand">Buscando...</p>
                  ) : matches.length === 0 ? (
                    <p className="px-4 py-3 text-text/50 text-sm font-quicksand">Sin coincidencias.</p>
                  ) : (
                    matches.map((m) => (
                      <button
                        type="button"
                        key={m.patient_email || m.patient_name}
                        onClick={() => applyMatch(m)}
                        className="w-full text-left px-4 py-2.5 hover:bg-background/60 border-b border-background last:border-0"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-montserrat font-semibold text-sm text-primary truncate">
                            {m.patient_name}
                          </span>
                          <span className="text-[10px] bg-secondary/10 text-secondary rounded-full px-2 py-0.5 flex-shrink-0">
                            {m.appointment_count} {m.appointment_count === 1 ? "visita" : "visitas"}
                          </span>
                        </div>
                        <p className="text-xs text-text/60 font-quicksand truncate">
                          {m.patient_phone || m.patient_email || "—"}
                        </p>
                      </button>
                    ))
                  )}
                  {form.patient_name.trim().length >= 2 && (
                    <button
                      type="button"
                      onClick={() => setDropdownOpen(false)}
                      className="w-full text-left px-4 py-2 text-xs text-secondary font-quicksand hover:bg-background/60"
                    >
                      + Usar "{form.patient_name}" (paciente nuevo)
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Email | Phone */}
            <div>
              <label className={labelClass}>Correo electrónico</label>
              <input
                type="email"
                value={form.patient_email}
                onChange={(e) => set("patient_email", e.target.value)}
                className={inputClass}
                placeholder="correo@ejemplo.com"
              />
            </div>
            <div>
              <label className={labelClass}>Teléfono</label>
              <input
                type="tel"
                value={form.patient_phone}
                onChange={(e) => set("patient_phone", e.target.value)}
                className={inputClass}
                placeholder="+502 0000 0000"
              />
            </div>

            {/* Date of birth */}
            <div>
              <label className={labelClass}>Fecha de nacimiento</label>
              <DatePicker
                value={form.date_of_birth}
                onChange={(v) => set("date_of_birth", v)}
                triggerClassName={`${inputClass} text-left`}
              />
            </div>

            {/* Service selector — full width, scrollable card list */}
            <div className="col-span-2">
              <div className="flex items-center justify-between mb-1">
                <label className={labelClass.replace("mb-1", "")}>
                  Servicios * <span className="font-normal text-text/50 text-xs">(puedes elegir varios)</span>
                </label>
                {selectedServices.length > 0 && (
                  <span className="text-xs font-quicksand text-secondary font-medium flex-shrink-0">
                    {selectedServices.length === 1
                      ? "1 servicio"
                      : `${selectedServices.length} servicios`}{" "}
                    · {totalMinutes} min
                  </span>
                )}
              </div>
              {selectedServices.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {selectedServices.map((s) => (
                    <button
                      type="button"
                      key={s.id}
                      onClick={() => toggleService(s.id)}
                      title="Quitar"
                      className="inline-flex items-center gap-1 rounded-full bg-secondary/10 text-primary text-xs font-montserrat font-medium pl-2.5 pr-2 py-1 hover:bg-secondary/20 transition-colors"
                    >
                      {s.name}
                      <span aria-hidden className="text-text/50">×</span>
                    </button>
                  ))}
                </div>
              )}
              <div className={`border rounded-[10px] overflow-hidden transition-colors ${
                selectedIds.length ? "border-secondary" : "border-divider"
              }`}>
                <div className="overflow-y-auto max-h-[210px]">
                  {services.length === 0 ? (
                    <p className="text-text/40 text-xs font-quicksand px-4 py-6 text-center">
                      Cargando servicios...
                    </p>
                  ) : (
                    Object.entries(grouped).map(([cat, items]) => (
                      <div key={cat}>
                        <p className="sticky top-0 bg-background-alt text-[10px] font-montserrat font-bold text-secondary uppercase tracking-widest px-3 py-1.5 border-b border-divider/50">
                          {cat}
                        </p>
                        <div className="px-2 py-1 space-y-0.5">
                          {items.map((s) => (
                            <button
                              type="button"
                              key={s.id}
                              role="checkbox"
                              aria-checked={selectedIds.includes(s.id)}
                              onClick={() => toggleService(s.id)}
                              className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors ${
                                selectedIds.includes(s.id)
                                  ? "bg-secondary/10 text-primary"
                                  : "hover:bg-background text-text"
                              }`}
                            >
                              <span className={`w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 text-[10px] leading-none ${
                                selectedIds.includes(s.id)
                                  ? "bg-secondary border-secondary text-white"
                                  : "border-divider bg-white"
                              }`}>
                                {selectedIds.includes(s.id) ? "✓" : ""}
                              </span>
                              <span className="flex-1 font-montserrat font-medium text-sm">{s.name}</span>
                              <span className="text-[11px] text-text/50 font-quicksand flex-shrink-0">
                                {s.duration_minutes} min
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            {/* Date/time | Room — collapsed behind a summary by default */}
            {showSchedule ? (
              <>
                <div>
                  <label className={labelClass}>Fecha y hora *</label>
                  <input
                    required
                    type="datetime-local"
                    value={form.scheduled_at}
                    onChange={(e) => set("scheduled_at", e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>Sala / Consultorio</label>
                  <input
                    type="text"
                    value={form.room}
                    onChange={(e) => set("room", e.target.value)}
                    className={inputClass}
                    placeholder="Ej. Sala 1"
                  />
                </div>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setShowSchedule(true)}
                className="col-span-2 text-left bg-background rounded-[10px] px-4 py-2.5 text-text font-quicksand text-sm hover:bg-background/70 transition-colors"
              >
                Agendar Cita{" "}
                <span className="text-secondary font-semibold underline">(cambiar fecha, hora o sala)</span>
              </button>
            )}

            {/* Referring partner clinic — full width */}
            <div className="col-span-2">
              <label className={labelClass}>Clínica referente (opcional)</label>
              <select
                value={form.referring_partner}
                onChange={(e) => set("referring_partner", e.target.value)}
                className={inputClass}
              >
                <option value="">Sin clínica referente</option>
                {partners.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              <p className="text-[11px] text-text/50 font-quicksand mt-1">
                La clínica seleccionada podrá ver este estudio y sus resultados en su portal.
              </p>
            </div>

            {/* Notes — full width */}
            <div className="col-span-2">
              <label className={labelClass}>Notas</label>
              <textarea
                value={form.notes}
                onChange={(e) => set("notes", e.target.value)}
                className={`${inputClass} resize-none`}
                rows={2}
                placeholder="Observaciones adicionales..."
              />
            </div>
          </div>

          {error && <p className="text-red-600 text-sm font-quicksand">{error}</p>}

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 border border-primary text-primary py-2.5 rounded-[10px] font-quicksand font-semibold text-sm hover:bg-primary hover:text-white transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 bg-action-dark text-white py-2.5 rounded-[10px] font-quicksand font-semibold text-sm hover:bg-action-dark/80 transition-colors disabled:opacity-50"
            >
              {loading ? "Guardando..." : isEdit ? "Guardar Cambios" : "Crear Cita"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
