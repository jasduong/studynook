# StudyNook: Claude version

This is the same app built to run **inside Claude** as an artifact, so it needs no API key. It uses the Claude features available to artifact pages:

| Feature | How it works here |
| --- | --- |
| AI (chat, flashcards, quizzes, guides, audio scripts) | `sample` capability: asks Claude on your own Claude plan |
| Handwriting (Notability PDFs, photos) | PDF pages are rendered to images with pdf.js and transcribed by Claude |
| Audio overviews | `tts` capability: Claude's voices, with browser voices as fallback |
| Storage | `db` capability: saved privately under your account, synced across devices (falls back to IndexedDB) |
| Saving files | `downloads` capability |

## Differences from the main version

- No API key or settings for it. The first AI action asks you to allow Claude.
- Chat citations: Claude returns quotes, and the app checks each quote word for word against your sources. Any quote it can't find is flagged.
- In-page dialogs replace `confirm()` and `prompt()`, which artifact pages block.
- No printing. Flashcard export is a tab-separated `.txt` file.
- Requests are capped at about 250 KB of text, so untick sources you don't need.

## Running it

This version is meant to run as a Claude artifact. If you open it outside Claude (for example on GitHub Pages at `/studynook/claude-version/`), it still loads and stores data in your browser, but the AI features stay off because there's no Claude runtime.

To update the artifact after editing these files, ask Claude to republish the folder to your StudyNook artifact.

pdf.js (`vendor/`) is bundled locally because artifact pages can only start workers from their own files.
