import { describe, expect, it } from "vitest";
import { planSync, type KnownFile } from "./plan.ts";
import {
  DeliveryInfo,
  looksLikeMp4,
  videoDeliveryIdOf,
  videoFileName,
  videoKey,
  videoUrlOf,
  SessionsAnswer,
  deliveryIdOf,
  folderIdFrom,
  isRecordingKey,
  panoptoDate,
  panoptoHostAllowed,
  parseSrt,
  recordingFiles,
  recordingKey,
  recordingsOf,
  srtToMarkdown,
} from "./panopto.ts";

/* Synthetic captions only: no real lecture text. */
const SRT = `1
00:00:00,000 --> 00:00:04,000
[Auto-generated transcript. Edits may have been applied for clarity.]

2
00:00:04,000 --> 00:00:09,500
שלום לכולם, היום נדבר על <i>גרפים</i>.

3
00:01:59,000 --> 00:02:03,000
נתחיל בהגדרה.

4
00:02:05,000 --> 00:02:08,000
גרף הוא זוג של קבוצות.

5
01:00:00,000 --> 01:00:02,000
סוף.
`;

const ID = "0d6c3b5e-1a2b-4c3d-8e9f-0123456789ab";

describe("panopto", () => {
  it("allows only Panopto's hosted sites, plus hosts an institution names", () => {
    expect(panoptoHostAllowed("runi.cloud.panopto.eu")).toBe(true);
    expect(panoptoHostAllowed("uni.hosted.panopto.com")).toBe(true);
    expect(panoptoHostAllowed("panopto.eu")).toBe(false);
    expect(panoptoHostAllowed("evilpanopto.eu")).toBe(false);
    expect(panoptoHostAllowed("panopto.eu.evil.org")).toBe(false);
    expect(panoptoHostAllowed("x..panopto.com")).toBe(false);
    expect(panoptoHostAllowed("video.uni.ac.il")).toBe(false);
    expect(panoptoHostAllowed("video.uni.ac.il", ["video.uni.ac.il"])).toBe(true);
  });

  it("finds the folder in the address Panopto redirects to", () => {
    expect(folderIdFrom(`/Panopto/Pages/Sessions/List.aspx?embedded=1#folderID=%22${ID.toUpperCase()}%22`)).toBe(ID);
    expect(folderIdFrom(`https://x.panopto.eu/Panopto/Pages/Sessions/List.aspx#folderID="${ID}"`)).toBe(ID);
    expect(folderIdFrom("/Panopto/Pages/Sessions/List.aspx")).toBeNull();
  });

  it("keys recordings by their id and refuses anything else", () => {
    expect(recordingKey(ID.toUpperCase())).toBe(`panopto:${ID}`);
    expect(isRecordingKey(`panopto:${ID}`)).toBe(true);
    expect(deliveryIdOf(`panopto:${ID}`)).toBe(ID);
    expect(deliveryIdOf("panopto:../../etc")).toBeNull();
    expect(deliveryIdOf("11:/file.pdf")).toBeNull();
  });

  it("reads Panopto's dates", () => {
    expect(panoptoDate("/Date(1769002156000)/")).toBe(1769002156);
    expect(panoptoDate(null)).toBe(0);
    expect(panoptoDate("yesterday")).toBe(0);
  });

  it("turns a folder listing into rows; a recording without captions says so up front", () => {
    const answer = SessionsAnswer.parse({
      d: {
        TotalNumber: 3,
        Results: [
          { DeliveryID: ID, SessionName: "הרצאה 1", StartTime: "/Date(1769002156000)/", Duration: 5221.5, HasCaptions: true, ViewerUrl: `https://x.panopto.eu/Panopto/Pages/Viewer.aspx?id=${ID}`, Extra: 1 },
          { DeliveryID: "1d6c3b5e-1a2b-4c3d-8e9f-0123456789ab", SessionName: "בדיקת סאונד", Duration: 7, HasCaptions: false },
          { DeliveryID: "2d6c3b5e-1a2b-4c3d-8e9f-0123456789ab", SessionName: "שידור חי", IsBroadcast: true, HasCaptions: false },
        ],
      },
    });
    const recs = recordingsOf(answer, { cmid: 77, name: "Panopto 2026" });
    expect(recs).toHaveLength(2);
    const files = recordingFiles(recs);
    expect(files[0]).toEqual({ key: `panopto:${ID}`, cmid: 77, modname: "panopto", section: "Panopto 2026", activity: "Panopto 2026", filename: "הרצאה 1.md", filepath: "/", size: 5222, modified: 1769002156 });
    expect(files[1].note).toBe("no_transcript");

    const plan = planSync(files, []);
    expect(plan.inserts.map((i) => i.state)).toEqual(["new", "unsupported"]);
  });

  it("offers a recording again once its captions appear", () => {
    const [file] = recordingFiles([{ key: `panopto:${ID}`, deliveryId: ID, cmid: 1, activity: "Panopto", name: "R", start: 5, seconds: 60, captions: true, viewerUrl: null }]);
    const known: KnownFile[] = [{ id: 9, remote_key: file.key, size: 60, remote_modified: 5, state: "unsupported", present: true, changed: false, source_id: null }];
    expect(planSync([file], known).updates).toEqual([{ id: 9, state: "new" }]);
  });

  it("reads captions: drops tags and the auto-generated notice", () => {
    const { cues, automatic } = parseSrt(SRT);
    expect(automatic).toBe(true);
    expect(cues[0]).toEqual({ at: 4, text: "שלום לכולם, היום נדבר על גרפים." });
    expect(cues).toHaveLength(4);
    expect(parseSrt("").cues).toHaveLength(0);
  });

  it("writes a transcript in two-minute parts, with the date, a link and a note", () => {
    const md = srtToMarkdown(SRT, { title: "הרצאה 1\n# x", start: 1769002156, viewerUrl: "https://x.panopto.eu/Panopto/Pages/Viewer.aspx?id=1", lang: "he" });
    expect(md).toContain("# הרצאה 1 x\n");
    expect(md).toContain("2026-01-21");
    expect(md).toContain("[להקלטה](https://x.panopto.eu/Panopto/Pages/Viewer.aspx?id=1)");
    expect(md).toContain("> תמלול אוטומטי");
    expect(md).toContain("## 0:00\n\nשלום לכולם, היום נדבר על גרפים. נתחיל בהגדרה.");
    expect(md).toContain("## 2:00\n\nגרף הוא זוג של קבוצות.");
    expect(md).toContain("## 1:00:00\n\nסוף.");
    expect(srtToMarkdown(SRT, { title: "L", start: 0, viewerUrl: null, lang: "en" })).toContain("Automatic transcript");
  });
});

describe("video for offline viewing", () => {
  const id = "0b7dca82-ae44-4b86-998c-b43a014fca23";
  it("keys", () => {
    expect(videoDeliveryIdOf(videoKey(id.toUpperCase()))).toBe(id);
    expect(videoDeliveryIdOf("panopto:" + id)).toBeNull();
    expect(videoDeliveryIdOf("panopto-video:../x")).toBeNull();
    expect(isRecordingKey(videoKey(id))).toBe(false);
  });
  it("picks the official address, then the podcast MP4", () => {
    expect(videoUrlOf({ DownloadUrl: "https://a.panopto.eu/d.mp4" })).toEqual({ url: "https://a.panopto.eu/d.mp4", official: true });
    expect(videoUrlOf({ DownloadUrl: null, Delivery: { PodcastStreams: [{ StreamUrl: "https://x.cloudfront.net/s/1.mp4?sig=1" }], Streams: [{ StreamUrl: "https://x.cloudfront.net/s/2.mp4" }] } })).toEqual({ url: "https://x.cloudfront.net/s/1.mp4?sig=1", official: false });
    expect(videoUrlOf({ Delivery: { PodcastStreams: [], Streams: [{ StreamUrl: "https://x.cloudfront.net/s/master.m3u8" }] } })).toBeNull();
    expect(DeliveryInfo.parse({ DownloadUrl: null, Delivery: { PodcastStreams: null, Extra: 1 }, Other: 2 })).toBeTruthy();
  });
  it("checks the file and names it by date", () => {
    expect(looksLikeMp4(new Uint8Array([0, 0, 0, 20, 102, 116, 121, 112, 105]))).toBe(true);
    expect(looksLikeMp4(new TextEncoder().encode("<!DOCTYPE html>"))).toBe(false);
    expect(videoFileName("Lecture (HEB)", Date.UTC(2026, 2, 16, 13, 30) / 1000)).toBe("2026-03-16 · Lecture (HEB).mp4");
  });
});
