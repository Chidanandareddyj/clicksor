# Clicky Tauri Implementation Notes

This repo is now scaffolded as the Windows/Tauri replica foundation. The current build includes:

- Tauri v2 + React + TypeScript app shell.
- Hidden tray-first panel window.
- Transparent always-on-top overlay window with click-through preparation.
- Rust companion state snapshots exposed to React.
- React panel and cursor overlay placeholders matching the Clicky flow.
- Point-tag parser with unit tests for `[POINT:x,y:label:screenN]` and `[POINT:none]`.
- Cloudflare Worker proxy skeleton for OpenRouter chat, Deepgram TTS, and Deepgram STT temporary tokens.

## Next Implementation Order

1. Replace the preview hold button with the real Windows `Ctrl+Alt` press/release hook.
2. Add microphone capture with `cpal`, resampled to PCM16 mono 16 kHz.
3. Connect Rust directly to Deepgram live STT using `/stt-token` from the Worker.
4. Add all-monitor screenshot capture, preferably DXGI Desktop Duplication first.
5. Send transcript + labeled screenshots through `/chat` to OpenRouter.
6. Stream and parse the OpenRouter response, then strip `[POINT:...]`.
7. Map point-tag screenshot pixels to Windows virtual desktop coordinates.
8. Add Deepgram TTS playback from `/tts`.
9. Polish onboarding and permission flows.

## Known Windows-Specific Risks

- Mixed-DPI coordinate mapping must be tested on real multi-monitor hardware.
- The overlay may need a Win32 hit-test fallback if Tauri `set_ignore_cursor_events(true)` is not enough.
- Protected windows may refuse capture even when normal desktop capture works.
- OpenRouter models must stay vision-capable; the Worker default should not be switched to a text-only model.
