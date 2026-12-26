// SPDX-License-Identifier: GPL-3.0-or-later
const SUPPORTED_HOSTS = [
  "chat.deepseek.com", "deepseek.com", "chatgpt.com", "chat.openai.com",
  "gemini.google.com", "www.kimi.ai", "kimi.ai",
  "chat.z.ai", "chat.qwen.ai", "arena.ai", "www.meta.ai", "meta.ai",
];
const DEFAULT_AI_URL = "https://chatgpt.com/";

document.getElementById("ver").textContent = `v${chrome.runtime.getManifest().version}`;

function render(s) {
  const dot = document.getElementById("dot");
  const state = document.getElementById("state");
  const tools = document.getElementById("tools");
  const servers = document.getElementById("servers");
  const list = s.servers || [];
  const up = list.filter((x) => x.alive).length;
  const mcpOk = s.connected && (s.mcpAlive || up > 0 || s.tools > 0);
  const studioOff = mcpOk && s.studio === false; // MCP up but no Studio attached
  const ok = mcpOk && !studioOff;
  dot.className = "dot " + (s.connected ? (ok ? "on" : "warn") : "");
  state.textContent = s.connected
    ? (ok ? "Connected · Roblox Studio ready"
        : studioOff ? "Studio not connected · enable the MCP server in Studio"
        : "Bridge OK · open Roblox Studio")
    : s.authRequired ? (s.authFailed ? "Pairing token rejected" : "Pairing required · enter token above")
    : "Bridge offline";
  tools.textContent = s.connected ? `${s.tools || 0} tools available` : s.authRequired ? "Copy the token from the bridge terminal." : "Run bridge.py";
  servers.textContent = s.connected
    ? list.map((x) => `${x.alive ? "●" : "○"} ${x.id} (${x.alive ? x.tools + " tools" : "down"})`).join("\n")
    : "";
}

function refresh() {
  chrome.runtime.sendMessage({ type: "status" }, (s) => s && render(s));
}

let activeAgentTabId = null;
const agentButton = document.getElementById("agent-action");
const agentState = document.getElementById("agent-state");
const agentDetail = document.getElementById("agent-detail");
const activeAi = document.getElementById("active-ai");

function supportedTab(tab) {
  if (!tab || tab.id == null || !tab.url) return false;
  try {
    const host = new URL(tab.url).hostname;
    return SUPPORTED_HOSTS.some((h) => host === h || host.endsWith("." + h));
  } catch {
    return false;
  }
}

function showAgentUnavailable(title, detail, buttonText, action = "") {
  activeAi.textContent = title;
  agentState.textContent = detail;
  agentDetail.textContent = "";
  agentButton.textContent = buttonText;
  agentButton.dataset.action = action;
  agentButton.disabled = !action;
  agentButton.classList.remove("is-stop");
}

function renderAgent(s) {
  activeAi.textContent = `Active AI: ${s.provider || "Supported chat"}`;
  agentButton.classList.remove("is-stop");

  if (s.starting) {
    agentState.textContent = "Starting Roblox agent…";
    agentButton.textContent = "Starting…";
    agentButton.dataset.action = "";
    agentButton.disabled = true;
  } else if (s.canStop) {
    agentState.textContent = s.stopping ? "Stopping the agent…" : "Agent is running";
    agentButton.textContent = s.stopping ? "Stopping…" : "■ Stop agent";
    agentButton.dataset.action = s.stopping ? "" : "stop";
    agentButton.disabled = !!s.stopping;
    agentButton.classList.add("is-stop");
  } else if (s.started) {
    agentState.textContent = "Agent active";
    agentButton.textContent = "Agent active";
    agentButton.dataset.action = "";
    agentButton.disabled = true;
  } else if (s.staleExtension) {
    showAgentUnavailable("ZeroTalent needs a reload", "This AI tab is still running an older extension build.", "Reload AI tab", "reload");
  } else if (!s.editorAvailable) {
    showAgentUnavailable("Chat composer not detected", "Reload this AI tab after updating ZeroTalent.", "Reload AI tab", "reload");
  } else if (!s.chatEmpty) {
    showAgentUnavailable("This chat is already in use", "Open a new, empty conversation to start the agent.", "Open a new chat");
  } else if (!s.bridgeConnected) {
    showAgentUnavailable("Bridge offline", "Run start.bat and reconnect the bridge.", "Waiting for bridge");
  } else if (s.canStart) {
    agentState.textContent = "Ready to connect this chat to Roblox Studio.";
    agentButton.textContent = "▶ Start Roblox agent";
    agentButton.dataset.action = "start";
    agentButton.disabled = false;
  } else {
    showAgentUnavailable("Agent unavailable", "The active chat is not ready to start.", "Start unavailable");
  }
}

function refreshAgent() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!supportedTab(tab)) {
      activeAgentTabId = null;
      showAgentUnavailable("No supported AI tab active", "Open ChatGPT or another supported AI website.", "Open ChatGPT", "open");
      return;
    }
    activeAgentTabId = tab.id;
    activeAi.textContent = "Checking active AI tab…";
    chrome.tabs.sendMessage(tab.id, { type: "zt-agent-state" }, (s) => {
      const err = chrome.runtime.lastError;
      if (err || !s) {
        showAgentUnavailable("ZeroTalent not connected to this tab", "Reload the supported AI tab, then reopen this popup.", "Reload AI tab", "reload");
        return;
      }
      renderAgent(s);
    });
  });
}

agentButton.addEventListener("click", () => {
  const action = agentButton.dataset.action;
  const tabId = activeAgentTabId;
  if (!action) return;

  if (action === "open") {
    chrome.tabs.create({ url: DEFAULT_AI_URL });
    return;
  }
  if (action === "reload") {
    if (tabId != null) chrome.tabs.reload(tabId);
    return;
  }
  if (tabId == null) return;

  agentButton.disabled = true;
  agentButton.textContent = action === "start" ? "Starting…" : "Stopping…";
  chrome.tabs.sendMessage(tabId, { type: "zt-agent-command", action }, (result) => {
    const err = chrome.runtime.lastError;
    if (err || !result || !result.ok) {
      agentDetail.textContent = (result && result.error) || (err && err.message) || "Could not contact the AI tab.";
      refreshAgent();
      return;
    }
    agentDetail.textContent = "";
    if (result.state) renderAgent(result.state);
    setTimeout(refreshAgent, 300);
  });
});

document.getElementById("save-token").addEventListener("click", () => {
  const input = document.getElementById("bridge-token");
  const token = input.value.trim();
  if (token.length < 32) {
    document.getElementById("auth-help").textContent = "That token looks too short. Copy the full token from the bridge terminal.";
    return;
  }
  chrome.storage.local.set({ ztBridgeToken: token }, () => {
    input.value = "";
    document.getElementById("auth-help").textContent = "Token saved. Reconnecting…";
    chrome.runtime.sendMessage({ type: "reconnect" }, () => setTimeout(refresh, 700));
  });
});

document.getElementById("reconnect").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "reconnect" }, () => setTimeout(refresh, 600));
});
document.getElementById("restart").addEventListener("click", (e) => {
  e.target.textContent = "Restarting…";
  chrome.runtime.sendMessage({ type: "restart_mcp" }, () => {
    e.target.textContent = "⟳ Restart Roblox server";
    setTimeout(refresh, 600);
  });
});
document.getElementById("settings").addEventListener("click", () => {
  // Open the in-page options on a supported AI tab, or open ChatGPT if none is open.
  chrome.tabs.query({}, (tabs) => {
    const active = tabs.find((t) => t.active && t.url && SUPPORTED_HOSTS.some((h) => t.url.includes(h)));
    const anySupported = active || tabs.find((t) => t.url && SUPPORTED_HOSTS.some((h) => t.url.includes(h)));
    if (anySupported) {
      chrome.tabs.sendMessage(anySupported.id, { type: "zt-open-menu" });
      chrome.tabs.update(anySupported.id, { active: true });
    } else {
      chrome.tabs.create({ url: DEFAULT_AI_URL });
    }
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "zt-status") render(msg);
});
refresh();
refreshAgent();
setInterval(() => { refresh(); refreshAgent(); }, 2000);
