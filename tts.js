// Minimal Microsoft Edge "Read Aloud" TTS client.
// Signs the Sec-MS-GEC token Microsoft now requires on the WebSocket handshake.
import WebSocket from "ws";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";

const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const SYNTH_URL =
  "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=" +
  TRUSTED_CLIENT_TOKEN;
const VOICES_URL =
  "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=" +
  TRUSTED_CLIENT_TOKEN;

const CHROMIUM_FULL_VERSION = "130.0.2849.68";
const CHROMIUM_MAJOR = "130";
const SEC_MS_GEC_VERSION = "1-" + CHROMIUM_FULL_VERSION;

// Sec-MS-GEC: SHA-256 hex of "<windows_filetime>TRUSTED_CLIENT_TOKEN" where
// windows_filetime is the current time in 100-ns ticks since 1601-01-01,
// rounded down to a 5-minute interval.
function secMsGec() {
  const seconds = BigInt(Math.floor(Date.now() / 1000));
  const ticks = (seconds + 11644473600n) * 10_000_000n;
  const interval = 3_000_000_000n; // 5 minutes in 100-ns ticks
  const rounded = ticks - (ticks % interval);
  return crypto
    .createHash("sha256")
    .update(rounded.toString() + TRUSTED_CLIENT_TOKEN, "ascii")
    .digest("hex")
    .toUpperCase();
}

const WSS_HEADERS = {
  Pragma: "no-cache",
  "Cache-Control": "no-cache",
  Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
  "Accept-Encoding": "gzip, deflate, br",
  "Accept-Language": "en-US,en;q=0.9",
  "User-Agent":
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_FULL_VERSION} Safari/537.36 Edg/${CHROMIUM_FULL_VERSION}`,
};
const VOICES_HEADERS = {
  ...WSS_HEADERS,
  Authority: "speech.platform.bing.com",
};

let voiceCache = null;
export async function listVoices() {
  if (voiceCache) return voiceCache;
  const r = await fetch(VOICES_URL, {
    headers: {
      ...VOICES_HEADERS,
      "Sec-MS-GEC": secMsGec(),
      "Sec-MS-GEC-Version": SEC_MS_GEC_VERSION,
    },
  });
  if (!r.ok) throw new Error("voice list HTTP " + r.status);
  voiceCache = await r.json();
  return voiceCache;
}

function escXml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildSSML(voice, text, rate, pitch) {
  // Default to Australian English locale fallback if voice locale missing.
  const lang = voice.split("-").slice(0, 2).join("-");
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}">` +
    `<voice name="${voice}">` +
    `<prosody rate="${rate || "+0%"}" pitch="${pitch || "+0Hz"}">` +
    escXml(text) +
    `</prosody></voice></speak>`
  );
}

// Returns a Node Readable stream of MP3 audio bytes.
export function synthesize({ voice, text, rate, pitch }) {
  const url =
    SYNTH_URL +
    "&Sec-MS-GEC=" +
    secMsGec() +
    "&Sec-MS-GEC-Version=" +
    SEC_MS_GEC_VERSION +
    "&ConnectionId=" +
    randomUUID().replace(/-/g, "");

  const out = new Readable({ read() {} });
  const ws = new WebSocket(url, { headers: WSS_HEADERS });
  ws.binaryType = "arraybuffer";

  let opened = false;
  ws.on("open", () => {
    opened = true;
    const reqId = randomUUID().replace(/-/g, "");
    const ts = new Date().toUTCString().replace("GMT", "GMT+0000 (Coordinated Universal Time)");

    const config =
      `X-Timestamp:${ts}\r\n` +
      "Content-Type:application/json; charset=utf-8\r\n" +
      "Path:speech.config\r\n\r\n" +
      JSON.stringify({
        context: {
          synthesis: {
            audio: {
              metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" },
              outputFormat: "audio-24khz-48kbitrate-mono-mp3",
            },
          },
        },
      });
    ws.send(config);

    const ssml =
      `X-RequestId:${reqId}\r\n` +
      "Content-Type:application/ssml+xml\r\n" +
      `X-Timestamp:${ts}\r\n` +
      "Path:ssml\r\n\r\n" +
      buildSSML(voice, text, rate, pitch);
    ws.send(ssml);
  });

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      // Audio frames begin with: 2-byte big-endian header length, then ASCII headers, then audio.
      if (buf.length < 2) return;
      const headerLen = buf.readUInt16BE(0);
      const header = buf.slice(2, 2 + headerLen).toString("ascii");
      if (header.includes("Path:audio")) out.push(buf.slice(2 + headerLen));
    } else {
      const msg = data.toString();
      if (msg.includes("Path:turn.end")) {
        try { ws.close(); } catch {}
        out.push(null);
      }
    }
  });

  ws.on("error", (err) => {
    if (!opened) out.destroy(new Error("Edge TTS WebSocket failed to open: " + err.message));
    else out.destroy(err);
  });
  ws.on("close", (code, reason) => {
    if (!opened) {
      out.destroy(new Error(`Edge TTS WebSocket closed before opening (code ${code}${reason ? ": " + reason.toString() : ""})`));
    }
  });

  return out;
}
