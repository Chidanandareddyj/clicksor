# Clicky Tauri

Windows-first rebuild of [farzaa/clicky](https://github.com/farzaa/clicky) using Tauri v2 + React + Rust.
Replaces Anthropic with OpenRouter, AssemblyAI with Deepgram STT, and ElevenLabs with Deepgram TTS.

## Architecture

- **React** (panel + transparent overlay): UI, Deepgram WebSocket, OpenRouter SSE, `[POINT:x,y:label:screenN]` parsing.
- **Rust / Tauri**: tray, window control, Win32 click-through, global Ctrl+Alt push-to-talk hook, microphone capture (`cpal`), TTS playback (`rodio`), screen capture (with overlay self-hide).
- **Cloudflare Worker**: holds API keys. Three POST routes: `/chat` (OpenRouter), `/tts` (Deepgram Speak), `/stt-token` (Deepgram auth grant).

See [`AGENTS.md`](AGENTS.md) for the deeper architecture and a list of Windows gotchas.

## Run

Two terminals: one for the Worker, one for the Tauri app.

### Worker (terminal 1)

```powershell
cd worker
npm install
# fill worker/.dev.vars with OPENROUTER_API_KEY, DEEPGRAM_API_KEY,
# OPENROUTER_DEFAULT_MODEL=openai/gpt-4o, DEEPGRAM_TTS_MODEL=aura-2-thalia-en
npx wrangler dev
```

The Worker binds to `http://127.0.0.1:8787` by default.

### Tauri app (terminal 2)

```powershell
npm install
npm run tauri dev
```

If PowerShell blocks `npm`, use `npm.cmd` instead.

The app launches as a tray-only icon. Left-click the tray icon to open the panel.
Hold **Ctrl + Alt** anywhere on Windows to talk; release to send.

## Verify

```powershell
npm run build
cd src-tauri
cargo test
```

## Provider proxy

Local dev uses `worker/.dev.vars`:

```text
OPENROUTER_API_KEY=sk-or-v1-...
DEEPGRAM_API_KEY=...
OPENROUTER_DEFAULT_MODEL=openai/gpt-4o
DEEPGRAM_TTS_MODEL=aura-2-thalia-en
```

For production, set the secrets on your Worker (`npx wrangler secret put OPENROUTER_API_KEY` etc.) and deploy with `npx wrangler deploy`. Update the panel's "Worker URL" field to your deployed URL.

## Troubleshooting

- **Clicking the tray icon freezes the screen.** A previous version had `fullscreen: true` on the panel window in `src-tauri/tauri.conf.json`. The current config sets `width: 380, height: 540` and the panel positions itself near the cursor's monitor work-area corner. If you re-introduce `fullscreen: true` on a transparent decorations-less window, you re-introduce the freeze.
- **Hold Ctrl+Alt, nothing happens.** The Rust low-level keyboard hook (`src-tauri/src/windows/shortcut_monitor.rs`) needs the app's message loop. Make sure the Tauri app actually started; you should see a tray icon.
- **No transcript appears.** The `/stt-token` route returned a non-200, or Deepgram rejected the token. Watch the Worker terminal for errors.
- **The LLM keeps pointing at Clicky.** Overlay self-capture - confirm `capture_all_screens` still hides and restores the overlay (`src-tauri/src/screen/screen_capture.rs`) and `contentProtected: true` is set on the overlay window (`src-tauri/tauri.conf.json`).
- **Audio playback silent.** Check the panel error box for `audio://error`. `rodio` needs the default Windows audio output device.
- **`getUserMedia` errors in the WebView.** This project does NOT use the WebView for mic capture. Mic capture lives in Rust (`src-tauri/src/audio/microphone_capture.rs`). If you see browser-style microphone errors, something has been added that re-introduces `navigator.mediaDevices.getUserMedia` - revert it.
