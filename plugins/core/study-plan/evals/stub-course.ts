import type { ConceptInfo, ExamAnalysis, ExamBlueprint, ExamQuestionType, StudyState } from "@tutorai/sdk";
import { buildExamBlueprint, type Source } from "@tutorai/core";

/**
 * A realistic made-up course (probability: 12 lectures, 31 concepts, 3 past exams) for unit tests of
 * the planner and for trying the planner's prompt on a stand-in model (scripts/agent/plan-stub.ts).
 * It is test data only: nothing here ships in the app.
 */

type Row = [name: string, prerequisites: string[], mastery?: number, attempts?: number];
const LECTURES: { title: string; stressed?: string[]; concepts: Row[] }[] = [
  { title: "מרחב מדגם ומאורעות", concepts: [["מרחב מדגם", [], 0.85, 6], ["מאורעות", ["מרחב מדגם"], 0.82, 5], ["אקסיומות ההסתברות", ["מאורעות"], 0.7, 4]] },
  { title: "קומבינטוריקה", concepts: [["קומבינטוריקה", ["מרחב מדגם"], 0.45, 3], ["מרחב מדגם אחיד", ["קומבינטוריקה", "אקסיומות ההסתברות"], 0.4, 2]] },
  {
    title: "הסתברות מותנית ובייס",
    stressed: ["בכל מבחן יש שאלה על בייס; לצייר עץ הסתברויות לפני שמחשבים"],
    concepts: [["הסתברות מותנית", ["אקסיומות ההסתברות"], 0.35, 4], ["נוסחת ההסתברות השלמה", ["הסתברות מותנית"], 0.3, 2], ["נוסחת בייס", ["נוסחת ההסתברות השלמה"], 0.25, 3]],
  },
  { title: "אי-תלות", concepts: [["אי-תלות", ["הסתברות מותנית"], 0.3, 1]] },
  { title: "משתנים מקריים בדידים", concepts: [["משתנה מקרי בדיד", ["אקסיומות ההסתברות"]], ["פונקציית הסתברות", ["משתנה מקרי בדיד"]], ["תוחלת", ["פונקציית הסתברות"]]] },
  { title: "שונות והתפלגויות בדידות", concepts: [["שונות", ["תוחלת"]], ["התפלגות בינומית", ["אי-תלות", "פונקציית הסתברות", "קומבינטוריקה"]], ["התפלגות גיאומטרית", ["אי-תלות", "פונקציית הסתברות"]]] },
  { title: "התפלגות פואסון", concepts: [["התפלגות פואסון", ["פונקציית הסתברות"]], ["קירוב פואסון לבינומי", ["התפלגות פואסון", "התפלגות בינומית"]]] },
  { title: "משתנים מקריים רציפים", concepts: [["משתנה מקרי רציף", ["משתנה מקרי בדיד"]], ["פונקציית צפיפות", ["משתנה מקרי רציף"]], ["התפלגות מעריכית", ["פונקציית צפיפות"]], ["חוסר זיכרון", ["התפלגות מעריכית", "התפלגות גיאומטרית"]]] },
  { title: "התפלגות נורמלית", stressed: ["חובה לדעת לקרוא את טבלת Z; היא מצורפת למבחן"], concepts: [["התפלגות נורמלית", ["פונקציית צפיפות", "שונות"]], ["תקנון", ["התפלגות נורמלית"]]] },
  { title: "התפלגות משותפת", concepts: [["התפלגות משותפת", ["פונקציית הסתברות", "אי-תלות"]], ["התפלגות שולית", ["התפלגות משותפת"]], ["שונות משותפת", ["התפלגות משותפת", "שונות"]], ["מתאם", ["שונות משותפת"]]] },
  { title: "אי-שוויונים וחוק המספרים הגדולים", concepts: [["אי-שוויון מרקוב", ["תוחלת"]], ["אי-שוויון צ'בישב", ["אי-שוויון מרקוב", "שונות"]], ["חוק המספרים הגדולים", ["אי-שוויון צ'בישב"]]] },
  { title: "משפט הגבול המרכזי", concepts: [["משפט הגבול המרכזי", ["התפלגות נורמלית", "חוק המספרים הגדולים"]], ["קירוב נורמלי לבינומי", ["משפט הגבול המרכזי", "התפלגות בינומית"]]] },
];

export const stubConcepts: ConceptInfo[] = LECTURES.flatMap((l) =>
  l.concepts.map(([name, prerequisites, mastery = 0.2, attempts = 0]) => ({ name, nameEn: "", definition: "", prerequisites, mastery, attempts })),
);

type Q = [type: ExamQuestionType, points: number, concepts: string[], difficulty: number, gist: string];
const EXAMS: { id: number; label: string; questions: Q[] }[] = [
  {
    id: 41,
    label: "תשפ\"ג מועד א",
    questions: [
      ["computation", 20, ["נוסחת בייס", "נוסחת ההסתברות השלמה"], 2, "בדיקה רפואית עם שיעורי טעות: ההסתברות שנבדק חולה בהינתן תוצאה חיובית."],
      ["computation", 20, ["התפלגות בינומית", "תוחלת", "שונות"], 2, "מספר המוצרים הפגומים במשלוח: התפלגות, תוחלת ושונות."],
      ["computation", 20, ["התפלגות נורמלית", "תקנון"], 2, "ציוני מבחן מתפלגים נורמלית: אחוז הנבחנים מעל סף, וסף לעשירון העליון."],
      ["computation", 20, ["התפלגות משותפת", "התפלגות שולית", "שונות משותפת"], 3, "טבלת התפלגות משותפת: שוליות, אי-תלות ושונות משותפת."],
      ["proof", 20, ["אי-שוויון צ'בישב", "אי-שוויון מרקוב"], 3, "להוכיח את אי-שוויון צ'בישב מתוך מרקוב ולהפעיל אותו על ממוצע מדגם."],
    ],
  },
  {
    id: 42,
    label: "תשפ\"ד מועד א",
    questions: [
      ["computation", 20, ["נוסחת בייס", "הסתברות מותנית"], 2, "שלושה מפעלים עם שיעורי פגמים שונים: מאיזה מפעל הגיע מוצר פגום."],
      ["computation", 20, ["התפלגות גיאומטרית", "תוחלת", "חוסר זיכרון"], 2, "ניסיונות עד הצלחה ראשונה: תוחלת, והסתברות בהינתן שכבר נכשלו k פעמים."],
      ["computation", 20, ["התפלגות מעריכית", "פונקציית צפיפות"], 2, "זמן המתנה מעריכי: הסתברויות, חציון ותוחלת מתוך הצפיפות."],
      ["computation", 20, ["שונות משותפת", "מתאם", "התפלגות משותפת"], 3, "שני משתנים תלויים: שונות של סכום ומקדם המתאם."],
      ["computation", 20, ["משפט הגבול המרכזי", "קירוב נורמלי לבינומי"], 3, "קירוב נורמלי להסתברות שסכום של 100 משתנים עובר סף."],
    ],
  },
  {
    id: 43,
    label: "תשפ\"ד מועד ב",
    questions: [
      ["computation", 20, ["הסתברות מותנית", "אי-תלות", "נוסחת בייס"], 2, "שליפת כדורים משני כדים: הסתברות מותנית, בייס ובדיקת אי-תלות."],
      ["computation", 20, ["התפלגות פואסון", "קירוב פואסון לבינומי"], 2, "מספר פניות למוקד בשעה, וקירוב פואסון להתפלגות בינומית."],
      ["computation", 20, ["התפלגות נורמלית", "תקנון", "משפט הגבול המרכזי"], 2, "משקל אריזות נורמלי: הסתברות לממוצע של 25 אריזות."],
      ["computation", 20, ["התפלגות משותפת", "התפלגות שולית", "תוחלת"], 3, "צפיפות משותפת פשוטה: שוליות ותוחלת מותנית."],
      ["proof", 20, ["תוחלת", "שונות"], 3, "להוכיח את נוסחת השונות של סכום משתנים בלתי תלויים."],
    ],
  },
];

export function stubExams(count = EXAMS.length): ExamBlueprint | null {
  const analyzed = EXAMS.slice(0, count).map((e) => ({
    source: { id: e.id, name: `מבחן ${e.label}.pdf` } as Source,
    analysis: {
      exam_label: e.label,
      duration_minutes: 180,
      total_points: 100,
      materials_allowed: "דף נוסחאות וטבלת Z מצורפים",
      structure_notes: "חמש שאלות חישוב והוכחה, 20 נקודות כל אחת, חובה לענות על כולן. בכל שאלה שניים-שלושה סעיפים.",
      questions: e.questions.map(([type, points, concepts, difficulty, gist], i) => ({ ref: `שאלה ${i + 1}`, type, points, concepts, skill: type === "proof" ? "prove" : "apply", difficulty, gist, citations: [`S${e.id * 10 + i}`] })),
    } satisfies ExamAnalysis,
  }));
  return buildExamBlueprint(analyzed, stubConcepts.map((c) => ({ name: c.name, name_en: c.nameEn })));
}

export const stubStudy: StudyState = {
  lectures: LECTURES.map((l, i) => ({ n: i + 1, title: l.title, concepts: l.concepts.map(([name]) => name), buildsOn: [], emphasized: l.stressed ?? [] })),
  weekMinutes: null,
  busyDays: [],
  mistakes: [
    { concept: "נוסחת בייס", open: 3 },
    { concept: "קומבינטוריקה", open: 2 },
  ],
  cardsDue: 14,
  plan: null,
};
