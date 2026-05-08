import { invoke } from "@tauri-apps/api/core";

export type VoiceState = "idle" | "listening" | "processing" | "responding";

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
let ttsAudioElement: HTMLAudioElement | null = null;

export async function startClickyInteraction(
  workerBaseUrl: string,
  callbacks: PipelineCallbacks,
) {
  if (activeSession) {
    return;
  }

  callbacks.setError(null);
  callbacks.setTranscript(null);
  callbacks.setResponseText(null);
  callbacks.setPointTarget(null);
  callbacks.setVoiceState("listening");

  activeSession = await RecordingSession.start(workerBaseUrl, callbacks);
}

export async function stopClickyInteraction(
  workerBaseUrl: string,
  selectedModel: string,
  callbacks: PipelineCallbacks,
) {
  const session = activeSession;
  activeSession = null;

  if (!session) {
    return;
  }

  callbacks.setVoiceState("processing");
  const transcript = await session.stop();
  callbacks.setTranscript(transcript);

  if (!transcript.trim()) {
    callbacks.setVoiceState("idle");
    return;
  }

  const screenCaptures = await invoke<ScreenCapture[]>("capture_all_screens");
  const responseText = await askOpenRouter(workerBaseUrl, selectedModel, transcript, screenCaptures, callbacks);
  const pointResult = parsePointTag(responseText);
  const mappedPointTarget = pointResult.pointTarget
    ? mapScreenshotPointToGlobalPoint(pointResult.pointTarget, screenCaptures)
    : null;
  callbacks.setResponseText(pointResult.spokenText);
  callbacks.setPointTarget(mappedPointTarget);

  if (pointResult.spokenText.trim()) {
    callbacks.setVoiceState("responding");
    await speakWithDeepgram(workerBaseUrl, pointResult.spokenText);
  }

  callbacks.setVoiceState("idle");
}

export function stopCurrentAudio() {
  if (ttsAudioElement) {
    ttsAudioElement.pause();
    ttsAudioElement.src = "";
    ttsAudioElement = null;
  }
}

class RecordingSession {
  private constructor(
    private readonly audioContext: AudioContext,
    private readonly mediaStream: MediaStream,
    private readonly processor: ScriptProcessorNode,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly websocket: WebSocket,
    private readonly callbacks: PipelineCallbacks,
  ) {}

  private finalizedTranscriptParts: string[] = [];
  private latestInterimTranscript = "";

  static async start(workerBaseUrl: string, callbacks: PipelineCallbacks): Promise<RecordingSession> {
    const temporaryToken = await fetchDeepgramToken(workerBaseUrl);
    const websocket = new WebSocket(
      `wss://api.deepgram.com/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&smart_format=true`,
      ["token", temporaryToken],
    );
    websocket.binaryType = "arraybuffer";

    await waitForWebsocketOpen(websocket);

    const mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    const audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(mediaStream);
    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    const session = new RecordingSession(
      audioContext,
      mediaStream,
      processor,
      source,
      websocket,
      callbacks,
    );

    websocket.onmessage = (event) => session.handleDeepgramMessage(event);
    websocket.onerror = () => callbacks.setError("Deepgram websocket error");

    processor.onaudioprocess = (event) => {
      const inputSamples = event.inputBuffer.getChannelData(0);
      callbacks.setAudioPowerLevel(calculateAudioPowerLevel(inputSamples));

      if (websocket.readyState === WebSocket.OPEN) {
        websocket.send(convertFloat32ToPcm16(inputSamples, audioContext.sampleRate, 16000));
      }
    };

    source.connect(processor);
    processor.connect(audioContext.destination);

    return session;
  }

  async stop(): Promise<string> {
    this.processor.disconnect();
    this.source.disconnect();
    this.mediaStream.getTracks().forEach((track) => track.stop());
    this.callbacks.setAudioPowerLevel(0);

    if (this.websocket.readyState === WebSocket.OPEN) {
      this.websocket.send(JSON.stringify({ type: "CloseStream" }));
    }

    await sleep(500);
    this.websocket.close();
    await this.audioContext.close();

    const transcript = [...this.finalizedTranscriptParts, this.latestInterimTranscript]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    return transcript;
  }

  private handleDeepgramMessage(event: MessageEvent) {
    if (typeof event.data !== "string") {
      return;
    }

    const message = JSON.parse(event.data) as DeepgramMessage;
    const transcript = message.channel?.alternatives?.[0]?.transcript?.trim();

    if (!transcript) {
      return;
    }

    if (message.is_final || message.speech_final) {
      this.finalizedTranscriptParts.push(transcript);
      this.latestInterimTranscript = "";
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
        {
          role: "system",
          content: clickySystemPrompt,
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: buildUserPrompt(transcript, screenCaptures),
            },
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
      callbacks.setResponseText(fullResponseText);
    }
  }

  return fullResponseText.trim();
}

async function speakWithDeepgram(workerBaseUrl: string, text: string) {
  stopCurrentAudio();

  const response = await fetch(`${workerBaseUrl}/tts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });

  if (!response.ok) {
    throw new Error(await response.text());
  }

  const audioBlob = await response.blob();
  const audioUrl = URL.createObjectURL(audioBlob);
  ttsAudioElement = new Audio(audioUrl);

  await new Promise<void>((resolve, reject) => {
    if (!ttsAudioElement) {
      reject(new Error("TTS player was not created"));
      return;
    }

    ttsAudioElement.onended = () => {
      URL.revokeObjectURL(audioUrl);
      resolve();
    };
    ttsAudioElement.onerror = () => reject(new Error("TTS playback failed"));
    void ttsAudioElement.play();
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

    const parsed = JSON.parse(dataLine) as {
      choices?: Array<{ delta?: { content?: string } }>;
    };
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
        `screen${capture.screenNumber}: ${capture.screenshotWidthPixels}x${capture.screenshotHeightPixels} pixels`,
    )
    .join("\n");

  return `User said: ${transcript}\n\nScreens:\n${screenLabels}`;
}

function convertFloat32ToPcm16(
  inputSamples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate: number,
): ArrayBuffer {
  const sampleRateRatio = sourceSampleRate / targetSampleRate;
  const outputLength = Math.floor(inputSamples.length / sampleRateRatio);
  const outputBuffer = new ArrayBuffer(outputLength * 2);
  const outputView = new DataView(outputBuffer);

  for (let outputIndex = 0; outputIndex < outputLength; outputIndex += 1) {
    const inputIndex = Math.floor(outputIndex * sampleRateRatio);
    const sample = Math.max(-1, Math.min(1, inputSamples[inputIndex]));
    outputView.setInt16(outputIndex * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }

  return outputBuffer;
}

function calculateAudioPowerLevel(inputSamples: Float32Array) {
  let sumOfSquares = 0;

  for (const sample of inputSamples) {
    sumOfSquares += sample * sample;
  }

  return Math.min(1, Math.sqrt(sumOfSquares / inputSamples.length) * 8);
}

function waitForWebsocketOpen(websocket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    websocket.onopen = () => resolve();
    websocket.onerror = () => reject(new Error("Deepgram websocket failed to open"));
  });
}

function sleep(durationMilliseconds: number) {
  return new Promise((resolve) => window.setTimeout(resolve, durationMilliseconds));
}

const clickySystemPrompt = `
you are clicky, a small blue cursor buddy living on the user's windows desktop.
answer the user's spoken request using the screenshots as visual context.
be concise, useful, and conversational.

if you refer to a visible UI element that clicky should point at, append exactly one tag at the end:
[POINT:x,y:label:screenN]

if there is nothing useful to point at, append:
[POINT:none]

coordinate rules:
- x and y are screenshot pixel coordinates.
- origin is top-left.
- use the screen number from the user's screen labels.
- do not include markdown after the point tag.
`.trim();
