import { MAX_FILE_BYTES, SUPPORTED_EXTENSIONS, extensionOf, type FileState, type RemoteFile } from "@tutorai/moodle";

/**
 * File types (docs/rfc-piazza.md D12). Many Piazza files have no extension in their name, so the
 * download decides the type from the bytes; a name with a known unsupported extension is not
 * downloaded at all.
 */

/** First sight of a Piazza file: like Moodle's rule, except that a name without an extension is offered. */
export function freshPiazza(file: Pick<RemoteFile, "filename" | "size">): FileState {
  const ext = extensionOf(file.filename);
  if (ext && /^[a-z][a-z0-9]{1,4}$/.test(ext) && !SUPPORTED_EXTENSIONS.includes(ext)) return "unsupported";
  if (file.size > MAX_FILE_BYTES) return "too_large";
  return "new";
}

/** The file name from a `Content-Disposition` header (`filename*=UTF-8''…` preferred), or "". */
export function dispositionName(header: string | null | undefined): string {
  if (!header) return "";
  const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[2].trim().replace(/^"|"$/g, ""));
    } catch {
      /* fall through to the plain form */
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header);
  return (plain?.[2] ?? plain?.[1] ?? "").trim();
}

const latin1 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return s;
};

/**
 * The extension a downloaded file really has, or null when TutorAI can't read it.
 * `bytes` is the whole file (at most 60 MB); `names` are what Piazza called it (listing and header).
 */
export function detectType(bytes: Uint8Array, ...names: string[]): "pdf" | "docx" | "pptx" | "txt" | "md" | null {
  const head = latin1(bytes.subarray(0, 8));
  if (head.startsWith("%PDF")) return "pdf";
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    // Office files are ZIPs; their part names say which (they appear in both local and central headers).
    const all = latin1(bytes);
    if (all.includes("word/document.xml")) return "docx";
    if (all.includes("ppt/presentation.xml")) return "pptx";
    return null;
  }
  // Text only when a name says so, and never an HTML page (a sign-in or error page).
  const named = names.map(extensionOf).find((e) => e === "txt" || e === "md" || e === "markdown");
  if (named && !/^\s*<(!doctype|html)/i.test(latin1(bytes.subarray(0, 64)))) return named === "txt" ? "txt" : "md";
  return null;
}

/** The name a file is stored under: Piazza's name, with the detected extension when it lacks it. */
export function nameWithType(name: string, ext: string): string {
  const base = name.trim() || "resource";
  const have = extensionOf(base);
  if (have === ext || (ext === "md" && have === "markdown")) return base;
  return `${base}.${ext}`;
}
