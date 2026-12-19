# StudyNook

A personal, NotebookLM-style study tool that only uses the sources you give it. Upload your class material, then:

- **Chat with your notes.** Answers come from your sources, with numbered quotes you can click to check.
- **Flashcards with spaced repetition.** AI-generated or your own, scheduled so each card comes back right before you'd forget it. Export to Anki or Quizlet.
- **Practice quizzes.** Exam-style multiple choice with explanations. The app tracks which topics you miss and leans the next quiz toward them. One click turns your misses into flashcards.
- **Study guides.** Full guide, key-terms glossary, outline, cram sheet, comparison tables of look-alike concepts, or your own instructions. Copy, download as Markdown, or print to PDF.
- **Audio overviews.** A two-host, podcast-style walkthrough of your material, read aloud by your browser's built-in voices.

Each class gets its own **notebook**. Everything is saved in your browser. There's no server and no account.

> **Two versions live in this repo.**
> - **This folder (root):** the GitHub Pages site. It runs anywhere and uses your own Claude API key.
> - **[`claude-version/`](claude-version/):** runs inside Claude as an artifact. It needs no API key (it uses your Claude plan), reads handwritten Notability notes, uses Claude's voices, and syncs across devices.

---

## Put it on GitHub Pages (about 5 minutes)

1. **Create a repo.** On GitHub, click **New repository**, name it (e.g. `studynook`), and create it.
2. **Upload the files.** On the new repo's page, click **uploading an existing file** and drag in *everything inside this folder* (`index.html`, `README.md`, `.nojekyll`, and the `css` and `js` folders). Commit.
3. **Turn on Pages.** Go to **Settings → Pages**. Under *Build and deployment*, choose **Deploy from a branch**, branch **main**, folder **/ (root)**, and save.
4. After a minute your app is live at `https://<your-username>.github.io/studynook/`. Bookmark it, or use "Add to Home Screen" on your phone.

> **Public vs private repo:** Only the *code* goes on GitHub. Your notes, flashcards and API key never do. A public repo is fine. A private repo with Pages needs a paid GitHub plan.

## Get a Claude API key

1. Go to **console.anthropic.com**, sign in, and add a small amount of credit under **Billing**.
2. **Set a monthly spend limit** (Settings → Limits) so costs can't surprise you.
3. Create a key under **API Keys**. Then open StudyNook, go to **Settings**, paste the key, and save.

The key is stored in this browser's `localStorage` on your device only. Calls go straight from your browser to Anthropic. Anyone who uses this browser profile could find the key, so use **Remove key** on shared computers.

### Keeping costs low

- Each request sends your **active sources** along with it. On the Sources tab, untick chapters you aren't studying right now. The token counter shows how much you're sending.
- Chat uses prompt caching, so follow-up questions about the same sources cost less.
- **Haiku** (Settings → Model) is much cheaper and good enough for flashcards and quizzes. Use **Sonnet** for chat and study guides.
- Generate once, study many times. Flashcard reviews, retaking saved guides and replaying audio cost nothing.

## Make it yours

- **Settings → About me / How I like to learn** shapes every answer. For example: plain language first, mnemonics, clinical examples, flag likely exam material.
- Prompts live in plain JavaScript and are easy to edit:
  - `js/claude.js`: the shared tutor personality (`tutorSystem`)
  - `js/views/cards.js`, `quiz.js`, `guides.js`, `audio.js`: each feature's prompt and options
  - `js/views/guides.js`: add new study-guide types to the `TYPES` list
- Colors and fonts are CSS variables at the top of `css/styles.css` (with automatic dark mode).

## Backups and moving devices

Data lives in this browser's IndexedDB, so it doesn't sync between your laptop and phone automatically. Use **Settings → Export backup** and **Import backup** to move it. Export now and then for safety.

## Run it locally (optional)

ES modules need a local server rather than double-clicking the file:

```bash
cd studynook
python3 -m http.server 8000
# open http://localhost:8000
```

## How it's built

Plain HTML/CSS/JavaScript with no build step and nothing to install. Libraries load from jsDelivr only when needed: pdf.js (reading PDFs), mammoth (Word files), marked + DOMPurify (rendering Markdown safely). AI calls go to the Claude Messages API, using citations for chat.

```
index.html
css/styles.css
js/app.js            app shell, notebooks, tabs, settings
js/claude.js         API calls, personalization, JSON helpers
js/db.js             IndexedDB storage, backup/restore
js/srs.js            spaced-repetition scheduling (SM-2 style)
js/ui.js             DOM + Markdown helpers
js/views/*.js        Sources, Chat, Flashcards, Quiz, Study guides, Audio
```

## Ideas for later

- Photos of handwritten notes or textbook pages (Claude can read images)
- Higher-quality AI voices for audio overviews, downloadable as MP3
- Sync across devices (e.g. a private GitHub Gist or Supabase)
- Exam countdown with a daily review plan
- Image-occlusion cards for anatomy diagrams
