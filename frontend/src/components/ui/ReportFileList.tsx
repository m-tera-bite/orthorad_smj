/**
 * A report's files, one per line: name (extension always visible), "Ver"
 * for files a browser can display, and a download arrow. Shared by the
 * staff Reportes page and the partner Resultados page.
 */

export interface ListedFile {
  id: number;
  original_name: string;
  url: string | null;
  download_url?: string | null;
  // Staff also see files still uploading or that failed; partners only
  // ever receive stored ones (no status needed).
  status?: "pending" | "stored" | "failed";
}

// Extensions a browser can display inline (images, PDF). Anything else —
// DICOM/CBCT, archives… — only gets the download button.
const VIEWABLE_EXT = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "pdf"];

function splitName(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

export function isViewable(name: string) {
  return VIEWABLE_EXT.includes(splitName(name)[1].slice(1).toLowerCase());
}

async function downloadFile(f: ListedFile) {
  // Cloud storage: the signed download URL already forces "save as".
  if (f.download_url) {
    const a = document.createElement("a");
    a.href = f.download_url;
    a.rel = "noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  if (!f.url) return;
  // Local storage: fetch the bytes and save them under the original name
  // (the `download` attribute alone is ignored for cross-origin links).
  try {
    const res = await fetch(f.url);
    if (!res.ok) throw new Error(String(res.status));
    const blobUrl = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = f.original_name || "archivo";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  } catch {
    window.open(f.url, "_blank", "noreferrer");
  }
}

export function FileRow({ file }: { file: ListedFile }) {
  const name = file.original_name || "Archivo";
  const [base, ext] = splitName(name);
  const ready = (file.status ?? "stored") === "stored" && !!file.url;
  return (
    <div className="flex items-center gap-3 max-w-[300px]">
      {/* Long names shorten the base; the extension always stays visible. */}
      <span className="font-quicksand text-sm text-text min-w-0 flex-1 flex" title={name}>
        <span className="truncate">{base}</span>
        <span className="flex-shrink-0">{ext}</span>
      </span>
      {!ready ? (
        <span className="text-secondary font-quicksand text-xs flex-shrink-0">
          {file.status === "failed" ? "Error al subir" : "Procesando…"}
        </span>
      ) : (
        <>
          {isViewable(name) && (
            <a
              href={file.url!}
              target="_blank"
              rel="noreferrer"
              className="text-[#3f6e7a] underline font-quicksand text-sm flex-shrink-0"
            >
              Ver
            </a>
          )}
          <button
            type="button"
            onClick={() => downloadFile(file)}
            title="Descargar"
            aria-label={`Descargar ${name}`}
            className="text-[#3f6e7a] hover:text-primary transition-colors flex-shrink-0"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 3v12M7 10l5 5 5-5M4 19h16" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </>
      )}
    </div>
  );
}

export function ReportFileList({ files }: { files: ListedFile[] }) {
  if (files.length === 0) return <span className="text-text/40">—</span>;
  return (
    <div className="flex flex-col gap-1">
      {files.map((f) => (
        <FileRow key={f.id} file={f} />
      ))}
    </div>
  );
}
