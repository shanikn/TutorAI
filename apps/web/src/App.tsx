import { useEffect, useState } from "react";
import { FolderOpen, Monitor } from "lucide-react";
import { Engine, setEngine, useEngine } from "./engine.ts";
import { restoreStorage, type DataRoot } from "./platform/storage.ts";
import { Alert, Button, Modal, Spinner, errorMessage } from "./ui/components.tsx";
import { ApiKeyForm } from "./ui/ApiKey.tsx";
import { CitationProvider } from "./ui/Citations.tsx";
import { Onboarding } from "./views/Onboarding.tsx";
import { FirstCourse } from "./views/FirstCourse.tsx";
import { Home, NewCourse } from "./views/Home.tsx";
import { Crumbs, Shell, sectionLabel } from "./ui/Shell.tsx";
import { CourseView } from "./views/Course.tsx";
import { Settings } from "./views/Settings.tsx";
import { Processing } from "./views/Processing.tsx";
import { href, useRoute } from "./router.ts";
import { isPlanProvider, secrets } from "./platform/secrets.ts";
import { detectLocalServer, localApi, localNeedsOpen, localServer } from "./platform/local-server.ts";
import { t, useLanguage } from "./i18n.tsx";
import { forgetComputerApp, knowsComputerApp, openOnComputer, staysOnWebsite, stayOnWebsite } from "./platform/launch.ts";

type Boot =
  | { stage: "loading" }
  | { stage: "onboarding" }
  | { stage: "permission"; folderName: string; grant: () => Promise<DataRoot | null> }
  | { stage: "ready" }
  | { stage: "error"; message: string }
  | { stage: "open-from-icon" }
  | { stage: "handoff" };

export function App() {
  useLanguage(); // the whole tree re-renders in the new language when it changes
  const [boot, setBoot] = useState<Boot>({ stage: "loading" });
  // Just finished onboarding with a real AI and no courses yet: bring in the lectures first.
  const [firstCourse, setFirstCourse] = useState(false);

  const startWith = async (root: DataRoot, db?: Uint8Array, fromOnboarding?: { demo: boolean }) => {
    try {
      const engine = await Engine.start(root, db);
      setEngine(engine);
      if (fromOnboarding && !fromOnboarding.demo && engine.store.courses().length === 0) setFirstCourse(true);
      setBoot({ stage: "ready" });
    } catch (e) {
      setBoot({ stage: "error", message: errorMessage(e) });
    }
  };

  const load = async (handoff = true) => {
      // Served by TutorAI Local? Then take the saved provider choice from the server first.
      const local = await detectLocalServer();
      if (localNeedsOpen()) return setBoot({ stage: "open-from-icon" });
      // The website, in a browser that has TutorAI installed: go there instead (platform/launch.ts).
      if (!local && handoff && knowsComputerApp() && !staysOnWebsite()) return setBoot({ stage: "handoff" });
      if (local) secrets.hydrate(await localApi.settings());
      const r = await restoreStorage();
      const configured =
        secrets.getApiKey() || secrets.keyIsSessionOnly() || secrets.isDemo() || secrets.getLocal() || (local && isPlanProvider(secrets.getProvider()));
      if (r.status === "ready" && configured) await startWith(r.root);
      else if (r.status === "needs-permission") setBoot({ stage: "permission", folderName: r.folderName, grant: r.grant });
      else setBoot({ stage: "onboarding" });
  };

  useEffect(() => {
    load().catch((e) => setBoot({ stage: "error", message: errorMessage(e) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (boot.stage === "loading")
    return (
      <div className="flex h-screen items-center justify-center">
        <Spinner label={t("טוען…", "Loading…")} />
      </div>
    );
  if (boot.stage === "error")
    return (
      <div className="mx-auto max-w-lg p-8">
        <Alert kind="error">{t("שגיאה בטעינה:", "Failed to load:")} {boot.message}</Alert>
      </div>
    );
  if (boot.stage === "handoff")
    return (
      <Handoff
        onStay={(forget) => {
          stayOnWebsite();
          if (forget) forgetComputerApp();
          setBoot({ stage: "loading" });
          load(false).catch((e) => setBoot({ stage: "error", message: errorMessage(e) }));
        }}
      />
    );
  if (boot.stage === "onboarding") return <Onboarding onDone={(root, demo) => void startWith(root, undefined, { demo })} />;
  if (boot.stage === "open-from-icon")
    return (
      <div className="mx-auto mt-[15vh] max-w-md space-y-3 p-6 text-center">
        <h1 className="text-2xl font-semibold">TutorAI</h1>
        <p className="text-slate-600">{t("פתחו את TutorAI מהסמל שלו (או הריצו tutorai בטרמינל). כך הוא נפתח בצורה מאובטחת.", "Open TutorAI from its icon (or run tutorai in Terminal). That opens it securely.")}</p>
      </div>
    );
  if (boot.stage === "permission")
    return (
      <div className="mx-auto mt-[15vh] max-w-md space-y-4 p-6 text-center">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl tile-grad-6 text-ink/80"><FolderOpen size={26} strokeWidth={1.7} /></div>
        <h1 className="text-2xl font-semibold">{t("ברוכים השבים!", "Welcome back!")}</h1>
        <p className="text-slate-600">
          {t("הנתונים שלכם שמורים בתיקייה", "Your data is saved in the folder")} <b>{boot.folderName}</b>. {t("הדפדפן מבקש אישור לגשת אליה שוב.", "The browser needs your permission to access it again.")}
        </p>
        <Button
          size="lg"
          onClick={async () => {
            const root = await boot.grant();
            if (root) await startWith(root);
          }}
        >
          {t("המשך עם התיקייה", "Continue with this folder")}
        </Button>
        <div>
          <button className="text-sm text-slate-500 underline" onClick={() => setBoot({ stage: "onboarding" })}>
            {t("לבחור תיקייה אחרת", "Choose a different folder")}
          </button>
        </div>
      </div>
    );
  if (firstCourse) {
    const total = localServer() ? 3 : 4;
    return <FirstCourse step={total - 1} total={total} onDone={() => setFirstCourse(false)} />;
  }
  return (
    <CitationProvider>
      <Layout />
      <SessionKeyPrompt />
    </CitationProvider>
  );
}

/** The student chose not to save their key: ask for it once per tab, or continue in demo mode. */
function SessionKeyPrompt() {
  const engine = useEngine();
  const [open, setOpen] = useState(() => secrets.needsSessionKey());
  return (
    <Modal open={open} onClose={() => setOpen(false)} title={t("המפתח שלכם לא נשמר", "Your key isn't saved")}>
      <p className="mb-4 text-sm text-muted">
        {t(
          "בחרתם לא לשמור את מפתח ה-API בדפדפן. הדביקו אותו כדי להמשיך, או המשיכו במצב הדגמה.",
          "You chose not to save your API key in this browser. Paste it to continue, or continue in demo mode.",
        )}
      </p>
      <ApiKeyForm
        large
        defaultRemember={false}
        submitLabel={t("המשך", "Continue")}
        onSaved={() => {
          engine.configureLLM();
          setOpen(false);
        }}
      />
      <Button variant="ghost" className="mt-3 w-full" onClick={() => setOpen(false)}>
        {t("המשך במצב הדגמה", "Continue in demo mode")}
      </Button>
    </Modal>
  );
}

function Layout() {
  const engine = useEngine();
  const route = useRoute();
  const [newCourse, setNewCourse] = useState(false);
  const course = route.name === "course" ? engine.store.course(route.id) : null;
  const crumbs =
    route.name === "home"
      ? [{ label: t("בית", "Home") }]
      : route.name === "settings"
        ? [{ label: t("הגדרות", "Settings") }]
        : route.name === "processing"
          ? [{ label: t("עיבוד קבצים", "Processing") }]
        : [
            { label: t("קורסים", "Courses"), href: href.home() },
            { label: course?.name ?? t("קורס", "Course"), href: course ? href.course(course.id) : undefined },
            { label: sectionLabel(route.tab) },
          ];
  return (
    <Shell crumbs={<Crumbs items={crumbs} />} onNewCourse={() => setNewCourse(true)}>
      {route.name === "home" && <Home onNewCourse={() => setNewCourse(true)} />}
      {route.name === "settings" && <Settings />}
      {route.name === "processing" && <Processing />}
      {route.name === "course" && <CourseView id={route.id} tab={route.tab} sub={route.sub} />}
      <NewCourse open={newCourse} onClose={() => setNewCourse(false)} />
    </Shell>
  );
}

/** The website, where TutorAI is installed on this computer: open it there. */
function Handoff({ onStay }: { onStay: (forget: boolean) => void }) {
  const [state, setState] = useState<"trying" | "opened" | "nothing">("trying");
  const attempt = () => {
    setState("trying");
    void openOnComputer().then(setState);
  };
  useEffect(attempt, []);
  return (
    <div className="mx-auto mt-[15vh] max-w-md space-y-4 p-6 text-center" data-testid="handoff">
      <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl tile-grad-6 text-ink/80">
        <Monitor size={26} strokeWidth={1.7} />
      </div>
      <h1 className="text-2xl font-semibold">
        {state === "opened" ? t("TutorAI נפתח במחשב", "TutorAI opened on your computer") : t("פותחים את TutorAI במחשב…", "Opening TutorAI on your computer…")}
      </h1>
      <p className="text-slate-600">
        {state === "opened"
          ? t("הוא בלשונית חדשה. אפשר לסגור את הלשונית הזו.", "It's in a new tab. You can close this one.")
          : state === "nothing"
            ? t("הדפדפן לא פתח אותו לבד. לחצו כדי לפתוח.", "The browser didn't open it by itself. Click to open it.")
            : t("TutorAI מותקן במחשב הזה, ושם הנתונים והמנוי שלכם.", "TutorAI is installed on this computer, and that's where your data and plan are.")}
      </p>
      {state !== "opened" && (
        <Button size="lg" onClick={attempt} disabled={state === "trying"}>
          {state === "trying" ? <Spinner /> : <Monitor size={16} />} {t("פתיחת TutorAI במחשב", "Open TutorAI on this computer")}
        </Button>
      )}
      <div className="space-y-1.5 text-sm">
        <button type="button" className="block w-full cursor-pointer text-slate-500 underline" onClick={() => onStay(false)}>
          {t("להמשיך באתר", "Continue on the website")}
        </button>
        <button type="button" className="block w-full cursor-pointer text-[12.5px] text-slate-400 underline" onClick={() => onStay(true)}>
          {t("TutorAI לא מותקן כאן, לא להציע שוב", "TutorAI isn't installed here, don't offer again")}
        </button>
      </div>
    </div>
  );
}
