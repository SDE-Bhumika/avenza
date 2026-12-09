// Vercel serverless function: keeps the Gemini API key on the server.
// Set GEMINI_API_KEY in your Vercel project settings (Environment Variables).
// Optional: GEMINI_MODEL to override the model (model names change often, check Google AI Studio).

const hits = new Map(); // simple in-memory rate limit (best effort)
const MODELS = process.env.GEMINI_MODEL
  ? [process.env.GEMINI_MODEL]
  : ["gemini-3.5-flash-lite", "gemini-3.5-flash"];

module.exports = async (req, res) => {
  if (req.method === "GET") {
    return res.status(200).json({ ai: !!process.env.GEMINI_API_KEY });
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(503).json({ error: "AI is not configured" });

  const ip = (req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60000);
  if (recent.length >= 15) return res.status(429).json({ error: "Too many requests. Try again in a minute." });
  recent.push(now);
  hits.set(ip, recent);

  const { messages, system } = req.body || {};
  const valid =
    Array.isArray(messages) &&
    messages.length > 0 &&
    messages.length <= 20 &&
    messages.every(
      (m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.length <= 8000
    ) &&
    messages[0].role === "user" &&
    (system === undefined || (typeof system === "string" && system.length <= 3000));
  if (!valid) return res.status(400).json({ error: "Invalid request" });

  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: system || "You are a helpful assistant for students." }] },
    contents: messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    })),
    generationConfig: { maxOutputTokens: 2048 },
  });

  try {
    for (const model of MODELS) {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body,
      });
      if (r.ok) {
        const data = await r.json();
        const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
        const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("");
        if (text) return res.status(200).json({ text });
        continue;
      }
      if ([400, 401, 403, 429].includes(r.status)) break; // key, quota or request problem: do not retry other models
    }
    return res.status(502).json({ error: "AI request failed" });
  } catch (e) {
    return res.status(502).json({ error: "AI request failed" });
  }
};
