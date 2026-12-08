import { PiazzaConnectResult, PiazzaContents, PiazzaCourses, PiazzaDownloadEvent, PiazzaStatus, type PiazzaDownloadRequest } from "@tutorai/local-api";
import { call, getJson, jsonInit, localServer, ndjson } from "./local-server.ts";

/**
 * The Piazza connection lives in TutorAI Local: the server holds the session and makes every request
 * to Piazza; this page only asks it for lists and tells it which file to import (docs/rfc-piazza.md).
 * On the website none of this is used and no request is made.
 */

/** True when this page is served by a TutorAI Local that has the Piazza connection turned on. */
export const piazzaAvailable = () => !!localServer()?.features.piazza;

export const piazzaApi = {
  status: () => getJson(PiazzaStatus, "/api/piazza/status"),
  /** The password goes to TutorAI on this computer, which sends it once to piazza.com and keeps it nowhere. */
  connect: (email: string, password: string) => getJson(PiazzaConnectResult, "/api/piazza/connect", jsonInit("POST", { email, password })),
  disconnect: () => call("/api/piazza/disconnect", jsonInit("POST", {})),
  courses: async () => (await getJson(PiazzaCourses, "/api/piazza/courses")).courses,
  contents: (network: string, fresh = false) => getJson(PiazzaContents, `/api/piazza/contents?network=${encodeURIComponent(network)}${fresh ? "&fresh=1" : ""}`),
  /** Downloads one file into the data folder. Yields progress and ends with done, duplicate or error. */
  async *download(req: PiazzaDownloadRequest): AsyncGenerator<PiazzaDownloadEvent> {
    const r = await call("/api/piazza/download", jsonInit("POST", req));
    yield* ndjson(PiazzaDownloadEvent, r);
  },
};
export type PiazzaApi = typeof piazzaApi;
