import type { ReactNode } from "react";
import type { MoodleFileRow, Source, Store } from "@tutorai/core";
import type { MoodleContents } from "@tutorai/local-api";
import type { RemoteCourse } from "@tutorai/moodle";
import type { PiazzaCourse } from "@tutorai/piazza";
import type { Engine } from "../engine.ts";
import { getLanguage } from "../i18n.tsx";
import { dismissNew, errorKindOf, linkNewCourse, refreshCourse, shouldRefresh } from "../moodle/sync.ts";
import { dismissNewPiazza, linkNewPiazzaCourse, piazzaErrorKindOf, refreshPiazzaCourse, shouldRefreshPiazza } from "../piazza/sync.ts";
import { moodleApi, moodleAvailable } from "../platform/moodle.ts";
import { piazzaApi, piazzaAvailable } from "../platform/piazza.ts";
import { suggestCourse } from "../piazza/match.ts";
import { liveConnection, MoodleConnect, moodleProblem, useMoodleStatus } from "./Moodle.tsx";
import { PiazzaConnect, piazzaProblem, usePiazzaStatus } from "./Piazza.tsx";

/**
 * Where course files can come from (docs/rfc-piazza.md §7). The connect dialog, the course picker
 * and the file strip are shared; each source says how to sign in, list, link and import, and which
 * extras it has (lecture recordings and deadlines are Moodle's only).
 */

export type ProviderId = "moodle" | "piazza";

/** A course on the other site, as the picker shows it. `raw` is the source's own record. */
export interface RemoteCourseItem {
  id: string;
  name: string;
  hidden: boolean;
  raw: unknown;
}

export interface ProviderLink {
  /** Moodle: the site the course is on. */
  site?: string;
  remote_name: string;
  last_sync: string | null;
}

export interface ProviderOutcome {
  imported: number;
  duplicates: number;
  failed: number;
  stopped?: string;
}

export interface SourceProvider {
  id: ProviderId;
  /** The site's name; the same in both languages. */
  name: string;
  available(): boolean;
  problem(kind: string | undefined, about?: "file" | "signin"): string;
  errorKindOf(e: unknown): string;
  /** The sign-in dialog. `onConnected` gets the site that was connected. */
  Connect(props: { open: boolean; onClose: () => void; onConnected: (site: string) => void }): ReactNode;
  /** The working connection to start from, or null when the student must sign in first. */
  connection(): Promise<{ site: string; siteName?: string } | null>;
  /** Whether the course's site is connected now (a hook: call it in the same place on every render). */
  useConnected(link: ProviderLink | undefined): { connected: boolean; checked: boolean; reload: () => void };
  courses(site: string): Promise<RemoteCourseItem[]>;
  linkedTo(store: Store, site: string, course: RemoteCourseItem): boolean;
  linkExisting(store: Store, courseId: number, site: string, course: RemoteCourseItem): void;
  linkNew(store: Store, site: string, course: RemoteCourseItem): number;
  link(store: Store, courseId: number): ProviderLink | undefined;
  unlink(store: Store, courseId: number): void;
  files(store: Store, courseId: number): MoodleFileRow[];
  shouldRefresh(link: ProviderLink): boolean;
  refresh(engine: Engine, courseId: number, auto: boolean): Promise<MoodleContents & { recordingsProblem?: string }>;
  progress(engine: Engine, courseId: number): Map<number, number> | undefined;
  import(engine: Engine, courseId: number, rowIds: number[], kinds: Map<number, Source["kind"]>): Promise<ProviderOutcome | null>;
  dismissNew(store: Store, courseId: number): void;
  /**
   * When importing, the TutorAI courses a remote course may be added to instead of a new one, and the
   * suggested one (null: none). Only for sources that offer it; `taken` are courses already chosen.
   */
  existingTargets?(store: Store, course: RemoteCourseItem, taken: Set<number>): { options: { id: number; name: string }[]; suggested: number | null };
  extras: { recordings: boolean; deadlines: boolean; otherSites: boolean };
}

const lang = () => (getLanguage() === "en" ? "en" : "he");

export const moodleProvider: SourceProvider = {
  id: "moodle",
  name: "Moodle",
  available: () => moodleAvailable(),
  problem: (kind, about) => moodleProblem(kind, about),
  errorKindOf,
  Connect: (props) => <MoodleConnect {...props} />,
  connection: async () => {
    const live = liveConnection(await moodleApi.status());
    return live ? { site: live.site, siteName: live.siteName } : null;
  },
  useConnected(link) {
    const { status, reload } = useMoodleStatus(moodleAvailable());
    return { connected: !!link && !!liveConnection(status, link.site), checked: !!status, reload: () => void reload() };
  },
  courses: async (site) =>
    [...(await moodleApi.courses(site, lang()))]
      .sort((a, b) => Number(a.hidden) - Number(b.hidden) || (b.lastaccess ?? 0) - (a.lastaccess ?? 0))
      .map((c) => ({ id: String(c.id), name: c.displayname, hidden: !!c.hidden, raw: c })),
  linkedTo: (store, site, c) => !!store.moodleLinkFor(site, (c.raw as RemoteCourse).id),
  linkExisting: (store, courseId, site, c) => store.linkMoodle(courseId, site, (c.raw as RemoteCourse).id, c.name),
  linkNew: (store, site, c) => linkNewCourse(store, site, c.raw as RemoteCourse),
  link: (store, courseId) => store.moodleLink(courseId),
  unlink: (store, courseId) => store.unlinkMoodle(courseId),
  files: (store, courseId) => store.moodleFiles(courseId),
  shouldRefresh: (link) => shouldRefresh(link as Parameters<typeof shouldRefresh>[0]),
  refresh: async (engine, courseId, auto) => {
    const contents = await refreshCourse(engine.moodleSync, courseId, true);
    // "Check Moodle now" also checks deadlines (docs/rfc-moodle-deadlines.md §6).
    if (!auto) void engine.refreshDeadlines(true);
    return contents;
  },
  progress: (engine, courseId) => engine.moodleImports.get(courseId),
  import: (engine, courseId, rowIds, kinds) => engine.importFromMoodle(courseId, rowIds, kinds),
  dismissNew,
  extras: { recordings: true, deadlines: true, otherSites: true },
};

export const piazzaProvider: SourceProvider = {
  id: "piazza",
  name: "Piazza",
  available: () => piazzaAvailable(),
  problem: (kind) => piazzaProblem(kind),
  errorKindOf: piazzaErrorKindOf,
  Connect: (props) => <PiazzaConnect {...props} />,
  connection: async () => ((await piazzaApi.status()).connection ? { site: "piazza" } : null),
  useConnected(link) {
    const { status, reload } = usePiazzaStatus(piazzaAvailable());
    return { connected: !!link && !!status?.connection, checked: !!status, reload: () => void reload() };
  },
  courses: async () => (await piazzaApi.courses()).map((c) => ({ id: c.id, name: c.term ? `${c.name} (${c.term})` : c.name, hidden: !c.active, raw: c })),
  linkedTo: (store, _site, c) => !!store.piazzaLinkFor(c.id),
  linkExisting: (store, courseId, _site, c) => store.linkPiazza(courseId, c.id, (c.raw as PiazzaCourse).name),
  linkNew: (store, _site, c) => linkNewPiazzaCourse(store, c.raw as PiazzaCourse),
  link: (store, courseId) => store.piazzaLink(courseId),
  unlink: (store, courseId) => store.unlinkPiazza(courseId),
  files: (store, courseId) => store.piazzaFiles(courseId),
  shouldRefresh: (link) => shouldRefreshPiazza(link),
  refresh: (engine, courseId) => refreshPiazzaCourse(engine.piazzaSync, courseId, true),
  progress: (engine, courseId) => engine.piazzaImports.get(courseId),
  import: (engine, courseId, rowIds, kinds) => engine.importFromPiazza(courseId, rowIds, kinds),
  dismissNew: dismissNewPiazza,
  existingTargets(store, c, taken) {
    // A TutorAI course can hold one Piazza course (and a Moodle course besides).
    const free = store.courses().filter((x) => !store.piazzaLink(x.id) && !taken.has(x.id));
    const candidates = free.map((x) => ({ id: x.id, name: x.name, otherNames: [store.moodleLink(x.id)?.remote_name ?? ""].filter(Boolean) }));
    return { options: free.map((x) => ({ id: x.id, name: x.name })), suggested: suggestCourse(c.raw as PiazzaCourse, candidates) };
  },
  extras: { recordings: false, deadlines: false, otherSites: false },
};

export const providers: Record<ProviderId, SourceProvider> = { moodle: moodleProvider, piazza: piazzaProvider };
