# Metadata Cleaner & AI Image Checker

Open source (MIT). Removes EXIF data, GPS location, camera details, XMP, IPTC, comments and AI-generation prompts from images, and author/company/revision data from documents. All processing happens **in the browser**. Files are never uploaded.

- **JPEG / PNG / WebP**: cleaned losslessly. Metadata blocks are removed byte by byte and pixels are never re-encoded.
- **HEIC / AVIF / TIFF / BMP**: re-encoded with canvas when the browser can decode the format (HEIC works in Safari).
- **Full metadata report**: EXIF, GPS (with map link), XMP, IPTC, C2PA Content Credentials, PNG text chunks, and hidden EXIF thumbnails.
- **Important flags**: location, device serial numbers, personal names, hidden thumbnails, embedded AI prompts, software and edit history.
- **AI checker** (metadata-based): IPTC `DigitalSourceType`, C2PA manifests (ChatGPT, Firefly, …), Stable Diffusion / ComfyUI / InvokeAI / NovelAI parameters, Midjourney job IDs, and 30+ generator names. Shows the prompt, model and seed when present. It can't read invisible watermarks such as SynthID.
- **Documents** (`src/documents.js`):
  - **PDF**: Info dictionary (title, author, producer, dates) and XMP metadata are blanked in place, in every saved revision, including inside object streams. The file keeps the same byte length, so page content and the cross-reference table are untouched. Password-protected PDFs are rejected. Any digital signature becomes invalid.
  - **Word / Excel / PowerPoint** (DOCX, XLSX, PPTX and macro variants): `docProps/core.xml`, `app.xml` (company, manager, template, editing time) and `custom.xml` are emptied, and the names on comments and tracked changes become "Author". Other parts are copied byte for byte.
  - **OpenDocument** (ODT, ODS, ODP, ODG): `meta.xml` is emptied, annotation and change authors become "Author", and printer names are removed from `settings.xml`.
- Batch download as a `.zip` (built-in zip writer).
- **21 languages** (`src/locales/`), picked from the browser's language and switchable in the header; the choice is remembered. Arabic, Persian and Urdu use a right-to-left layout. Detailed report rows (field names, AI evidence) stay in English.
- **Light / dark theme** that follows the system setting, with a manual light/system/dark switch (`public/theme-init.js` applies it before first paint, as a file because the CSP blocks inline scripts).
- **Accessibility**: skip link, visible focus rings, keyboard-operable drop zone and tabs, screen-reader progress announcements, WCAG AA contrast, reduced-motion and forced-colors support.
- **Metadata editor** (`#editor` tab): write title, caption, keywords, author, copyright, date taken, GPS location and an AI-disclosure label as standard EXIF and XMP. Existing metadata is removed first, and the result is read back to verify it. Camera and capture fields are intentionally not editable.
- Zero runtime dependencies besides React. No backend, no serverless functions.

## Deploy to Vercel

1. Push this folder to a GitHub repo.
2. Go to vercel.com → **Add New → Project** → import the repo. The Vite preset is detected automatically from `vercel.json`.
3. Deploy. Optionally add a domain such as `tools.ziyamammadov.me` (Project → Settings → Domains).

Or with the CLI: `npx vercel --prod`.

## Run locally (requires Node 22+)

```bash
npm install
npm run dev
```

## Add it to your website's Tools tab

- **Link or iframe**: point the Tools entry at the deployed URL. `vercel.json` already allows it to be embedded in an iframe on `ziyamammadov.me`.
- **Inside an existing React site**: copy `src/metadata.js`, `src/MetadataCleaner.jsx` and `src/MetadataCleaner.css` into it, then render `<MetadataCleaner />`. For the editor, also copy `src/MetadataEditor.jsx` and render `<MetadataEditor />`. In Next.js, add `'use client';` at the top of the `.jsx` file.

Set `REPO_URL` in `src/App.jsx` to link the "Open source" badge and footer to your repository.

Theme it by overriding the CSS variables on `.mc-root` (`--mc-accent`, `--mc-bg`, …).
