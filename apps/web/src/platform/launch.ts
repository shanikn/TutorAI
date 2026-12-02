/**
 * From the website to TutorAI on the computer. The installed TutorAI registers `tutorai://open`
 * (apps/local/src/launch-link.ts), which does what its icon does. The website can't ask whether
 * TutorAI is installed (the local server refuses other pages on purpose, SECURITY.md), so it
 * remembers it in this browser: once the install command was copied here, or the link once worked.
 */

const KNOWN_KEY = "tutorai.hasComputerApp";
const STAY_KEY = "tutorai.stayOnWebsite";
export const LAUNCH_URL = "tutorai://open";

export function knowsComputerApp(): boolean {
  try {
    return localStorage.getItem(KNOWN_KEY) === "1" || localStorage.getItem("tutorai.installCopied") === "1";
  } catch {
    return false;
  }
}

export function rememberComputerApp() {
  try {
    localStorage.setItem(KNOWN_KEY, "1");
  } catch {
    /* private mode */
  }
}

export function forgetComputerApp() {
  try {
    localStorage.removeItem(KNOWN_KEY);
    localStorage.removeItem("tutorai.installCopied");
  } catch {
    /* private mode */
  }
}

/** "Continue on the website" for this tab: no automatic switch again until it is closed. */
export const stayOnWebsite = () => {
  try {
    sessionStorage.setItem(STAY_KEY, "1");
  } catch {
    /* fine */
  }
};
export const staysOnWebsite = () => {
  try {
    return sessionStorage.getItem(STAY_KEY) === "1";
  } catch {
    return false;
  }
};

/**
 * Opens TutorAI on the computer. Resolves "opened" when the browser handed the link to the system
 * (the page loses focus: the "Open TutorAI?" prompt or TutorAI's own tab), or "nothing" after
 * `waitMs` without a sign, which usually means TutorAI isn't installed here.
 */
export function openOnComputer(waitMs = 2500): Promise<"opened" | "nothing"> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (r: "opened" | "nothing") => {
      if (settled) return;
      settled = true;
      window.removeEventListener("blur", onAway);
      document.removeEventListener("visibilitychange", onAway);
      clearTimeout(timer);
      if (r === "opened") rememberComputerApp();
      resolve(r);
    };
    const onAway = () => (document.hidden || !document.hasFocus()) && done("opened");
    window.addEventListener("blur", onAway);
    document.addEventListener("visibilitychange", onAway);
    const timer = setTimeout(() => done("nothing"), waitMs);
    // Chromium (the browsers TutorAI recommends) stays on the page when no program takes the link;
    // elsewhere a hidden iframe avoids an "address not understood" page.
    if (/Chrome|Edg\//.test(navigator.userAgent)) window.location.href = LAUNCH_URL;
    else {
      const frame = document.createElement("iframe");
      frame.style.display = "none";
      frame.src = LAUNCH_URL;
      document.body.appendChild(frame);
      setTimeout(() => frame.remove(), waitMs + 500);
    }
  });
}
