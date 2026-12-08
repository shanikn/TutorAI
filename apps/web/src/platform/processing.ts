import type { Source } from "@tutorai/core";

/**
 * The status to show for a source. The saved status says where ingestion last got to; a file
 * interrupted mid-read (tab closed, server stopped) keeps "parsing"/"analyzing" in tutorai.db
 * while it waits in the queue again. Only the file the queue is working on (position 0) is
 * really being read or analyzed.
 */
export function displayStatus(status: Source["status"], queuePos: number): Source["status"] {
  if ((status === "parsing" || status === "analyzing") && queuePos !== 0) return "pending";
  return status;
}
