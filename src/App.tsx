import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import {
  CompanionSnapshot,
  PointTarget,
  VoiceState,
  startClickyInteraction,
  stopClickyInteraction,
  stopCurrentAudio,
} from "./services/clickyPipeline";
import "./App.css";

const workerUrlStorageKey = "clickyWorkerBaseUrl";
const defaultWorkerBaseUrl = "http://127.0.0.1:8787";

const initialSnapshot: CompanionSnapshot = {
  voiceState: "idle",
  lastTranscript: null,
  currentResponseText: null,
  currentAudioPowerLevel: 0,
  hasMicrophonePermission: false,
  hasScreenCapturePermission: false,
  isOverlayVisible: false,
  isClickyCursorEnabled: true,
  selectedModel: "openai/gpt-4o",
  pointTarget: null,
  lastError: null,
  diagnosticsEnabled: false,
  diagnosticTimeline: [],
};

function App() {
  const [snapshot, setSnapshot] = useState<CompanionSnapshot>(initialSnapshot);
  const windowMode = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("window") === "overlay" ? "overlay" : "panel";
  }, []);

  useEffect(() => {
    invoke<CompanionSnapshot>("get_companion_snapshot")
      .then((rustSnapshot) => {
        setSnapshot((currentSnapshot) => ({ ...currentSnapshot, ...rustSnapshot }));
      })
      .catch(() => undefined);

    const unsubscribeRustPromise = listen<CompanionSnapshot>(
      "companion://snapshot",
      (event) => setSnapshot((currentSnapshot) => ({ ...currentSnapshot, ...event.payload })),
    );
    const unsubscribeUiPromise = listen<CompanionSnapshot>(
      "clicky://ui-snapshot",
      (event) => setSnapshot(event.payload),
    );

    return () => {
      unsubscribeRustPromise.then((unsubscribe) => unsubscribe());
      unsubscribeUiPromise.then((unsubscribe) => unsubscribe());
    };
  }, []);

  if (windowMode === "overlay") {
    return <CursorOverlay snapshot={snapshot} />;
  }

  return <CompanionPanel snapshot={snapshot} setSnapshot={setSnapshot} />;
}

function CompanionPanel({
  snapshot,
  setSnapshot,
}: {
  snapshot: CompanionSnapshot;
  setSnapshot: (snapshot: CompanionSnapshot | ((snapshot: CompanionSnapshot) => CompanionSnapshot)) => void;
}) {
  const [workerBaseUrl, setWorkerBaseUrl] = useState(
    () => localStorage.getItem(workerUrlStorageKey) ?? defaultWorkerBaseUrl,
  );
  const isRecordingRef = useRef(false);
  const snapshotRef = useRef(snapshot);

  useEffect(() => {
    snapshotRef.current = snapshot;
    void emit("clicky://ui-snapshot", snapshot);
  }, [snapshot]);

  const updateSnapshot = useCallback(
    (partialSnapshot: Partial<CompanionSnapshot>) => {
      setSnapshot((currentSnapshot) => {
        const nextSnapshot = { ...currentSnapshot, ...partialSnapshot };
        snapshotRef.current = nextSnapshot;
        void emit("clicky://ui-snapshot", nextSnapshot);
        return nextSnapshot;
      });
    },
    [setSnapshot],
  );

  const callbacks = useMemo(
    () => ({
      setVoiceState: (voiceState: VoiceState) => updateSnapshot({ voiceState }),
      setTranscript: (lastTranscript: string | null) => updateSnapshot({ lastTranscript }),
      setResponseText: (currentResponseText: string | null) => updateSnapshot({ currentResponseText }),
      setAudioPowerLevel: (currentAudioPowerLevel: number) => updateSnapshot({ currentAudioPowerLevel }),
      setPointTarget: (pointTarget: PointTarget | null) => updateSnapshot({ pointTarget }),
      setError: (lastError: string | null) => updateSnapshot({ lastError }),
      trace: (marker: string) =>
        setSnapshot((currentSnapshot) => {
          const diagnosticsEnabled = currentSnapshot.diagnosticsEnabled ?? false;
          if (!diagnosticsEnabled) {
            return currentSnapshot;
          }

          const timestamp = new Date().toLocaleTimeString();
          const previousTimeline = currentSnapshot.diagnosticTimeline ?? [];
          const diagnosticTimeline = [...previousTimeline, `${timestamp} ${marker}`].slice(-40);
          const nextSnapshot = { ...currentSnapshot, diagnosticTimeline };
          snapshotRef.current = nextSnapshot;
          void emit("clicky://ui-snapshot", nextSnapshot);
          return nextSnapshot;
        }),
    }),
    [setSnapshot, updateSnapshot],
  );

  const startPushToTalk = useCallback(async () => {
    if (isRecordingRef.current) {
      return;
    }

    isRecordingRef.current = true;
    await stopCurrentAudio();

    try {
      await invoke<CompanionSnapshot>("start_push_to_talk");
      await startClickyInteraction(workerBaseUrl, callbacks);
    } catch (error) {
      isRecordingRef.current = false;
      updateSnapshot({ voiceState: "idle", lastError: String(error) });
    }
  }, [callbacks, updateSnapshot, workerBaseUrl]);

  const stopPushToTalk = useCallback(async () => {
    if (!isRecordingRef.current) {
      return;
    }

    isRecordingRef.current = false;

    try {
      await invoke<CompanionSnapshot>("stop_push_to_talk");
      await stopClickyInteraction(workerBaseUrl, snapshotRef.current.selectedModel, callbacks);
    } catch (error) {
      updateSnapshot({ voiceState: "idle", lastError: String(error) });
    }
  }, [callbacks, updateSnapshot, workerBaseUrl]);

  useEffect(() => {
    const shortcutPromise = listen<{ state: "pressed" | "released"; source: string }>(
      "shortcut://push-to-talk",
      (event) => {
        callbacks.trace(`shortcut_${event.payload.state}_${event.payload.source}`);
        if (event.payload.state === "pressed") {
          void startPushToTalk();
        } else {
          void stopPushToTalk();
        }
      },
    );
    const errorPromise = listen<string>("shortcut://error", (event) => {
      updateSnapshot({ lastError: event.payload });
    });
    const audioErrorPromise = listen<string>("audio://error", (event) => {
      updateSnapshot({ lastError: event.payload });
    });

    return () => {
      shortcutPromise.then((unsubscribe) => unsubscribe());
      errorPromise.then((unsubscribe) => unsubscribe());
      audioErrorPromise.then((unsubscribe) => unsubscribe());
    };
  }, [startPushToTalk, stopPushToTalk, updateSnapshot]);

  async function toggleCursor() {
    try {
      const nextSnapshot = await invoke<CompanionSnapshot>("set_clicky_cursor_enabled", {
        enabled: !snapshot.isClickyCursorEnabled,
      });
      updateSnapshot(nextSnapshot);
    } catch (error) {
      updateSnapshot({ lastError: `Toggle cursor failed: ${String(error)}` });
    }
  }

  function saveWorkerBaseUrl(nextWorkerBaseUrl: string) {
    const cleanedWorkerBaseUrl = nextWorkerBaseUrl.replace(/\/$/, "");
    setWorkerBaseUrl(cleanedWorkerBaseUrl);
    localStorage.setItem(workerUrlStorageKey, cleanedWorkerBaseUrl);
  }

  return (
    <main className="panel-shell">
      <section className="panel-header">
        <div>
          <p className="eyebrow">clicky</p>
          <h1>{statusTitle(snapshot.voiceState)}</h1>
        </div>
        <button className="icon-button" onClick={toggleCursor} title="Toggle cursor">
          {snapshot.isClickyCursorEnabled ? "on" : "off"}
        </button>
      </section>

      <section className="status-band">
        <div
          className={`orb ${snapshot.voiceState}`}
          style={{ transform: `scale(${1 + snapshot.currentAudioPowerLevel * 0.28})` }}
        />
        <div>
          <p className="status-label">{statusCopy(snapshot.voiceState)}</p>
          <p className="status-help">Hold Ctrl + Alt or Ctrl + Alt + Space to talk.</p>
        </div>
      </section>

      <section className="control-grid">
        <button onMouseDown={startPushToTalk} onMouseUp={stopPushToTalk}>
          Hold to talk
        </button>
        <button onClick={toggleCursor}>
          {snapshot.isClickyCursorEnabled ? "Hide Clicky" : "Show Clicky"}
        </button>
      </section>

      <section className="settings-row">
        <label htmlFor="worker-url">Worker URL</label>
        <input
          id="worker-url"
          value={workerBaseUrl}
          onChange={(event) => saveWorkerBaseUrl(event.currentTarget.value)}
          spellCheck={false}
        />
      </section>

      <section className="model-row">
        <span>Model</span>
        <strong>{snapshot.selectedModel}</strong>
      </section>

      <section className="model-row" style={{ marginTop: 8 }}>
        <span>Diagnostics</span>
        <button
          className="icon-button"
          type="button"
          onClick={() =>
            updateSnapshot({
              diagnosticsEnabled: !(snapshot.diagnosticsEnabled ?? false),
              diagnosticTimeline: snapshot.diagnosticsEnabled ? [] : snapshot.diagnosticTimeline ?? [],
            })
          }
          title="Toggle diagnostics timeline"
        >
          {snapshot.diagnosticsEnabled ? "on" : "off"}
        </button>
      </section>

      {snapshot.diagnosticsEnabled && (snapshot.diagnosticTimeline?.length ?? 0) > 0 ? (
        <section className="transcript">
          <span>Diagnostics timeline</span>
          <p style={{ whiteSpace: "pre-wrap", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>
            {snapshot.diagnosticTimeline?.join("\n")}
          </p>
        </section>
      ) : null}

      {snapshot.lastTranscript ? (
        <section className="transcript">
          <span>Last transcript</span>
          <p>{snapshot.lastTranscript}</p>
        </section>
      ) : null}

      {snapshot.currentResponseText ? (
        <section className="transcript">
          <span>Response</span>
          <p>{snapshot.currentResponseText}</p>
        </section>
      ) : null}

      {snapshot.lastError ? (
        <section className="error-box">
          <span>Error</span>
          <p>{snapshot.lastError}</p>
        </section>
      ) : null}
    </main>
  );
}

function CursorOverlay({ snapshot }: { snapshot: CompanionSnapshot }) {
  const pointStyle = snapshot.pointTarget
    ? {
        left: `${snapshot.pointTarget.x}px`,
        top: `${snapshot.pointTarget.y}px`,
      }
    : { left: "50%", top: "50%" };

  return (
    <main className="overlay-shell">
      <div className={`clicky-cursor ${snapshot.voiceState}`} style={pointStyle}>
        <div className="cursor-triangle" />
        {(snapshot.currentResponseText || snapshot.pointTarget?.label) && (
          <div className="cursor-bubble">
            {snapshot.currentResponseText || snapshot.pointTarget?.label}
          </div>
        )}
      </div>
    </main>
  );
}

function statusTitle(voiceState: VoiceState) {
  switch (voiceState) {
    case "starting":
      return "Starting";
    case "listening":
      return "Listening";
    case "finalizing":
      return "Finalizing";
    case "processing":
      return "Thinking";
    case "responding":
      return "Speaking";
    default:
      return "Ready";
  }
}

function statusCopy(voiceState: VoiceState) {
  switch (voiceState) {
    case "starting":
      return "Initializing microphone and STT.";
    case "listening":
      return "I am listening.";
    case "finalizing":
      return "Finalizing your transcript.";
    case "processing":
      return "Reading your screen.";
    case "responding":
      return "Answering out loud.";
    default:
      return "Waiting in the tray.";
  }
}

export default App;
