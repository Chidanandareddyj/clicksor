interface Env {
  OPENROUTER_API_KEY: string;
  DEEPGRAM_API_KEY: string;
  OPENROUTER_DEFAULT_MODEL: string;
  DEEPGRAM_TTS_MODEL: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (request.method !== "POST") {
      return withCors(new Response("Method not allowed", { status: 405 }));
    }

    try {
      if (url.pathname === "/chat") {
        return await handleChat(request, env);
      }

      if (url.pathname === "/tts") {
        return await handleTts(request, env);
      }

      if (url.pathname === "/stt-token") {
        return await handleSttToken(request, env);
      }

      return withCors(new Response("Not found", { status: 404 }));
    } catch (error) {
      return json({ error: String(error) }, 500);
    }
  },
};

async function handleChat(request: Request, env: Env): Promise<Response> {
  const body = await request.json<Record<string, unknown>>();
  const upstreamBody = {
    model: env.OPENROUTER_DEFAULT_MODEL,
    stream: true,
    ...body,
  };

  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "content-type": "application/json",
      "http-referer": "https://github.com/farzaa/clicky",
      "x-title": "Clicky Tauri",
    },
    body: JSON.stringify(upstreamBody),
  });

  if (!response.ok) {
    return proxyError("/chat", response);
  }

  return withCors(new Response(response.body, {
    status: response.status,
    headers: {
      "content-type": response.headers.get("content-type") ?? "text/event-stream",
      "cache-control": "no-cache",
    },
  }));
}

async function handleTts(request: Request, env: Env): Promise<Response> {
  const body = await request.json<{ text?: string }>();
  const text = body.text?.trim();

  if (!text) {
    return json({ error: "Missing text" }, 400);
  }

  const response = await fetch(
    `https://api.deepgram.com/v1/speak?model=${encodeURIComponent(env.DEEPGRAM_TTS_MODEL)}&encoding=mp3`,
    {
      method: "POST",
      headers: {
        authorization: `Token ${env.DEEPGRAM_API_KEY}`,
        "content-type": "application/json",
        accept: "audio/mpeg",
      },
      body: JSON.stringify({ text }),
    },
  );

  if (!response.ok) {
    return proxyError("/tts", response);
  }

  return withCors(new Response(response.body, {
    status: response.status,
    headers: {
      "content-type": response.headers.get("content-type") ?? "audio/mpeg",
    },
  }));
}

async function handleSttToken(request: Request, env: Env): Promise<Response> {
  const body = await request.json<{ ttlSeconds?: number }>().catch((): { ttlSeconds?: number } => ({}));
  const ttlSeconds = Math.max(30, Math.min(body.ttlSeconds ?? 600, 3600));

  const response = await fetch("https://api.deepgram.com/v1/auth/grant", {
    method: "POST",
    headers: {
      authorization: `Token ${env.DEEPGRAM_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ ttl_seconds: ttlSeconds }),
  });

  if (!response.ok) {
    return proxyError("/stt-token", response);
  }

  return withCors(new Response(response.body, {
    status: response.status,
    headers: { "content-type": "application/json" },
  }));
}

async function proxyError(route: string, response: Response): Promise<Response> {
  const errorText = await response.text();
  console.error(`[${route}] upstream error ${response.status}: ${errorText}`);

  return withCors(new Response(errorText, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  }));
}

function json(payload: unknown, status: number): Response {
  return withCors(new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  }));
}

function withCors(response: Response): Response {
  const nextResponse = new Response(response.body, response);
  for (const [header, value] of Object.entries(corsHeaders())) {
    nextResponse.headers.set(header, value);
  }
  return nextResponse;
}

function corsHeaders(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
  };
}
