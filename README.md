# Pensieve

Pour your thoughts in. Write like a book, sketch in the margins. A local-first notes app: writing and drawing on one infinite canvas for brain dumps, folders, daily notes with configurable templates, wiki links with backlinks, local backups, and end-to-end encrypted sync through Turso.

## What's in it

- **One canvas per note.** Each note is an infinite Excalidraw canvas, and your writing lives on it directly, as text blocks with no box around them. Draw anywhere around or over the text with the full Excalidraw toolset (pen, shapes, arrows, eraser, images). There's no mode switch and nothing embedded: text and drawing are the same scene.
- **Writing like a document.** A new note opens with the caret already in a text block. Click anywhere in the text to write there, or drag a block to move it. Double-click empty canvas to start a new block. While writing you get a floating formatting toolbar, the `/` block menu, `[[links]]` (they survive renames), to-dos, quotes, code and pasted images. The canvas follows the caret as you write, like a scrolling page.
- **Rich embeds.** Paste a link on an empty line (or straight onto the canvas) and it becomes a card: YouTube, Vimeo, Loom, Spotify, Figma and CodePen players, posts from X, and a bookmark card (title, description, image) for any other site. Image links become images. `/embed` does the same from the menu. Players stay a still preview until you press play, and use YouTube's privacy mode. Previews are fetched once by the Worker (`/api/unfurl`, which refuses private addresses) and stored inside the encrypted note, so they work offline and don't ping YouTube or X every time you open the note. In Markdown they export Obsidian-style as `![title](url)`.
- **Zen while writing.** Click into text and the sidebar slides away, the top bar and drawing tools fade out, and the words stay exactly where they were on screen. While you type, even the formatting bar hides; move the mouse and it's back. Stop writing and everything returns. On by default; Settings → General turns it off.
- **Sharing, no account needed.** **Share** on a note makes a read-only link, optionally with a password. The shared copy is encrypted in your browser with a key that lives only in the link's `#fragment` (never sent to a server), mixed with the password if you set one. The server stores ciphertext and can't read shares. Shares re-publish as you edit, links to your other notes become plain text, and **Stop sharing** deletes the copy. The device that made a link holds a random manage key (kept inside your encrypted vault, the server keeps only its hash), which is what lets it update or stop the link without an account. Links made by an older signed-in version keep working through that account.
- **Distraction-free.** Focus mode (`Ctrl/⌘ Shift F`, or the corner-arrows button) hides the sidebar and fades the top bar and drawing tools until you reach for them. While you write in a block, the drawing tools step back on their own. A quiet status line shows word count, reading time and backlinks.
- **Typography.** Literata (serif), Inter (sans) or JetBrains Mono for writing, in three sizes (Settings → General). Fonts ship with the app, so text lines up with drawings the same way on every device.
- **Sketches.** **Sketch** opens a blank canvas with the pen already selected, for brain dumps.
- **Readable links.** Every note has an address like `/n/chapter-one` (daily notes use `/n/2026-12-12`). It follows the title until you edit it: click the link in the top bar, or use **Edit link…** in the note menu. Old links keep redirecting after a rename or edit. Links open notes on your own signed-in devices; they don't make a note public.
- **Backgrounds that follow the theme.** The palette button on each note has the Light / Dark / System theme and ten canvas tones (Warm, Sepia, Sage, Sky…). A tone switches with the theme: light paper in Light, the matching dark tint in Dark. A custom colour (picker or hex) is shown exactly in the current theme and adapts in the other. Text switches between dark and light ink to stay readable. Settings → General sets the default for new notes.
- **Organise.** Nested folders, drag-and-drop, pinning, backlinks, and a quick switcher with full-text search (`Ctrl/⌘ K`).
- **Daily notes.** `Ctrl/⌘ Shift D`, or click a day on the sidebar calendar. You choose the folder, title format and template in Settings → Daily notes.
- **Templates.** Text with `{{date}}`, `{{date:FORMAT}}`, `{{time}}`, `{{title}}`, `{{weekday}}`, `{{yesterday}}`, `{{tomorrow}}`. Start a note from one, insert one with `/`, or use one for daily notes.
- **Local backups.** Automatic snapshots in the browser, a backup folder on disk (Chrome/Edge: a dated zip plus a live Markdown mirror of every note's text, with its drawing as `.excalidraw`), download/restore a .zip, and Markdown import.
- **Offline first, mobile web.** Everything saves to IndexedDB first. On phones the sidebar becomes a drawer, you draw with a finger or stylus, and it installs as a PWA.

## Accounts and security

Nothing needs an account: the app opens straight onto notes on this device, and so does sharing. An account is optional, for syncing your notes to other devices. When you do want one, you get one username and one master password. You sign in once per device, and after that the device stays signed in. There's no e-mail, no verification links and no password-reset flow.

The scheme borrows LessPass's idea that nothing secret needs to be stored, because the same inputs always derive the same keys. Strictly, LessPass is a password *generator*, not an auth system, so Pensieve uses it like this:

```
master password + username --PBKDF2-SHA256, 600k rounds--> master secret   (in the browser)
master secret --HKDF "auth"--> authKey   -> sent to the server, stored as a salted SHA-256
master secret --HKDF "enc" --> wrapKey   -> never leaves the device
wrapKey --AES-GCM--> vaultKey (random)   -> stored on the server, wrapped
vaultKey --AES-GCM--> every note, folder, template and setting
```

- The server (Worker + Turso) stores only ciphertext. Each item's ciphertext is bound to its id and kind, so the server can't swap items around.
- "Stays signed in" works by keeping a long-lived session token plus the vault key in IndexedDB as a **non-extractable** `CryptoKey`. The browser can use that key but can't read it back out, not even through the app's own code.
- **There is no password recovery.** If you lose the master password, the encrypted copy on the server can't be read by anyone. Keep local backups.
- Sync conflicts never drop writing. If the same note is edited on two devices while offline, you keep both: the server version, plus a "conflict copy" note.

## Run it locally

You need Node 20+ and the [Turso CLI](https://docs.turso.tech/cli/installation) (for `turso dev`).

```sh
npm install --legacy-peer-deps
npm run dev:all        # turso dev (:8091) + wrangler dev API (:8790) + Vite (:5173)
```

Open http://localhost:5173. No sign-up: you're writing on this device straight away. Turn on sync later from Settings → Account, without losing anything.

```sh
npm test               # unit + API tests (real libSQL file DB)
npm run test:e2e       # real Chrome against `npm run dev:all`
npm run typecheck
```

## Deploy (Cloudflare + Turso)

```sh
turso db create pensieve
turso db show pensieve --url           # libsql://pensieve-<you>.turso.io
turso db tokens create pensieve

npx wrangler secret put TURSO_DATABASE_URL
npx wrangler secret put TURSO_AUTH_TOKEN
npx wrangler secret put ALLOWED_USERNAMES   # optional: e.g. "ada" -- only these can sign up
npm run deploy                         # vite build + wrangler deploy
```

**Just for you, or for others too.** Pensieve is self-hosted: each deployment is its own server with its own database. With `ALLOWED_USERNAMES` set, only those usernames can create accounts, which makes a private server for you (and anyone you list). Leave it unset and anyone who finds the URL can sign up. They can't read your notes (everything is end-to-end encrypted), but they would use your Turso and Cloudflare quota. Share links work for anyone either way: viewing a shared note needs no account.

A single Worker serves both the app (Workers static assets, with SPA fallback) and `/api/*`. The schema is applied automatically on first request. `npm run db:migrate` applies it ahead of time.

## Layout

```
src/crypto/vault.ts      key derivation, vault key wrapping, item encryption
src/lib/store.ts         in-memory vault mirrored to IndexedDB (localdb.ts)
src/lib/sync.ts          pull/push engine; reconcile.ts decides conflicts
src/lib/backup.ts        zip export/restore, snapshots, backup folder, md import
src/lib/daily.ts         dates, template variables, daily notes
src/editor/              Tiptap extensions: drawings, [[links]], / menu
src/canvas/              Excalidraw canvas + rich-text cards
src/ui/                  app shell, sidebar, editors, palette, settings
worker/src/api.ts        auth + sync API (pure, tested against libSQL)
worker/src/index.ts      Cloudflare Worker entry (Turso over HTTP)
```

## Android (next)

The sync protocol is plain HTTPS + JSON: `POST /api/auth/login`, `GET /api/sync?since=N`, `POST /api/sync/push`. The crypto is standard PBKDF2/HKDF/AES-GCM, so an Android client can reuse it as is, against the same Turso database.

## About the name

The app was called drawkey. A few internal identifiers keep that name on purpose: the key-derivation label (`drawkey/v1`), the IndexedDB database and some localStorage keys. Changing them would lock existing accounts out or lose local vaults. Backups made under the old name still restore.
