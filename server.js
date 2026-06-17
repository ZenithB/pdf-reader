import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EdgeTTS } from "@andresaya/edge-tts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static(__dirname));

let voiceCache = null;
async function getVoices() {
  if (voiceCache) return voiceCache;
  const tts = new EdgeTTS();
  voiceCache = await tts.getVoices();
  return voiceCache;
}

app.get("/api/voices", async (_req, res) => {
  try {
    const v = await getVoices();
    res.json(v.map(x => ({
      ShortName: x.ShortName,
      FriendlyName: x.FriendlyName,
      Locale: x.Locale,
      Gender: x.Gender,
    })));
  } catch (e) {
    console.error("voices error:", e);
    res.status(500).json({ error: String(e) });
  }
});

app.post("/api/tts", async (req, res) => {
  const { voice, text, rate, pitch } = req.body || {};
  if (!voice || !text) return res.status(400).json({ error: "voice and text required" });
  try {
    const tts = new EdgeTTS();
    await tts.synthesize(text, voice, {
      rate: rate || "+0%",
      pitch: pitch || "+0Hz",
      volume: "+0%",
    });
    const buf = tts.toBuffer();
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", buf.length);
    res.end(buf);
  } catch (e) {
    console.error("tts error:", e);
    if (!res.headersSent) res.status(500).json({ error: String(e) });
  }
});

const PORT = process.env.PORT || 5173;
app.listen(PORT, () => console.log(`PDF Reader → http://localhost:${PORT}`));
