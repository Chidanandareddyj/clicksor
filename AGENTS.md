# Clicky Tauri - Agents Guide

Windows-first rebuild of [farzaa/clicky](https://github.com/farzaa/clicky) using Tauri v2 + React + TypeScript + Rust.
The product loop is the same: hold a global push-to-talk, capture mic + all screens,
ask a vision LLM, speak the answer, optionally fly a cursor overlay to a UI element.

## What this app is

Tray-only Windows app. No taskbar entry. Two windows live for the entire session:

- `panel` window: small borderless popup the user toggles from the tray. Hosts the React UI (status, transcript, response, settings).
- `overlay` window: full virtual-desktop-sized transparent click-through window that draws the blue cursor buddy and the speech bubble.

Both windows share the same `index.html` / `App.tsx`. The render branch is decided by `?window=panel` or `?window=overlay` in the URL.

## Architecture

```
React panel WebView  <-->  Rust (Tauri shell)  <-->  Cloudflare Worker  -->  OpenRouter / Deepgram
```

- **Rust** owns: tray lifecycle, panel/overlay window control, Win32 click-through, global Ctrl+Alt push-to-talk hook (`WH_KEYBOARD_LL`), microphone capture (cpal -> 16 kHz PCM16 mono), audio playback (rodio), screen capture (`screenshots` crate, with overlay self-hide).
- **TypeScript** owns: Deepgram STT WebSocket, OpenRouter SSE chat parsing, `[POINT:x,y:label:screenN]` parser, point-target coordinate mapping, panel/overlay UI.
- **Worker** owns: API keys for OpenRouter and Deepgram. Three POST routes: `/chat`, `/tts`, `/stt-token`.

The two pieces that purposely live in **Rust** instead of the WebView:
- Mic capture (so push-to-talk works even when the panel is hidden, and so we never depend on a WebView2 mic permission prompt that the user can't see).
- TTS audio playback (so a hidden panel can still speak; Rust holds the rodio sink and can interrupt mid-utterance).

The pieces that purposely live in **TypeScript** for now:
- Deepgram live STT WebSocket (uses chunks emitted from Rust via `audio://chunk` events).
- OpenRouter SSE streaming + `[POINT:...]` parsing.
- Worker fetch for `/chat`, `/tts`, `/stt-token`.

## Run

```powershell
# 1. Worker (in one terminal)
cd worker
npm install
# Make sure worker/.dev.vars has OPENROUTER_API_KEY, DEEPGRAM_API_KEY,
# OPENROUTER_DEFAULT_MODEL, DEEPGRAM_TTS_MODEL.
npx wrangler dev

# 2. Tauri app (in another terminal, from the repo root)
npm install
npm run tauri dev
```

Default panel "Worker URL" is `http://127.0.0.1:8787`, which matches `wrangler dev`'s default port.

## Push-to-talk

- Hold **Ctrl + Alt** anywhere on Windows to record.
- Release to stop and process.
- The Rust low-level keyboard hook in `src-tauri/src/windows/shortcut_monitor.rs` emits `shortcut://push-to-talk` events with `pressed`/`released` payloads. Don't add JS-side global shortcut bindings; they will fight the hook.

## Provider routes (worker)

- `POST /chat` -> proxies to `https://openrouter.ai/api/v1/chat/completions` with `stream: true`. Pass-through SSE.
- `POST /tts` -> proxies to `https://api.deepgram.com/v1/speak?model=<DEEPGRAM_TTS_MODEL>&encoding=mp3`. Returns `audio/mpeg`.
- `POST /stt-token` -> proxies `https://api.deepgram.com/v1/auth/grant`. Returns `{ access_token, expires_in }`. The TS pipeline then opens `wss://api.deepgram.com/v1/listen?...` with `["token", access_token]` subprotocols.

## Windows gotchas (do not regress these)

1. **Panel must NOT be `fullscreen: true`.** The earliest version had a fullscreen transparent decorations-less always-on-top panel that grabbed every click on the desktop. That is the "everything gets stuck" symptom.
2. **Overlay must span the virtual desktop**, not be a fixed 1200x800 box. The Rust side resizes/positions it via `GetSystemMetrics(SM_*VIRTUALSCREEN)`.
3. **Overlay must be click-through** via both `set_ignore_cursor_events(true)` AND Win32 `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`. Tauri's flag alone is unreliable on WebView2.
4. **Overlay must hide before screen capture.** Otherwise the LLM sees Clicky's own cursor in the screenshot. `capture_all_screens` does the hide/sleep/capture/restore dance.
5. **Tray left-click should not also open the menu.** Use `.show_menu_on_left_click(false)` on the tray builder.
6. **App must not exit when both windows hide.** A `RunEvent::ExitRequested` handler with `api.prevent_exit()` keeps the tray alive.
7. **Don't add JS `register("Control+Alt+...")` global shortcuts.** They duplicate or fight the Rust `WH_KEYBOARD_LL` hook.
8. **WebView2 has no mic prompt UI when the panel is hidden.** That's why we capture mic in Rust.

## Layout

```
clicky/
  index.html
  package.json
  vite.config.ts
  tsconfig*.json
  src/                              React app (panel + overlay)
    main.tsx
    App.tsx
    App.css
    services/clickyPipeline.ts      Deepgram WS + OpenRouter SSE + TTS routing
  src-tauri/
    Cargo.toml
    tauri.conf.json
    capabilities/default.json
    src/
      main.rs
      lib.rs                        Tauri commands + setup
      app_state.rs                  CompanionSnapshot + SharedCompanionState
      companion_manager.rs          start/stop_push_to_talk
      audio/
        microphone_capture.rs       cpal + resampling -> audio://chunk
        tts_playback.rs             rodio sink + play_tts_audio
        audio_conversion.rs         constants
      screen/
        screen_capture.rs           overlay-aware capture_all_screens
        coordinate_mapper.rs        screenshot pixel -> global point
        monitor_geometry.rs         struct only (kept for tests)
      windows/                      (Tauri windows module, not the OS)
        tray.rs
        panel_window.rs             toggle + position near tray
        overlay_window.rs           virtual-desktop sizing + Win32 click-through
        shortcut_monitor.rs         WH_KEYBOARD_LL Ctrl+Alt hook
      ai/
        point_tag_parser.rs         [POINT:x,y:label:screenN] parser (with tests)
  worker/
    src/index.ts                    /chat /tts /stt-token
    wrangler.toml
    .dev.vars                       local secrets (gitignored)
```

## Tauri events

Cross-process events used inside the app:

- `shortcut://push-to-talk` `{ state: "pressed" | "released" }` - from Rust hook, panel listens.
- `shortcut://error` `string` - panel surfaces in the error box.
- `audio://chunk` `number[]` - PCM16 LE bytes from Rust mic capture, panel forwards to Deepgram WS.
- `audio://power` `number` - 0..1 RMS for the listening orb.
- `tts://done` `null` - emitted by Rust when the rodio sink finishes a play, panel resolves its `await`.
- `companion://snapshot` - Rust pushing snapshot updates.
- `clicky://ui-snapshot` - panel pushing snapshot updates to itself + the overlay window.

## Testing

```powershell
# Rust unit tests (point-tag parser etc.)
cd src-tauri
cargo test

# Frontend type-check / build
cd ..
npm run build
```

There's no e2e harness yet. Smoke-test by running `wrangler dev` + `npm run tauri dev`,
clicking the tray icon (panel pops up near the tray), holding Ctrl+Alt while talking,
releasing, and watching transcript -> response -> spoken audio.

## When something's wrong

- **Tray icon clicked, screen freezes**: someone re-introduced `fullscreen: true` on the panel window in `tauri.conf.json`. Revert.
- **Hold Ctrl+Alt, nothing happens**: the keyboard hook needs the app's message loop. If the app started but the hook thread crashed, the panel's error box should show a `shortcut://error`. Otherwise check that another app isn't already swallowing Ctrl+Alt.
- **No transcript appears**: the `/stt-token` route returned a non-200, or the Deepgram WS rejected the token. Check Worker logs.
- **The LLM keeps pointing at Clicky**: overlay self-capture - confirm `capture_all_screens` still hides and restores the overlay, and that `contentProtected: true` is set on the overlay window.
- **Cursor flies to wrong monitor**: mixed-DPI coordinate bug. Check `screenshotWidthPixels` vs `displayWidthLogical` in the JSON returned by `capture_all_screens`; the mapper assumes screenshot pixels scale linearly to display logical units.
