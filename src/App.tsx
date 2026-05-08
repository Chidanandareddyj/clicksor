import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { register, unregister } from "@tauri-apps/plugin-global-shortcut";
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
};

function App() {
  const [snapshot, setSnapshot] = useState<CompanionSnapshot>(initialSnapshot);
  const windowMode = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("window") === "overlay" ? "overlay" : "panel";
  }, []);

  useEffect(() => {
    invoke<CompanionSnapshot>("get_companion_snapshot").then((rustSnapshot) => {
      setSnapshot((currentSnapshot) => ({ ...currentSnapshot, ...rustSnapshot }));
    });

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
    }),
    [updateSnapshot],
  );

  const startPushToTalk = useCallback(async () => {
    if (isRecordingRef.current) {
      return;
    }

    isRecordingRef.current = true;
    stopCurrentAudio();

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
    void register("Control+Alt+Space", (event) => {
      if (event.state === "Pressed") {
        void startPushToTalk();
      } else {
        void stopPushToTalk();
      }
    }).catch((error) => updateSnapshot({ lastError: `Global shortcut failed: ${String(error)}` }));

    return () => {
      void unregister("Control+Alt+Space");
    };
  }, [startPushToTalk, stopPushToTalk, updateSnapshot]);

  useEffect(() => {
    const shortcutPromise = listen<{ state: "pressed" | "released" }>(
      "shortcut://push-to-talk",
      (event) => {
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

    return () => {
      shortcutPromise.then((unsubscribe) => unsubscribe());
      errorPromise.then((unsubscribe) => unsubscribe());
    };
  }, [startPushToTalk, stopPushToTalk, updateSnapshot]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey && event.altKey && !event.repeat) {
        void startPushToTalk();
      }
    }

    function handleKeyUp(event: KeyboardEvent) {
      if (!event.ctrlKey || !event.altKey) {
        void stopPushToTalk();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [startPushToTalk, stopPushToTalk]);

  async function toggleCursor() {
    const nextSnapshot = await invoke<CompanionSnapshot>(
      "set_clicky_cursor_enabled",
      { enabled: !snapshot.isClickyCursorEnabled },
    );
    updateSnapshot(nextSnapshot);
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
          <p className="status-help">Hold Ctrl + Alt in the panel, or Ctrl + Alt + Space globally.</p>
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

      <section className="permissions">
        <PermissionRow label="Microphone" granted={snapshot.hasMicrophonePermission} />
        <PermissionRow label="Screen capture" granted={snapshot.hasScreenCapturePermission} />
      </section>

      <section className="model-row">
        <span>Model</span>
        <strong>{snapshot.selectedModel}</strong>
      </section>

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
        <div className="cursor-bubble">
          {snapshot.currentResponseText || snapshot.pointTarget?.label || statusCopy(snapshot.voiceState)}
        </div>
      </div>
    </main>
  );
}

function PermissionRow({ label, granted }: { label: string; granted: boolean }) {
  return (
    <div className="permission-row">
      <span>{label}</span>
      <strong>{granted ? "Granted" : "Needed"}</strong>
    </div>
  );
}

function statusTitle(voiceState: VoiceState) {
  switch (voiceState) {
    case "listening":
      return "Listening";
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
    case "listening":
      return "I am listening.";
    case "processing":
      return "Reading your screen.";
    case "responding":
      return "Answering out loud.";
    default:
      return "Waiting in the tray.";
  }
}

export default App;
