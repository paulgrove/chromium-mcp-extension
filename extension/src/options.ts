import { DEFAULT_PORT } from "@ctm/shared";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const token = $<HTMLInputElement>("token");
const port = $<HTMLInputElement>("port");
const incognito = $<HTMLInputElement>("incognito");

async function load() {
  const s = await chrome.storage.local.get({ token: "", port: DEFAULT_PORT, allowIncognito: false });
  token.value = String(s.token);
  port.value = String(s.port);
  incognito.checked = !!s.allowIncognito;
  const allowed = await chrome.extension.isAllowedIncognitoAccess();
  $("incognitoNote").textContent = allowed
    ? "Incognito windows will be visible to the agent when this is ticked."
    : "Also requires 'Allow in Incognito' on this extension's details page in the browser.";
}

async function refreshState() {
  const el = $("state");
  try {
    const r = await chrome.runtime.sendMessage({ type: "state" });
    el.textContent = r?.connected ? "Connected to the MCP server." : "Not connected to the MCP server.";
    el.className = r?.connected ? "ok" : "";
  } catch {
    el.textContent = "Extension background not reachable.";
  }
}

$("save").addEventListener("click", async () => {
  const p = Number(port.value);
  await chrome.storage.local.set({
    token: token.value.trim(),
    port: Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT,
    allowIncognito: incognito.checked,
  });
  setTimeout(refreshState, 1500);
});

load();
refreshState();
setInterval(refreshState, 3000);
