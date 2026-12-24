# TRUTHGUARD AI

AI-powered multimodal misinformation detection and evidence-based fact verification for **text**, **images**, **videos**, and **news URLs**.

## Live App

- **Public Frontend URL:** https://ais-pre-tzsz4oes66hoqezuheecvc-1036836149237.asia-northeast1.run.app

## Features

- **Text Verification:** Extracts factual claims, entities, and keywords, checks them against free external news sources, and provides transparent verdicts with reasoning.
- **Image Verification:** Analyzes uploaded JPG/PNG images (no source URL required), extracts visible text, compares captions with visual content, and flags misleading context conservatively.
- **Video Verification:** Extracts compressed representative keyframes in the browser with metadata/seek timeouts, validates file size (up to 50 MB) and duration (up to 3 minutes), analyzes short clips with audio (≤ 4 MB / ≤ 60s) with automatic fallback to fast keyframe mode, and requires no source URLs.
- **News URL Verification:** Safely fetches public articles and automatically falls back to free external news search (GDELT, Google News RSS, trusted public RSS feeds, and Wikipedia) when a site returns HTTP 403 or blocks direct access.
- **Dashboard & History:** Tracks verification statistics, charts, and past reports in SQLite.
- **Multilingual & Evidence-Based:** Supports English, Telugu, and Hindi, with strict anti-hallucination citation rules that return `UNVERIFIED` when reliable external evidence is unavailable.

## Tech Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS
- **Backend:** Node.js, Express, SQLite (`better-sqlite3`)
- **AI Analysis:** Google Gemini API (`@google/genai`)
- **Free External News Search (no API keys required):** GDELT DOC API, Google News RSS, configurable public RSS/Atom feeds, and Wikipedia Search

## Environment Variables

Configure these in your environment (see `.env.example`):

- `GEMINI_API_KEY` — Required for server-side Gemini AI analysis (never exposed to the frontend).
- `APP_URL` — Hosting URL used for self-referential links and API endpoints.
- `RSS_FEEDS` — Optional comma-separated list of public RSS/Atom feed URLs.

## Local Development

```bash
npm install
npm run dev
```

## Production Build

```bash
npm run build
npm start
```
