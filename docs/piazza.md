# Importing your course files from Piazza

Many courses put their slides, exercises and solutions on Piazza's **Resources** page. TutorAI can connect to your Piazza account, show your courses, and import the files you choose, the same way it does for Moodle. It works in **TutorAI installed on your computer** (not on the website).

## How it works

1. On the home page press **Import from Piazza**.
2. Type your Piazza email and password and press **Sign in**.
3. Pick the courses to bring in. For each course you see the files on its Resources page, already ticked. Untick what you don't want and press **Import**.

You can also link a course you already have: open its Materials tab and press **Link to a Piazza course**.

Later, when you open a course's Materials tab, TutorAI checks Piazza and tells you if there are new files. It never downloads or analyzes anything until you press Import.

## No password?

If you joined Piazza through Moodle or your institution and never set a password, set one on the Piazza website first (from the sign-in page, "Forgot your password?"), then come back to TutorAI.

## What TutorAI can and cannot see

- It can **read** your list of courses and the files on each course's Resources page, with your own account: exactly what you see on Piazza yourself. It doesn't read posts, questions or answers.
- It **never changes anything** on Piazza: no posts, no answers, no changes to your account.
- Your **password is never saved**. TutorAI on your computer sends it once to piazza.com and keeps only the sign-in, in a private file on your computer, until Piazza ends it or you press **Disconnect** in Settings.
- Links on the Resources page are counted but not imported. Files TutorAI can't read (for example zip files) are listed as **Unsupported file type**. Files Piazza lists without an extension are recognized by their content.
- Your files stay on your computer, in your TutorAI folder, like files you upload by hand. Nothing is shared with other students, and there is no TutorAI server.

## If something goes wrong

- **"Your Piazza connection ended."** Piazza signs you out after a while. Press **Sign in again**.
- **"Piazza is limiting automatic requests right now."** Try again later.
- **"Piazza changed and TutorAI can't read this page yet."** Piazza changed its Resources page. You can upload files by hand until TutorAI is updated.

The design is in [rfc-piazza.md](rfc-piazza.md).
