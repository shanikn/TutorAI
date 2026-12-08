# Importing your course materials from Moodle

TutorAI can connect to your institution's Moodle, show your courses, and import the files you choose, so you don't have to download and upload them one by one. It works in **TutorAI installed on your computer** (not on the website), and today at **Reichman University**.

## How it works

1. On the home page press **Import from Moodle** and pick your institution.
2. Press **Sign in to Moodle**. Your institution's normal sign-in page opens in a new tab. Sign in as you always do.
3. Come back to TutorAI:
   - On a Mac, your browser asks whether to open TutorAI. Allow it, and you're connected.
   - Otherwise, the Moodle page shows one link in a box. Right-click it, choose **Copy Link Address**, and paste it into TutorAI.
4. Pick the courses to bring in. For each course you see its files, already ticked. Untick what you don't want and press **Import**.

Later, when you open a course's Materials tab, TutorAI checks Moodle and tells you if there are new files. It never downloads or analyzes anything until you press Import.

## Lecture transcripts from Panopto

If the course has a Panopto activity in Moodle, its lecture recordings appear in the same list, under **Lecture recordings**, with their date and length. Tick the ones you want and press Import. TutorAI imports the recording's **transcript** (the automatic captions Panopto made), not the video. The transcript becomes study material like any file: the tutor, summaries and quizzes use what was said in class, and cite the time in the lecture.

- TutorAI opens Panopto the way Moodle does when you click the activity, with the Moodle connection you already have. There is nothing else to sign in to.
- Some recordings have no transcript; they are marked **No transcript in Panopto**. If Panopto adds one later, the recording is offered again.
- With TutorAI Local you can also download a recording's video for offline viewing. It is for personal use only and is your own responsibility: the recording's copyright belongs to the lecturer and the institution, you must follow Panopto's terms and your institution's rules, and you may not share or publish it. TutorAI's authors don't download, keep or see recordings, and TutorAI is not affiliated with Panopto or any institution. The app shows this once before the first download.
- Automatic transcripts get names and terms wrong sometimes; each transcript says so at the top.
- The design is in [rfc-panopto.md](rfc-panopto.md).

## Deadlines and open assignments

Once a course is linked, TutorAI shows what is due in it:

- **Home → Coming up in Moodle** lists anything late and what is due in the next two weeks, across your linked courses.
- **The course's Materials tab → Assignments and deadlines** lists the course's assignments: open ones first, then those that open later, then (folded) the ones you handed in or that closed.

Each one shows when it is due and whether you handed it in ("Not submitted", "Draft", "Submitted", "Late", "Extension to …"), with a link to open it in Moodle. TutorAI checks again when you open the page if the last check is over half an hour old, and when you press **Update**. Handing in is still done in Moodle. TutorAI doesn't read grades or feedback. The design is in [rfc-moodle-deadlines.md](rfc-moodle-deadlines.md).

## What TutorAI can and cannot see

- It can **read** the list of your courses and the files in them, and the dates of your assignments and whether you handed them in, with your own account: exactly what you can see in Moodle yourself. It doesn't read grades or feedback. In Panopto it reads the list of a course's recordings and their captions, and a recording's video only when you ask to download it.
- It **never changes anything** in Moodle: no submissions, no posts, no marks.
- It **never sees your password**. You type it on your institution's page, not in TutorAI.
- Your files stay on your computer, in your TutorAI folder, like files you upload by hand. Nothing is shared with other students, and there is no TutorAI server.

## Where the connection is kept

After you sign in, Moodle gives TutorAI a key (a "token") for your account. It is kept in a private file on your computer (`~/.tutorai/moodle`), not in your browser and not in your TutorAI data folder, so backing up or syncing that folder never copies it.

The key is the same one the Moodle app on your phone uses. Your institution limits how long it lasts, usually about 12 weeks, and it may have started before you connected TutorAI. When it ends, TutorAI says so and you sign in again with one button. Your courses and imported files are not affected.

## Disconnecting

**Settings → Data → Moodle → Disconnect** deletes the key from your computer. To cancel the key in Moodle itself as well, open Moodle → your profile → Preferences → **Security keys** → Reset. That also signs out the Moodle app on your phone, because it is the same key.

## What can't be imported

- External tools other than Panopto (Zoom and similar).
- Quizzes, forums and assignments themselves.
- Text written directly in Moodle pages (planned).
- Files that aren't PDF, PowerPoint (PPTX), Word (DOCX) or text, and files over 60 MB.

TutorAI tells you how many of these it found in a course.

## Other institutions

Only Reichman is supported today. Whether another institution can be added depends on its Moodle: it must allow apps to connect (Moodle's "mobile service"). Some institutions have that turned off, and there TutorAI cannot connect; you can still upload files by hand. The survey of Israeli institutions is in [rfc-moodle.md](rfc-moodle.md#appendix-a-institutions).
