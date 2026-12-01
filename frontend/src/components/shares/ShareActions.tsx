import { useState } from "react";
import type { ListedFile } from "@/components/ui/ReportFileList";
import ShareDialog from "./ShareDialog";
import ShareHistory from "./ShareHistory";

interface Props {
  reportId: number | null | undefined;
  patientName: string;
  files: ListedFile[];
}

/** Far-right row actions: share the report's files with an outside email,
 * and open the report's share history. */
export default function ShareActions({ reportId, patientName, files }: Props) {
  const [open, setOpen] = useState<"share" | "history" | null>(null);
  const canShare = !!reportId && files.some((f) => (f.status ?? "stored") === "stored");
  const btn =
    "inline-flex items-center justify-center w-8 h-8 rounded-[10px] border transition-opacity hover:opacity-75 disabled:opacity-30 disabled:cursor-not-allowed";

  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        disabled={!canShare}
        onClick={() => setOpen("share")}
        title={canShare ? "Compartir con alguien externo" : "Sin archivos para compartir"}
        aria-label="Compartir"
        className={`${btn} border-[#3f6e7a] text-[#3f6e7a] bg-white`}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="18" cy="5" r="3" />
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="19" r="3" />
          <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
        </svg>
      </button>
      <button
        type="button"
        disabled={!reportId}
        onClick={() => setOpen("history")}
        title="Historial de compartidos"
        aria-label="Historial de compartidos"
        className={`${btn} border-divider text-primary bg-white`}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      </button>

      {open === "share" && reportId && (
        <ShareDialog
          reportId={reportId}
          patientName={patientName}
          files={files}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "history" && reportId && (
        <ShareHistory
          reportId={reportId}
          patientName={patientName}
          files={files}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
