// JSF Check In: a home screen shell. It holds no data and no addresses of its own.
// A one-time setup link gives it the page to open and a code. The page trades the code for this phone's key, and the shell keeps it here.
const KEY = "jsf.checkin";
const APP = /^https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/;
const INNER = /^https:\/\/[a-z0-9-]+-script\.googleusercontent\.com$/;
const $ = (id) => document.getElementById(id);
let saved = {}, code = null, frame = null;
try { saved = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { saved = {}; }

function open() {
  if (!saved.url) { $("msg").hidden = false; return; }
  $("msg").hidden = true;
  if (frame) frame.remove();
  frame = document.createElement("iframe");
  frame.title = "JSF Check In";
  frame.allow = "camera";
  frame.src = `${saved.url}?app=studio`;
  document.body.append(frame);
}

function setup() {
  const q = new URLSearchParams(location.hash.slice(1));
  const url = q.get("u"), c = q.get("c");
  if (location.hash) history.replaceState(null, "", location.pathname);
  if (!url || !APP.test(url) || !/^[a-f0-9]{64}$/.test(c || "")) return false;
  saved = { url }; code = c;
  return true;
}

// Only a page inside our own frame gets an answer.
function inside(w) {
  try { for (let n = 0; w && n < 5; n++) { if (frame && w === frame.contentWindow) return true; if (w === w.parent) return false; w = w.parent; } } catch { /* gone */ }
  return false;
}

window.addEventListener("message", (e) => {
  if (!INNER.test(e.origin) || !inside(e.source) || !e.data) return;
  if (e.data.type === "jsf-studio-hello") e.source.postMessage({ type: "jsf-studio", key: code ? null : saved.key || null, code }, e.origin);
  if (e.data.type === "jsf-studio-key" && code && /^studio\.[a-f0-9]{12}\.[a-f0-9]{64}$/.test(e.data.key)) {
    code = null; saved.key = e.data.key;
    localStorage.setItem(KEY, JSON.stringify(saved));
    navigator.storage?.persist?.();
  }
});

let prompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); prompt = e; $("add").hidden = false; });
$("install").addEventListener("click", async () => { if (!prompt) return; prompt.prompt(); await prompt.userChoice; prompt = null; $("add").hidden = true; });
window.addEventListener("hashchange", () => { if (setup()) open(); });

// The studio phone stays on while the app is open.
async function awake() { try { if (!document.hidden) await navigator.wakeLock.request("screen"); } catch { /* not supported */ } }
document.addEventListener("visibilitychange", awake);
navigator.serviceWorker?.register("sw.js").catch(() => {});
setup();
open();
awake();
