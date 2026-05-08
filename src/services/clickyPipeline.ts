import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type VoiceState =
  | "idle"
  | "starting"
  | "listening"
  | "finalizing"
  | "processing"
  | "responding";

export type CompanionSnapshot = {
  voiceState: VoiceState;
  lastTranscript?: string | null;
  currentResponseText?: string | null;
  currentAudioPowerLevel: number;
  hasMicrophonePermission: boolean;
  hasScreenCapturePermission: boolean;
  isOverlayVisible: boolean;
  isClickyCursorEnabled: boolean;
  selectedModel: string;
  pointTarget?: PointTarget | null;
  lastError?: string | null;
  diagnosticsEnabled?: boolean;
  diagnosticTimeline?: string[];
};

export type ScreenCapture = {
  screenNumber: number;
  imageJpegBase64: string;
  screenshotWidthPixels: number;
  screenshotHeightPixels: number;
  displayWidthLogical: number;
  displayHeightLogical: number;
  displayOriginX: number;
  displayOriginY: number;
  isCursorScreen: boolean;
};

export type PointTarget = {
  x: number;
  y: number;
  label?: string | null;
  screenNumber?: number | null;
};

type PipelineCallbacks = {
  setVoiceState: (voiceState: VoiceState) => void;
  setTranscript: (transcript: string | null) => void;
  setResponseText: (responseText: string | null) => void;
  setAudioPowerLevel: (audioPowerLevel: number) => void;
  setPointTarget: (pointTarget: PointTarget | null) => void;
  setError: (error: string | null) => void;
  trace: (marker: string) => void;
};

type DeepgramTokenResponse = {
  access_token?: string;
  token?: string;
};

type DeepgramMessage = {
  is_final?: boolean;
  speech_final?: boolean;
  channel?: {
    alternatives?: Array<{ transcript?: string }>;
  };
};

let activeSession: RecordingSession | null = null;
let pipelinePhase: "idle" | "starting" | "recording" | "stopping" = "idle";
let pipelineLock: Promise<void> = Promise.resolve();
let currentSessionId = 0;

export async function startClickyInteraction(
  workerBaseUrl: string,
  callbacks: PipelineCallbacks,
) {
  return runPipelineSerially(async () => {
    callbacks.trace(`start_requested phase=${pipelinePhase}`);

    if (pipelinePhase === "starting" || pipelinePhase === "recording") {
      callbacks.trace(`start_ignored phase=${pipelinePhase}`);
      return;
    }

    const sessionId = ++currentSessionId;
    pipelinePhase = "starting";

    callbacks.setError(null);
    callbacks.setTranscript(null);
    callbacks.setResponseText(null);
    callbacks.setPointTarget(null);
    callbacks.setAudioPowerLevel(0);
    callbacks.setVoiceState("starting");
    callbacks.trace(`session_${sessionId}_starting`);

    await invoke("stop_tts_audio").catch(() => undefined);

    try {
      const startedSession = await RecordingSession.start(workerBaseUrl, callbacks, sessionId);
      if (sessionId !== currentSessionId) {
        callbacks.trace(`session_${sessionId}_stale_after_start`);
        await startedSession.abort();
        pipelinePhase = "idle";
        return;
      }

      activeSession = startedSession;
      pipelinePhase = "recording";
      callbacks.setVoiceState("listening");
      callbacks.trace(`session_${sessionId}_recording`);
    } catch (error) {
      activeSession = null;
      pipelinePhase = "idle";
      callbacks.setVoiceState("idle");
      callbacks.setError(`Failed to start listening: ${formatError(error)}`);
      callbacks.trace(`session_${sessionId}_start_failed`);
      throw error;
    }
  });
}

export async function stopClickyInteraction(
  workerBaseUrl: string,
  selectedModel: string,
  callbacks: PipelineCallbacks,
) {
  return runPipelineSerially(async () => {
    callbacks.trace(`stop_requested phase=${pipelinePhase}`);

    if (pipelinePhase === "idle") {
      callbacks.setError("Push-to-talk stop ignored: no active recording session.");
      callbacks.trace("stop_ignored_idle");
      return;
    }

    pipelinePhase = "stopping";
    callbacks.setVoiceState("finalizing");
    callbacks.trace(`session_${currentSessionId}_finalizing`);

    const session = activeSession;
    activeSession = null;

    if (!session) {
      pipelinePhase = "idle";
      callbacks.setVoiceState("idle");
      callbacks.setError("Push-to-talk released before session startup completed.");
      callbacks.trace("stop_without_session");
      return;
    }

    let transcript = "";
    try {
      transcript = await session.stop();
      callbacks.trace(
        `session_${session.sessionId}_transcript_finalized length=${transcript.length}`,
      );
    } catch (error) {
      pipelinePhase = "idle";
      callbacks.setError(`Failed to finalize transcription: ${formatError(error)}`);
      callbacks.setVoiceState("idle");
      callbacks.trace(`session_${session.sessionId}_stop_failed`);
      return;
    }

    callbacks.setTranscript(transcript);

    if (!transcript.trim()) {
      pipelinePhase = "idle";
      callbacks.setVoiceState("idle");
      callbacks.setError(
        "No speech detected. Try speaking louder or verifying your default microphone device.",
      );
      callbacks.trace(`session_${session.sessionId}_empty_transcript`);
      return;
    }

    callbacks.setVoiceState("processing");
    callbacks.trace(`session_${session.sessionId}_chat_started`);

    try {
      const screenCaptures = await invoke<ScreenCapture[]>("capture_all_screens");
      const responseText = await askOpenRouter(
        workerBaseUrl,
        selectedModel,
        transcript,
        screenCaptures,
        callbacks,
      );
      const pointResult = parsePointTag(responseText);
      const mappedPointTarget = pointResult.pointTarget
        ? mapScreenshotPointToGlobalPoint(pointResult.pointTarget, screenCaptures)
        : null;

      callbacks.setResponseText(pointResult.spokenText);
      callbacks.setPointTarget(mappedPointTarget);

      if (pointResult.spokenText.trim()) {
        callbacks.setVoiceState("responding");
        callbacks.trace(`session_${session.sessionId}_tts_started`);
        await speakWithDeepgram(workerBaseUrl, pointResult.spokenText);
      } else {
        callbacks.trace(`session_${session.sessionId}_tts_skipped_empty_spoken_text`);
      }
    } catch (error) {
      callbacks.setError(`Pipeline failed: ${formatError(error)}`);
      callbacks.trace(`session_${session.sessionId}_pipeline_failed`);
    } finally {
      pipelinePhase = "idle";
      callbacks.setVoiceState("idle");
      callbacks.trace(`session_${session.sessionId}_complete`);
    }
  });
}

export async function stopCurrentAudio() {
  await invoke("stop_tts_audio").catch(() => undefined);
}

class RecordingSession {
  private constructor(
    private readonly websocket: WebSocket,
    private readonly callbacks: PipelineCallbacks,
    private readonly unlistenChunkPromise: Promise<UnlistenFn>,
    private readonly unlistenPowerPromise: Promise<UnlistenFn>,
    public readonly sessionId: number,
  ) {}

  private finalizedTranscriptParts: string[] = [];
  private latestInterimTranscript = "";
  private stopRequested = false;
  private finalSegmentResolve: (() => void) | null = null;
  private finalSegmentPromise: Promise<void> = new Promise((resolve) => {
    this.finalSegmentResolve = resolve;
  });
  private wsCloseInfo = "unknown";

  static async start(
    workerBaseUrl: string,
    callbacks: PipelineCallbacks,
    sessionId: number,
  ): Promise<RecordingSession> {
    const startedAt = performance.now();
    callbacks.trace(`session_${sessionId}_token_request_started`);
    const temporaryToken = await fetchDeepgramToken(workerBaseUrl);
    callbacks.trace(`session_${sessionId}_token_ok`);
    const websocket = new WebSocket(
      `wss://api.deepgram.com/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&smart_format=true`,
      ["token", temporaryToken],
    );
    websocket.binaryType = "arraybuffer";

    await waitForWebsocketOpen(websocket, 10_000);
    callbacks.trace(
      `session_${sessionId}_ws_open latency_ms=${Math.round(performance.now() - startedAt)}`,
    );

    const unlistenChunkPromise = listen<string>("audio://chunk", (event) => {
      if (websocket.readyState !== WebSocket.OPEN) {
        return;
      }
      const pcmBytes = decodeBase64ToBytes(event.payload);
      websocket.send(pcmBytes);
    });

    const unlistenPowerPromise = listen<number>("audio://power", (event) => {
      callbacks.setAudioPowerLevel(event.payload);
    });

    const session = new RecordingSession(
      websocket,
      callbacks,
      unlistenChunkPromise,
      unlistenPowerPromise,
      sessionId,
    );

    websocket.onmessage = (event) => session.handleDeepgramMessage(event);
    websocket.onclose = (event) => {
      session.wsCloseInfo = `code=${event.code} clean=${event.wasClean} reason=${event.reason}`;
      callbacks.trace(`session_${sessionId}_ws_close ${session.wsCloseInfo}`);
    };
    websocket.onerror = () => {
      callbacks.setError("Deepgram websocket error");
      callbacks.trace(`session_${sessionId}_ws_error`);
    };

    try {
      await invoke("start_mic_capture");
      callbacks.trace(`session_${sessionId}_mic_started`);
    } catch (error) {
      websocket.close();
      throw error;
    }

    return session;
  }

  async stop(): Promise<string> {
    this.stopRequested = true;
    this.callbacks.trace(`session_${this.sessionId}_mic_stop_requested`);
    await invoke("stop_mic_capture").catch(() => undefined);
    this.callbacks.setAudioPowerLevel(0);

    if (this.websocket.readyState === WebSocket.OPEN) {
      try {
        this.websocket.send(JSON.stringify({ type: "CloseStream" }));
        this.callbacks.trace(`session_${this.sessionId}_close_stream_sent`);
      } catch {
        this.callbacks.trace(`session_${this.sessionId}_close_stream_send_failed`);
      }
    }

    await Promise.race([this.finalSegmentPromise, sleep(1_200)]);

    try {
      this.websocket.close();
    } catch {
      // ignored
    }

    (await this.unlistenChunkPromise)();
    (await this.unlistenPowerPromise)();
    this.callbacks.trace(`session_${this.sessionId}_listeners_unsubscribed`);

    const finalTranscript = [...this.finalizedTranscriptParts, this.latestInterimTranscript]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    this.callbacks.trace(
      `session_${this.sessionId}_stop_complete transcript_length=${finalTranscript.length} ws=${this.wsCloseInfo}`,
    );
    return finalTranscript;
  }

  async abort(): Promise<void> {
    await invoke("stop_mic_capture").catch(() => undefined);
    try {
      this.websocket.close();
    } catch {
      // ignored
    }
    (await this.unlistenChunkPromise)();
    (await this.unlistenPowerPromise)();
  }

  private handleDeepgramMessage(event: MessageEvent) {
    if (typeof event.data !== "string") {
      return;
    }

    let message: DeepgramMessage;
    try {
      message = JSON.parse(event.data) as DeepgramMessage;
    } catch {
      return;
    }

    const transcript = message.channel?.alternatives?.[0]?.transcript?.trim();
    if (!transcript) {
      return;
    }

    if (message.is_final || message.speech_final) {
      this.finalizedTranscriptParts.push(transcript);
      this.latestInterimTranscript = "";
      if (this.stopRequested && this.finalSegmentResolve) {
        this.finalSegmentResolve();
        this.finalSegmentResolve = null;
      }
    } else {
      this.latestInterimTranscript = transcript;
    }

    this.callbacks.setTranscript(
      [...this.finalizedTranscriptParts, this.latestInterimTranscript].join(" ").trim(),
    );
  }
}

async function fetchDeepgramToken(workerBaseUrl: string): Promise<string> {
  const response = await fetch(`${workerBaseUrl}/stt-token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ttlSeconds: 600 }),
  });

  if (!response.ok) {
    throw new Error(await response.text());
  }

  const data = (await response.json()) as DeepgramTokenResponse;
  const token = data.access_token ?? data.token;

  if (!token) {
    throw new Error("Worker did not return a Deepgram token");
  }

  return token;
}

async function askOpenRouter(
  workerBaseUrl: string,
  selectedModel: string,
  transcript: string,
  screenCaptures: ScreenCapture[],
  callbacks: PipelineCallbacks,
): Promise<string> {
  const response = await fetch(`${workerBaseUrl}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: selectedModel,
      stream: true,
      messages: [
        { role: "system", content: clickySystemPrompt },
        {
          role: "user",
          content: [
            { type: "text", text: buildUserPrompt(transcript, screenCaptures) },
            ...screenCaptures.map((capture) => ({
              type: "image_url",
              image_url: {
                url: `data:image/jpeg;base64,${capture.imageJpegBase64}`,
              },
            })),
          ],
        },
      ],
    }),
  });

  if (!response.ok || !response.body) {
    throw new Error(await response.text());
  }
  callbacks.trace("chat_http_ok");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullResponseText = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split("\n\n");
    buffer = events.pop() ?? "";

    for (const eventText of events) {
      const chunk = parseOpenRouterSseChunk(eventText);
      if (!chunk) {
        continue;
      }

      fullResponseText += chunk;
      callbacks.setResponseText(stripPointTagSuffix(fullResponseText));
    }
  }

  return fullResponseText.trim();
}

async function speakWithDeepgram(workerBaseUrl: string, text: string) {
  await invoke("stop_tts_audio").catch(() => undefined);

  const response = await fetch(`${workerBaseUrl}/tts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });

  if (!response.ok) {
    throw new Error(await response.text());
  }

  const audioBuffer = await response.arrayBuffer();
  const audioBase64 = arrayBufferToBase64(audioBuffer);

  const ttsDonePromise = waitForTtsDone();
  await invoke("play_tts_audio", { audioBase64 });
  await ttsDonePromise;
}

async function waitForTtsDone(): Promise<void> {
  return new Promise((resolve) => {
    let unlisten: UnlistenFn | null = null;
    listen<null>("tts://done", () => {
      if (unlisten) {
        unlisten();
      }
      resolve();
    }).then((unlistenFn) => {
      unlisten = unlistenFn;
    });
  });
}

function parseOpenRouterSseChunk(eventText: string): string | null {
  const dataLines = eventText
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.replace(/^data:\s*/, ""));

  for (const dataLine of dataLines) {
    if (dataLine === "[DONE]") {
      return null;
    }

    let parsed: { choices?: Array<{ delta?: { content?: string } }> };
    try {
      parsed = JSON.parse(dataLine) as {
        choices?: Array<{ delta?: { content?: string } }>;
      };
    } catch {
      continue;
    }

    const content = parsed.choices?.[0]?.delta?.content;
    if (content) {
      return content;
    }
  }

  return null;
}

function parsePointTag(responseText: string): { spokenText: string; pointTarget: PointTarget | null } {
  const noneMatch = responseText.match(/\[POINT:none\]\s*$/);

  if (noneMatch) {
    return {
      spokenText: responseText.slice(0, noneMatch.index).trim(),
      pointTarget: null,
    };
  }

  const pointMatch = responseText.match(
    /\[POINT:(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?::([^\]:]+))?(?::screen(\d+))?\]\s*$/,
  );

  if (!pointMatch) {
    return { spokenText: responseText.trim(), pointTarget: null };
  }

  return {
    spokenText: responseText.slice(0, pointMatch.index).trim(),
    pointTarget: {
      x: Number(pointMatch[1]),
      y: Number(pointMatch[2]),
      label: pointMatch[3]?.trim() ?? null,
      screenNumber: pointMatch[4] ? Number(pointMatch[4]) : null,
    },
  };
}

function stripPointTagSuffix(responseText: string): string {
  return responseText
    .replace(/\[POINT:[^\]]*\]\s*$/, "")
    .replace(/\[POINT:[^\]]*$/, "")
    .trim();
}

function mapScreenshotPointToGlobalPoint(
  pointTarget: PointTarget,
  screenCaptures: ScreenCapture[],
): PointTarget {
  const targetScreenCapture =
    screenCaptures.find((capture) => capture.screenNumber === pointTarget.screenNumber) ??
    screenCaptures.find((capture) => capture.isCursorScreen) ??
    screenCaptures[0];

  if (!targetScreenCapture) {
    return pointTarget;
  }

  const clampedX = Math.max(0, Math.min(pointTarget.x, targetScreenCapture.screenshotWidthPixels));
  const clampedY = Math.max(0, Math.min(pointTarget.y, targetScreenCapture.screenshotHeightPixels));
  const globalX =
    targetScreenCapture.displayOriginX +
    clampedX * (targetScreenCapture.displayWidthLogical / targetScreenCapture.screenshotWidthPixels);
  const globalY =
    targetScreenCapture.displayOriginY +
    clampedY * (targetScreenCapture.displayHeightLogical / targetScreenCapture.screenshotHeightPixels);

  return {
    ...pointTarget,
    x: globalX,
    y: globalY,
  };
}

function buildUserPrompt(transcript: string, screenCaptures: ScreenCapture[]) {
  const screenLabels = screenCaptures
    .map(
      (capture) =>
        `screen${capture.screenNumber}: ${capture.screenshotWidthPixels}x${capture.screenshotHeightPixels} pixels${
          capture.isCursorScreen ? " (cursor here)" : ""
        }`,
    )
    .join("\n");

  return `User said: ${transcript}\n\nScreens:\n${screenLabels}`;
}

function decodeBase64ToBytes(base64String: string): Uint8Array {
  const binaryString = atob(base64String);
  const bytes = new Uint8Array(binaryString.length);
  for (let index = 0; index < binaryString.length; index += 1) {
    bytes[index] = binaryString.charCodeAt(index);
  }
  return bytes;
}

function arrayBufferToBase64(arrayBuffer: ArrayBuffer): string {
  const bytes = new Uint8Array(arrayBuffer);
  const chunkSize = 0x8000;
  let binaryString = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binaryString += String.fromCharCode(...chunk);
  }
  return btoa(binaryString);
}

function waitForWebsocketOpen(websocket: WebSocket, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let timeoutHandle: number | undefined;

    const cleanup = () => {
      if (timeoutHandle !== undefined) {
        window.clearTimeout(timeoutHandle);
      }
    };

    websocket.onopen = () => {
      cleanup();
      resolve();
    };
    websocket.onerror = () => {
      cleanup();
      reject(new Error("Deepgram websocket failed to open"));
    };
    timeoutHandle = window.setTimeout(() => {
      reject(new Error(`Deepgram websocket open timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
}

function sleep(durationMilliseconds: number) {
  return new Promise((resolve) => window.setTimeout(resolve, durationMilliseconds));
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function runPipelineSerially(task: () => Promise<void>): Promise<void> {
  const next = pipelineLock.then(task, task);
  pipelineLock = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

const clickySystemPrompt = `
you are clicky, a small blue cursor buddy living on the user's windows desktop.
answer the user's spoken request using the screenshots as visual context.
be concise, useful, and conversational. keep replies under three sentences when possible.

if you refer to a visible UI element that clicky should point at, append exactly one tag at the very end:
[POINT:x,y:label:screenN]

if there is nothing useful to point at, append:
[POINT:none]

coordinate rules:
- x and y are screenshot pixel coordinates.
- origin is top-left.
- use the screen number from the user's screen labels.
- do not include markdown after the point tag.
`.trim();
