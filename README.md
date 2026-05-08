# Clicky Tauri

Windows-first rebuild of Clicky using Tauri, React, and Rust.

## Architecture

- React renders the tray panel and transparent cursor overlay.
- Rust owns tray lifecycle, window control, push-to-talk state, audio, screen capture, coordinate mapping, and playback.
- Cloudflare Worker keeps provider keys out of the desktop app.
- Deepgram replaces STT and TTS.
- OpenRouter replaces the core vision LLM.

## Run

```powershell
npm.cmd install
npm.cmd run tauri dev
```

If PowerShell blocks `npm`, use `npm.cmd` as shown above.

## Verify

```powershell
npm.cmd run build
cd src-tauri
cargo test
```

## Provider Proxy

Copy `worker/.dev.vars.example` to `worker/.dev.vars` for local Worker development.

Required production Worker secrets:

```text
OPENROUTER_API_KEY
DEEPGRAM_API_KEY
```

Worker vars:

```text
OPENROUTER_DEFAULT_MODEL=openai/gpt-4o
DEEPGRAM_TTS_MODEL=aura-2-thalia-en
```
