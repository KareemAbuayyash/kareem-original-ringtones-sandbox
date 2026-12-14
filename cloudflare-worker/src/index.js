import { TRACKS } from "./catalog.js";

const ALLOWED_PRICE_ASSETS = {
  // Sandbox pilot: French Pop track 01.
  pri_01m8fa1wx7t7320x6mjbdfbbnm: {
    path: "/private-media/french-pop/1.mp3",
    filename: "french-pop-1.mp3",
    title: "Le matin pose un ruban d’or",
  },
};

const ALLOWED_ORIGINS = new Set([
  "https://kareemabuayyash.github.io",
  "http://127.0.0.1:5500",
  "http://localhost:5500",
]);

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const headers = { "Vary": "Origin", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };
  if (ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

async function createCheckout(request, env) {
  const cors = corsHeaders(request);
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, cors);
  const origin = request.headers.get("Origin") || "";
  if (origin && !ALLOWED_ORIGINS.has(origin) && origin !== new URL(request.url).origin) return json({ error: "Origin not allowed" }, 403, cors);

  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid request" }, 400, cors); }
  const trackKey = String(body.trackKey || "");
  const track = TRACKS[trackKey];
  if (!track) return json({ error: "Choose a valid ringtone." }, 400, cors);

  const amount = String(body.amount || "").trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount)) return json({ error: "Enter a price with up to two decimal places." }, 400, cors);
  const [whole, fraction = ""] = amount.split(".");
  const cents = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents < 70 || cents > 100000) return json({ error: "Choose a price from $0.70 to $1,000.00 USD." }, 400, cors);

  const base = env.PADDLE_ENV === "sandbox" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  const paddleResponse = await fetch(`${base}/transactions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.PADDLE_API_KEY}`, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{
        quantity: 1,
        price: {
          description: `One-time ringtone download: ${track.collection} ${track.id}`,
          name: "Ringtone download",
          billing_cycle: null,
          trial_period: null,
          tax_mode: "account_setting",
          unit_price: { amount: String(cents), currency_code: "USD" },
          product: {
            name: `${track.title} — ${track.collection} ringtone`,
            description: "One-time purchase of an original ringtone download.",
            tax_category: env.PADDLE_ENV === "sandbox" ? "standard" : "digital-goods",
          },
        },
      }],
      custom_data: { track_key: trackKey },
    }),
  });
  const result = await paddleResponse.json().catch(() => ({}));
  if (!paddleResponse.ok || !result.data?.id) {
    console.error("Paddle transaction creation failed", paddleResponse.status, result.error?.code || result.error?.type || "unknown", result.error?.detail || "");
    return json({ error: "Paddle could not prepare checkout. Please try again shortly." }, 502, cors);
  }
  return json({ transactionId: result.data.id }, 200, cors);
}

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeBase64url(value) {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((value.length + 3) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

async function signToken(payload, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const encoded = base64url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded));
  return `${encoded}.${base64url(new Uint8Array(signature))}`;
}

async function verifyToken(token, secret) {
  const [encoded, signatureText, extra] = token.split(".");
  if (!encoded || !signatureText || extra) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("HMAC", key, decodeBase64url(signatureText), new TextEncoder().encode(encoded));
  if (!valid) return null;
  const payload = JSON.parse(new TextDecoder().decode(decodeBase64url(encoded)));
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

async function getPaddleTransaction(transactionId, env) {
  if (!/^txn_[a-z0-9]{26}$/.test(transactionId || "")) return { error: "invalid_id" };
  const base = env.PADDLE_ENV === "sandbox" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  const response = await fetch(`${base}/transactions/${transactionId}`, {
    headers: { Authorization: `Bearer ${env.PADDLE_API_KEY}`, Accept: "application/json" },
  });
  if ([404, 409, 429, 500, 502, 503, 504].includes(response.status)) return { pending: true };
  if (!response.ok) return { error: "paddle_api" };
  const transaction = (await response.json()).data || null;
  return transaction ? { transaction } : { pending: true };
}

async function createDownloadLink(request, env, { requireEmail = true } = {}) {
  const cors = corsHeaders(request);
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, cors);
  const origin = request.headers.get("Origin") || "";
  if (origin && !ALLOWED_ORIGINS.has(origin) && origin !== new URL(request.url).origin) return json({ error: "Origin not allowed" }, 403, cors);

  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid request" }, 400, cors); }
  const transactionId = String(body.transactionId || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  if (requireEmail && (!email || email.length > 254 || !email.includes("@"))) return json({ error: "Enter the purchase email." }, 400, cors);

  const lookup = await getPaddleTransaction(transactionId, env);
  if (lookup.error === "invalid_id") return json({ error: "The transaction ID format looks incorrect. Check the ID on your Paddle receipt." }, 400, cors);
  if (lookup.error === "paddle_api") return json({ error: "Paddle could not verify the transaction right now. Try Restore your purchase in a moment." }, 502, cors);
  if (lookup.pending) return json({ error: "Paddle is still processing this payment. Checking again…", pending: true }, 409, cors);
  const transaction = lookup.transaction;
  if (transaction.status !== "completed") return json({ error: "Payment is still processing. We'll check again in a moment.", pending: true }, 409, cors);
  if (!transaction.customer_id) return json({ error: "We could not verify the purchaser. Please use Restore your purchase." }, 403, cors);

  const items = transaction.details?.line_items || transaction.items || [];
  const matched = TRACKS[transaction.custom_data?.track_key]
    || items.map((item) => item.price_id || item.price?.id).map((id) => ALLOWED_PRICE_ASSETS[id]).find(Boolean);
  if (!matched) return json({ error: "This purchase does not include an available download." }, 403, cors);

  const base = env.PADDLE_ENV === "sandbox" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  if (requireEmail) {
    const customerResponse = await fetch(`${base}/customers/${transaction.customer_id}`, {
      headers: { Authorization: `Bearer ${env.PADDLE_API_KEY}`, Accept: "application/json" },
    });
    if (!customerResponse.ok) return json({ error: "Could not verify the purchaser. Try again later." }, 502, cors);
    const customer = (await customerResponse.json()).data;
    if (!customer?.email || customer.email.toLowerCase() !== email) return json({ error: "Use the email address entered at checkout." }, 403, cors);
  }

  const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
  const token = await signToken({ path: matched.path, filename: matched.filename, exp: expires }, env.DOWNLOAD_TOKEN_SECRET);
  const downloadUrl = new URL("/download", request.url);
  downloadUrl.searchParams.set("token", token);
  return json({ downloadUrl: downloadUrl.toString(), title: matched.title, expiresAt: new Date(expires * 1000).toISOString() }, 200, cors);
}

function recoveryPage() {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Get your ringtone</title><style>body{font:16px system-ui;background:#10130f;color:#f7f3ed;max-width:520px;margin:12vh auto;padding:24px}.back-home{display:inline-block;margin:0 0 22px;padding:10px 14px;border:1px solid #45483e;border-radius:10px;text-decoration:none;font-weight:700}input,button{box-sizing:border-box;width:100%;padding:14px;margin:8px 0;border-radius:10px;border:1px solid #45483e}input{background:#171a16;color:white}button{background:#d7f278;font-weight:700;cursor:pointer}a{color:#d7f278}#result{margin-top:18px}</style><a class="back-home" href="https://kareemabuayyash.github.io/kareem-original-ringtones-sandbox/">← Back to ringtone store</a><h1>Download your ringtone</h1><p>Enter the Paddle transaction ID from your receipt. We'll verify that it is a completed Sandbox purchase for a downloadable ringtone and create a fresh 24-hour download link.</p><form id="form"><label>Transaction ID<input name="transactionId" required placeholder="txn_..."></label><button>Get download link</button></form><p id="result" role="status"></p><script>const txn=new URLSearchParams(location.search).get('transaction');if(txn)document.querySelector('[name="transactionId"]').value=txn;document.querySelector('#form').addEventListener('submit',async e=>{e.preventDefault();const result=document.querySelector('#result');result.textContent='Checking the purchase…';const form=new FormData(e.currentTarget);try{const response=await fetch('/api/checkout-download-link',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({transactionId:form.get('transactionId')})});const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not verify purchase');result.innerHTML='';const link=document.createElement('a');link.href=data.downloadUrl;link.textContent='Download '+data.title;link.setAttribute('download','');result.append(link)}catch(error){result.textContent=error.message}})</script></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS" && ["/api/create-checkout", "/api/download-link", "/api/checkout-download-link"].includes(url.pathname)) return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (url.pathname === "/api/create-checkout") return createCheckout(request, env);
    if (url.pathname === "/api/download-link") return createDownloadLink(request, env);
    if (url.pathname === "/api/checkout-download-link") return createDownloadLink(request, env, { requireEmail: false });
    if (url.pathname === "/restore" && request.method === "GET") return recoveryPage();
    if (url.pathname === "/listen" && request.method === "GET") {
      const trackKey = url.searchParams.get("track") || "";
      const track = TRACKS[trackKey];
      if (!track) return new Response("Track not found", { status: 404 });
      const assetUrl = new URL(track.path, "https://assets.local");
      const headers = new Headers();
      const range = request.headers.get("Range");
      if (range) headers.set("Range", range);
      const asset = await env.ASSETS.fetch(new Request(assetUrl, { headers }));
      if (!asset.ok && asset.status !== 206) return new Response("Audio is temporarily unavailable.", { status: 404 });
      const responseHeaders = new Headers(asset.headers);
      responseHeaders.set("Content-Type", "audio/mpeg");
      responseHeaders.set("Content-Disposition", "inline");
      responseHeaders.set("Cache-Control", "public, max-age=3600");
      responseHeaders.set("Access-Control-Allow-Origin", "*");
      return new Response(asset.body, { status: asset.status, headers: responseHeaders });
    }
    if (url.pathname === "/download" && request.method === "GET") {
      try {
        const token = url.searchParams.get("token") || "";
        const payload = await verifyToken(token, env.DOWNLOAD_TOKEN_SECRET);
        if (!payload || ![...Object.values(ALLOWED_PRICE_ASSETS), ...Object.values(TRACKS)].some((item) => item.path === payload.path && item.filename === payload.filename)) {
          return new Response("This download link is invalid or has expired. Visit /restore to create a new one.", { status: 403 });
        }
        const assetUrl = new URL(payload.path, "https://assets.local");
        const asset = await env.ASSETS.fetch(new Request(assetUrl));
        if (!asset.ok) return new Response("Download is temporarily unavailable.", { status: 404 });
        const headers = new Headers(asset.headers);
        headers.set("Content-Type", "audio/mpeg");
        headers.set("Content-Disposition", `attachment; filename="${payload.filename}"`);
        headers.set("Cache-Control", "private, no-store");
        return new Response(asset.body, { status: 200, headers });
      } catch {
        return new Response("This download link is invalid or has expired.", { status: 403 });
      }
    }
    if (url.pathname.startsWith("/private-media/") || url.pathname.startsWith("/assets/")) return new Response("Not found", { status: 404 });
    if (url.pathname === "/" || url.pathname === "/index.html") return env.ASSETS.fetch(new Request(new URL("/index.html", request.url)));
    return new Response("Not found", { status: 404 });
  },
};
