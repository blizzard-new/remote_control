import {
  EDGES,
  FRAME_RATES,
  videoScale,
  SINGLE_IMAGE,
  MAX_IMAGE,
  ImageAssembly,
  sameImage,
  jpegReference,
  restartRows,
  rowPatch,
  restoreRowPatch,
} from "./video.mjs";
import {
  HostChannels,
  findPin,
  resumeOffers,
  resumeAnswer,
} from "./pairing.mjs";
import { loginConsole, lockedDesktop } from "./login.mjs";
import { devices } from "./devices.mjs";
import { checkPresence, PresenceMonitor } from "./presence.mjs";
import { attachInput, bindRemoteEditor, paceInput, tapKey } from "./input.mjs";
import { DEFAULT_RELAY, Relay, parseInvite } from "./relay.mjs";
import { floatingTools } from "./viewer-tools.mjs";
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.hash.slice(1));
const suppliedToken = params.get("host");
const reload = performance.getEntriesByType("navigation")[0]?.type === "reload";
const token =
  suppliedToken || (reload && sessionStorage.getItem("rc-host-token"));
if (suppliedToken) {
  sessionStorage.setItem("rc-host-token", suppliedToken);
  sessionStorage.setItem("rc-managed-host", params.get("managed") || "");
  sessionStorage.setItem("rc-virtual-host-active", params.get("viewerOnly") || "");
}
const virtualHostActive = token && sessionStorage.getItem("rc-virtual-host-active") === "1";
const managedHost = token && sessionStorage.getItem("rc-managed-host") === "1";
if (location.hash) history.replaceState(null, "", location.pathname);
$("hostbox").hidden = !token;
if (token) $("lan").href = "/#host=" + encodeURIComponent(token);
$("relay").value = localStorage.getItem("rc-relay") || DEFAULT_RELAY;
const canvas = $("picture"),
  ctx = canvas.getContext("2d"),
  directVideo = $("direct-video");
const closeTools = floatingTools($("viewer-tools-space"), $("viewer-tools-toggle"), $("viewer-tools"));
let hostSession = null;
let viewerSession = null;
let hostRetry = null;
let hostFailures = 0;
function current(s) {
  return s === (s.host ? hostSession : viewerSession);
}
const genericName = (name) =>
  ["我的電腦", "我的 Mac", "已配對裝置"].includes(name);
const platforms = new Map([
  ["Android", "Android"],
  ["Darwin", "macOS"],
  ["Windows", "Windows"],
  ["Linux", "Linux"],
  ["browser", "瀏覽器"],
]);
let platform = window.PhoneDevices ? "Android" : "browser";
let defaultName = window.PhoneDevices?.name() || "未命名的瀏覽器";
const previousName = localStorage.getItem("rc-name");
const customName =
  localStorage.getItem("rc-custom-name") ||
  (genericName(previousName) ? "" : previousName);
$("name").value = customName || defaultName;
window.PhoneDevices?.setDisplayName?.(customName || "");
const identityReady = (async () => {
  if (!token || window.PhoneDevices) return;
  try {
    const info = await devices(token, "self");
    if (!info?.name || !platforms.has(info.platform)) return;
    if (!localStorage.getItem("rc-relay") && info.relay) $("relay").value = info.relay;
    if ($("name").value === defaultName && !customName)
      $("name").value = info.name;
    defaultName = info.name;
    platform = info.platform;
    $("windows-startup").hidden = platform !== "Windows";
    if (platform === "Windows" && page === "settings") checkStartup();
    $("windows-display").hidden = platform !== "Windows";
    $("ubuntu-display").hidden = platform !== "Linux";
    renderDevices();
    if (page === "settings" && platform === "Darwin") macPermissions("check");
  } catch {
    // A browser session can still connect using its own display name.
  }
})();
let messageFor = null;
let contactsLoaded = false;
let listError = false;
let listRequest = 0;
let contacts = [],
  selected = null,
  page = "devices",
  requestViewOnly = false;
let phoneState = { peers: [], lan: 0, listening: false };
const presenceLabels = {
  online: "在線", offline: "離線", connected: "已連線", checking: "確認中", unknown: "無法確認",
};
const rowBadges = new Map();
const hostOptions = new Map();
const presence = new PresenceMonitor(renderPresence);
function updatePresence(refresh = false) {
  const active = new Set(phoneState.peers.map(p => p.listen));
  for (const peer of hostSession?.peers.values() || [])
    if (peer.approved && peer.pair) active.add(peer.pair.listen);
  if (viewerSession?.wasApproved && viewerSession.pair) active.add(viewerSession.pair.listen);
  const visible = !document.hidden && (!viewerSession ||
    (viewerSession.wasApproved && !$("viewer-tools").hidden));
  presence.sync(contacts, active, visible, navigator.onLine !== false, refresh);
}

function setBadge(badge, state) {
  if (badge.dataset.state === state) return;
  badge.dataset.state = state;
  badge.textContent = presenceLabels[state];
}

function renderPresence(busy) {
  let online = 0, checking = 0, unknown = 0;
  for (const pair of contacts) {
    const state = presence.state(pair);
    if (state === "online" || state === "connected") online++;
    if (state === "checking") checking++;
    if (state === "unknown") unknown++;
    const badge = rowBadges.get(pair.listen);
    if (badge) setBadge(badge, state);
    const option = hostOptions.get(pair.listen);
    if (option) {
      const label = displayName(pair) + " · " + (platforms.get(pair.platform) || "電腦") +
        " · " + presenceLabels[state];
      if (option.text !== label) option.text = label;
    }
  }
  $("presence-controls").hidden = !contacts.length;
  $("online-count").textContent = online ? online + " 台在線"
    : checking ? "確認中" : unknown ? "未確認" : "0 台在線";
  if (busy !== undefined) $("refresh-presence").disabled = busy;
  $("detail-presence").hidden = !selected;
  $("presence-hint").hidden = !selected;
  if (!selected) return;
  const state = presence.state(selected);
  setBadge($("detail-presence"), state);
  $("presence-hint").textContent = {
    connected: "這台裝置目前與本機連線中。",
    online: selected.platform === "Android" ? "手機已在線，分享畫面時仍需在手機上確認。" : "對方的 Uniway Remote 已回應。",
    offline: selected.platform === "Android" ? "手機尚未開放連線，請在對方裝置開啟「我的手機連線碼」。" :
      "目前找不到這台主機，請確認電腦已喚醒且 Uniway Remote 正在待命。",
    unknown: "暫時無法確認狀態，請檢查網路或配對服務後再試。",
    checking: "正在確認對方是否在線…",
  }[state];
}

$("refresh-presence").onclick = () => updatePresence(true);
document.addEventListener("visibilitychange", () => updatePresence());
window.addEventListener("online", () => updatePresence(true));
window.addEventListener("offline", () => updatePresence());
window.addEventListener("pageshow", () => updatePresence());
new MutationObserver(() => updatePresence()).observe($("viewer-tools"), {
  attributes: true, attributeFilter: ["hidden"],
});

function go(destination, showDetail = true) {
  $("lock-service-secret").value = "";
  page = destination;
  document.body.dataset.page = destination;
  document.body.classList.toggle("show-detail", showDetail);
  for (const node of document.querySelectorAll("nav button"))
    if (node.dataset.page === page) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  $("detail-panel").hidden = page !== "devices";
  $("connect-panel").hidden = page !== "connect";
  $("settings-panel").hidden = page !== "settings";
  if (page === "settings" && token && platform === "Darwin")
    macPermissions("check");
  if (page === "settings" && token && platform === "Windows") checkStartup();
  if (page === "connect" && matchMedia("(pointer:fine)").matches)
    $("code").focus();
}
function legacyPair(pair) {
  return !pair.platform && genericName(pair.name);
}
function displayName(pair) {
  if (!legacyPair(pair)) return pair.name;
  const keys = contacts
    .filter(legacyPair)
    .map((c) => c.listen)
    .sort();
  return "未命名的配對紀錄 " + (keys.indexOf(pair.listen) + 1);
}
function deviceRow(pair) {
  const row = document.createElement("button");
  row.className = "device-row";
  row.setAttribute("aria-pressed", String(pair.listen === selected?.listen));
  const icon = document.createElement("i"),
    label = document.createElement("span"),
    name = document.createElement("strong"),
    access = document.createElement("small");
  icon.dataset.i =
    pair.platform === "Android"
      ? "phone"
      : ["Windows", "Darwin", "Linux"].includes(pair.platform)
        ? "display"
        : "link-45deg";
  name.textContent = displayName(pair);
  access.textContent = grantName(pair);
  row.onclick = () => {
    selected = pair;
    renderDevices();
    go("devices");
  };
  label.append(name, access);
  const badge = document.createElement("span");
  badge.className = "presence";
  rowBadges.set(pair.listen, badge);
  row.append(icon, label, badge);
  return row;
}
function grantName(pair) {
  return pair.grant === "control"
    ? "已信任 · 可控制本機"
    : pair.grant === "view"
      ? "已信任 · 可觀看本機"
      : "已配對裝置";
}
function renderDevices() {
  if (selected)
    selected = contacts.find((c) => c.listen === selected.listen) || null;
  const query = $("search").value.trim().toLowerCase(),
    name = $("name").value || defaultName;
  $("self-name").textContent = name;
  $("message").hidden = messageFor !== (selected?.listen || null);
  $("self").setAttribute("aria-pressed", String(!selected));
  $("self").hidden = !!query && !name.toLowerCase().includes(query);
  $("self").querySelector("i").dataset.i = window.PhoneDevices
    ? "phone"
    : "pc-display";
  const saved = contacts.filter((c) => !legacyPair(c));
  const matches = (c) =>
    (displayName(c) + " " + c.name).toLowerCase().includes(query);
  const found = saved.filter(matches);
  const legacy = contacts.filter((c) => legacyPair(c) && matches(c));
  $("device-count").textContent = contactsLoaded
    ? String(contacts.length)
    : "…";
  rowBadges.clear();
  $("remembered").replaceChildren(...found.map(deviceRow));
  $("legacy").hidden = !legacy.length;
  $("legacy-count").textContent = String(legacy.length);
  $("legacy-list").replaceChildren(...legacy.map(deviceRow));
  $("list-empty").hidden = !!(found.length || legacy.length);
  $("list-empty").textContent = !contactsLoaded
    ? listError
      ? "無法讀取配對紀錄。"
      : "正在讀取配對紀錄…"
    : query
      ? "找不到符合的配對紀錄。"
      : "尚無配對紀錄。";
  $("device-title").textContent = selected ? displayName(selected) : name;
  $("detail-type").textContent = selected ? "已配對裝置" : "本機裝置";
  $("device-subtitle").textContent = selected
    ? grantName(selected) + " · " + new URL(selected.address).hostname
    : platforms.get(platform) + " · 本機裝置";
  $("hostbox").hidden = !!selected || !token || viewerSession || virtualHostActive;
  $("phone-share").hidden = !window.PhoneDevices || !!selected;
  $("action-connect").querySelector("span").textContent =
    selected?.platform === "Android" ? "操作手機"
      : !selected && platform === "Linux" ? "控制其他裝置" : "遠端控制";
  $("action-view").querySelector("span").textContent =
    selected?.platform === "Android" ? "觀看手機畫面"
      : !selected && platform === "Linux" ? "觀看其他裝置" : "觀看模式";
  $("forget").hidden = !selected;
  $("advanced-login").hidden = selected?.platform !== "Windows";
  $("action-boot").hidden = !["Windows", "Linux", "Darwin"].includes(selected?.platform);
  $("action-boot").querySelector("span").textContent =
    selected?.platform === "Windows" ? (selected.console ? "登入閘道" : "連線與解鎖") : "等候開機";
  hostChoices();
}
function hostChoices() {
  hostOptions.clear();
  const menu = $("switch-host");
  const s = viewerSession;
  const others = contacts.filter((pair) => !legacyPair(pair) &&
    !(s?.pair?.listen === pair.listen && s.address === pair.address));
  menu.hidden = !s?.wasApproved || !others.length;
  if (!menu.hidden) menu.replaceChildren(new Option("切換主機", ""), ...others.map((pair, i) => {
    const option = new Option("", String(i));
    hostOptions.set(pair.listen, option);
    return option;
  }));
  renderPresence();
  if (menu.hidden) return;
  menu.onchange = () => {
    const next = others[menu.selectedIndex - 1];
    if (!next || !current(s)) return;
    selected = next;
    closeSession(s, "");
    joinDevice(next, s.viewOnly);
  };
}

async function refreshDevices(action, item) {
  const requestId = ++listRequest;
  let loaded;
  try {
    loaded = await devices(token, action, item);
    if (!Array.isArray(loaded)) throw Error("無法存取配對紀錄。");
  } catch (err) {
    listError = true;
    renderDevices();
    throw err;
  }
  if (requestId !== listRequest) return;
  contactsLoaded = true;
  listError = false;
  contacts = loaded;
  renderDevices();
  renderConnections();
}
$("self").onclick = () => {
  selected = null;
  renderDevices();
  go("devices");
};
$("search").oninput = () => {
  renderDevices();
  go("devices", false);
};
$("name").onchange = () => {
  const value = $("name").value.trim();
  localStorage.setItem("rc-custom-name", value);
  localStorage.removeItem("rc-name");
  window.PhoneDevices?.setDisplayName?.(value);
  $("name").value = value || defaultName;
  renderDevices();
};
for (const button of document.querySelectorAll("nav button"))
  button.onclick = () => {
    if (button.dataset.page === "connect") requestViewOnly = false;
    go(button.dataset.page, button.dataset.page !== "devices");
  };
$("back-list").onclick = () => go("devices", false);
$("add").onclick = () => {
  requestViewOnly = false;
  $("code").value = "";
  go("connect");
};
$("action-connect").onclick = () =>
  selected ? joinDevice(selected) : ((requestViewOnly = false), go("connect"));
$("action-view").onclick = () =>
  selected
    ? joinDevice(selected, true)
    : ((requestViewOnly = true), go("connect"));
$("action-settings").onclick = () => go("settings");
$("action-boot").onclick = () => {
  if (!selected || viewerSession) return;
  if (selected.platform !== "Windows") return waitForBoot(selected);
  if (selected.console) return openLogin(selected);
  joinDevice(selected);
};
$("private-login").onclick = () => {
  if (selected?.platform === "Windows" && !viewerSession) openLogin(selected);
};

let lockAuthorized = new Set();
let lockReady = false;
function lockPermission() {
  const pair = contacts.find(c => c.listen === $("lock-device").value && c.grant === "control");
  const authorized = pair && lockAuthorized.has(pair.listen);
  $("lock-service-secret").value = "";
  $("lock-enable").hidden = !pair || !!authorized || !lockReady;
  $("lock-disable").hidden = !authorized;
  return pair;
}
$("lock-device").onchange = () => {
  lockPermission();
  $("lock-result").textContent = "";
};
$("startup-check").onclick = () => checkStartup();
async function checkStartup() {
  const button = $("startup-check"), status = $("startup-status");
  if (button.disabled || platform !== "Windows" || !token) return;
  button.disabled = true;
  status.textContent = "正在檢查這台電腦…";
  $("lock-setup").hidden = $("lock-permissions").hidden = true;
  $("lock-service-secret").value = "";
  try {
    const response = await fetch("/api/startup/status", {
      method: "POST", headers: { "X-Host-Token": token },
    });
    if (!response.ok) throw Error();
    const { signIn, loginService, authorized, localOnly } = await response.json();
    lockAuthorized = new Set(authorized || []);
    lockReady = localOnly === true;
    const choices = contacts.filter(c => c.grant === "control");
    const selector = $("lock-device"), before = selector.value;
    selector.replaceChildren(new Option(choices.length ? "請選擇已信任的裝置" : "尚無可控制本機的裝置", ""),
      ...choices.map(c => new Option(displayName(c) + (lockAuthorized.has(c.listen) ? "　已允許解鎖" : ""), c.listen)));
    if (choices.some(c => c.listen === before)) selector.value = before;
    $("lock-setup").hidden = loginService !== "missing";
    $("lock-permissions").hidden = !lockReady && !lockAuthorized.size;
    lockPermission();
    const pre = lockReady ? "本機顯示元件已就緒。" : ({
      running: "請在 TightVNC 服務設定中開啟 Allow loopback connections、Allow only loopback connections，關閉 Web 存取，再重新檢查。",
      manual: "請將 TightVNC 服務設為自動啟動。",
      stopped: "請先啟動 TightVNC 服務。",
      missing: "尚未安裝鎖定畫面元件。",
    }[loginService] || "無法確認本機顯示元件。");
    const post = {
      registered: "登入後 Uniway 會自動待命。",
      disabled: "請在 Windows「設定 → 應用程式 → 啟動」開啟 Uniway Remote。",
      missing: "請從開始功能表開啟一次安裝版。",
      development: "請使用 Windows 安裝版以自動待命。",
    }[signIn] || "無法確認 Uniway 啟動設定。";
    status.textContent = pre + "\n" + post;
  } catch {
    status.textContent = "無法檢查這台電腦的啟動設定。";
  } finally {
    button.disabled = false;
  }
}

async function configureLock(action, event) {
  event.preventDefault();
  if (!event.isTrusted || platform !== "Windows" || !token) return;
  const result = $("lock-result"), field = $("lock-service-secret");
  const pair = contacts.find(c => c.listen === $("lock-device").value && c.grant === "control");
  const body = JSON.stringify({action, pair, secret: action === "enable" ? field.value : undefined});
  field.value = "";
  const controls = $("windows-startup").querySelectorAll("button, input, select");
  controls.forEach(c => c.disabled = true);
  result.textContent = action === "install" ? "正在驗證安裝檔，請在電腦上完成安裝精靈。" : "正在確認設定…";
  try {
    const response = await fetch("/api/startup/lock", {
      method: "POST", headers: {"X-Host-Token": token, "Content-Type": "application/json"}, body,
    });
    if (!response.ok) throw Error([400, 409].includes(response.status) ? await response.text() : "無法完成設定。");
    result.textContent = {
      install: "安裝完成。請選擇允許解鎖的裝置。",
      enable: "已允許「" + pair?.name + "」。按 Win＋L，再從該裝置選「遠端控制」測試。",
      disable: "已取消解鎖權限並移除此裝置的元件密碼。",
    }[action];
  } catch (err) {
    result.textContent = err.message;
  } finally {
    controls.forEach(c => c.disabled = false);
    await checkStartup();
  }
}
$("lock-install").onclick = e => configureLock("install", e);
$("lock-disable").onclick = e => configureLock("disable", e);
$("lock-enable").onsubmit = e => configureLock("enable", e);

$("install-display").onclick = async () => {
  if (platform !== "Windows" || !token) return;
  const button = $("install-display"), status = $("display-setup-status");
  button.disabled = true;
  status.textContent = "正在下載並核對驅動程式工具…";
  try {
    const response = await fetch("/api/virtual-display/setup", {
      method: "POST", headers: {"X-Host-Token": token},
    });
    if (!response.ok) throw Error("無法開啟工具，請檢查網路後再試。");
    status.textContent = "請在 VDD Control 選 Install，完成 Windows 的管理員確認。";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

let readingMacPermissions = false;
async function macPermissions(action) {
  if (readingMacPermissions || platform !== "Darwin" || !token) return;
  if (
    action === "relaunch" &&
    (viewerSession || hostSession?.peers.size) &&
    !confirm("重新開啟 RemoteControl 會結束這個程式目前的連線。現在重新開啟？")
  )
    return;
  readingMacPermissions = true;
  $("mac-permissions").hidden = false;
  try {
    const response = await fetch("/api/mac-permissions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Host-Token": token },
      body: JSON.stringify({ action }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok)
      throw Error(
        result.error ||
          "無法讀取目前程序的權限，請使用從「應用程式」開啟的新版 RemoteControl 分頁。",
      );
    if (result.relaunching) {
      $("mac-access").textContent =
        "已要求重新開啟。請使用新開啟的 RemoteControl 分頁。";
      return;
    }
    $("mac-app-path").textContent = "目前執行　" + result.application;
    const status = (allowed) => (allowed ? "已允許" : "尚未取得");
    $("mac-access").textContent =
      "輔助使用 " +
      status(result.accessibility) +
      "　鍵鼠事件 " +
      status(result.postEvents) +
      "　螢幕錄製預檢 " +
      status(result.screen);
    $("mac-request").hidden = result.postEvents || result.accessibility;
    $("mac-relaunch").hidden = !result.relaunch;
    if (hostSession?.local?.readyState === 1)
      hostSession.local.send(JSON.stringify({ type: "capabilities" }));
  } catch (error) {
    $("mac-access").textContent = error.message;
  } finally {
    readingMacPermissions = false;
  }
}
$("mac-check").onclick = () => macPermissions("check");
$("mac-request").onclick = () => macPermissions("request");
$("mac-relaunch").onclick = () => macPermissions("relaunch");
$("phone-share").onclick = () => window.PhoneDevices?.openHost();
$("phone-code").hidden = !window.PhoneDevices;
$("phone-code").onclick = $("phone-share").onclick;
$("forget").onclick = async () => {
  const pair = selected;
  if (
    !pair ||
    !confirm("解除與「" + displayName(pair) + "」的配對並結束連線？")
  )
    return;
  try {
    await refreshDevices("forget", pair);
    if (hostSession) {
      const s = hostSession;
      await Promise.all([...s.peers.values()].filter(p => p.pair?.listen === pair.listen)
        .map(p => endHostPeer(s, p)));
      s.relay?.forget(pair.listen);
    }
  } catch (err) {
    say(err.message);
  }
};
$("lan").hidden = !token;
renderDevices();
go("devices", false);
refreshDevices().catch((err) => say(err.message));
const decoder = new TextDecoder();
function say(value) {
  messageFor = selected?.listen || null;
  $("message").hidden = false;
  $("message").textContent = value;
}
function viewerNote(s, message) {
  if (s !== viewerSession) return;
  $("joining-note").textContent = message;
  say(message);
}
function linuxCaptureGuide(reason) {
  if (reason === "wayland")
    return "這台 Linux 電腦目前使用 Wayland，無法分享整個畫面或接受遠端操作。請在電腦登出，改用 X11（Xorg）登入後，重新開啟 Uniway Remote。";
  if (reason === "no-x11-display")
    return "這台 Linux 電腦的 Uniway Remote 沒有連到 X11 桌面。請在電腦登入 X11（Xorg），再從應用程式選單重新開啟 Uniway Remote。";
  return "";
}
function showHostCaptureStatus(s) {
  const note = $("host-capture-note");
  const message = linuxCaptureGuide(s.cap?.captureBlocked);
  if (note.textContent !== message) note.textContent = message;
  note.hidden = !message;
}
function closeSession(s, message) {
  if (!current(s)) return;
  if (s.host) {
    hostSession = null;
    $("stop").hidden = $("invitation").hidden = true;
    $("start").hidden = false;
    $("invite").value = "";
    $("devices").replaceChildren();
    if (managedHost && !s.stopped) {
      const delay = Math.min(30000, 1000 * 2 ** Math.min(hostFailures++, 5));
      hostRetry = setTimeout(standby, delay);
    }
  } else {
    closeTools();
    $("boot-options").hidden = true;
    $("boot-recover").hidden = true;
    $("boot-login").hidden = true;
    restoreViewerWindow();
    keyboard(false);
    $("paste-dialog").close();
    $("paste-button").hidden = $("copy-button").hidden = $("save-copy").hidden = true;
    resetRemoteCopy(s);
    stopControllerClipboardSync(s);
    if (directVideo) {
      directVideo.hidden = true;
      directVideo.srcObject = null;
    }
    viewerSession = null;
    mobileView(false);
    $("keyboard-button").hidden =
      $("joining").hidden =
      $("stage").hidden =
      $("leave").hidden =
        true;
    $("joinbox").hidden = false;
    $("connect").disabled = false;
    $("ask-control").hidden =
      $("switch-display").hidden =
      $("view-mode").hidden =
      $("share-request").hidden =
        true;
    $("view-scale").value = "fit";
    updateViewScale();
    $("stats").textContent = "正在接收畫面";
    $("resolution-note").hidden = true;
    $("video-menu").open = false;
    $("screenshot-menu").open = false;
    $("screenshot-menu").hidden = $("screenshot-status").hidden = true;
    window.ViewerScreen?.setScreenshotEnabled?.(false);
    clearTimeout(s.screenshotTimer);
    clearTimeout(s.screenshotStatusTimer);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    clearTimeout(s.mediaTimer);
    clearInterval(s.statsTimer);
    s.inputPacer?.cancel();
    s.detach?.();
  }
  s.abort.abort();
  clearInterval(s.screenPoll);
  clearTimeout(s.lockPoll);
  s.relay?.close();
  s.local?.close();
  s.stream?.getTracks().forEach((t) => t.stop());
  for (const p of s.peers.values()) {
    p.row?.remove();
    clearTimeout(p.avcTimer);
    p.ws?.close();
    p.dc?.close();
    p.pc?.close();
    clearTimeout(p.timeout);
    clearTimeout(p.retryApproval);
    p.video?.pause();
    if (p.decoder && p.decoder.state !== "closed") p.decoder.close();
    if (p.avcEncoder && p.avcEncoder.state !== "closed") p.avcEncoder.close();
  }
  clearTimeout(s.deadline);
  clearTimeout(s.retryTimer);
  clearTimeout(s.settleTimer);
  clearInterval(s.frames);
  clearInterval(s.captureTimer);
  clearInterval(s.permissionTimer);
  $("pair-again").hidden = true;
  renderConnections();
  renderDevices();
  placeHostRequests();
  say(message);
}
function begin(host) {
  const s = { host, peers: new Map(), abort: new AbortController() };
  if (host) {
    hostSession = s;
    $("start").hidden = true;
    $("stop").hidden = false;
  } else {
    viewerSession = s;
    s.iceServers = hostSession?.iceServers;
    $("joining").hidden = false;
    $("joining-title").textContent = "正在連接對方裝置";
    $("joining-note").textContent = "正在連接配對服務…";
    $("join-watch").hidden = true;
    $("cancel").focus({ preventScroll: true });
    $("connect").disabled = true;
  }
  renderConnections();
  placeHostRequests();
  $("pair-again").hidden = true;
  s.deadline = setTimeout(
    () => {
      if (!recoverViewer(s)) closeSession(s, "配對服務未回應。請確認兩台裝置的服務網址，然後重試。");
    },
    100000,
  );
  return s;
}
function safeText(value, len = 60) {
  return typeof value === "string" ? value.slice(0, len) : "";
}
function renderConnections() {
  const rows = [];
  for (const session of [hostSession, viewerSession]) {
    for (const p of session?.peers.values() || []) {
      if (p.approved) rows.push({ ...p, incoming: session.host });
    }
  }
  for (const p of phoneState.peers) rows.push({ ...p, incoming: true });
  const lan = Math.max(0, phoneState.lan);
  const attended = !!lan || rows.some(p => p.incoming);
  if (attended) $("lock-service-secret").value = "";
  $("lock-service-secret").readOnly = attended;
  const count = rows.length + lan;
  const list = rows.map((p) => {
    const row = document.createElement("p");
    const name = genericName(p.name) || !p.name ? "對方裝置" : p.name;
    const operation = p.incoming
      ? p.control
        ? "正在操作本機"
        : "正在觀看本機"
      : p.control
        ? "正在操作對方"
        : "正在觀看對方";
    row.textContent = name + " · " + operation;
    if (p.incoming && p.platform === "Android") {
      const pair = contacts.find(
        (c) =>
          c.listen === p.pair?.listen && c.address === hostSession?.address,
      );
      if (pair) {
        const control = document.createElement("button");
        control.textContent = "操作手機";
        control.onclick = () => joinDevice(pair);
        row.append(control);
      }
    }
    return row;
  });
  if (lan) {
    const row = document.createElement("p");
    row.textContent = "區網觀看連線 · " + lan;
    list.push(row);
  }
  $("connected-list").replaceChildren(...list);
  $("connected-count").textContent = String(count);
  $("status").dataset.connected = String(count > 0);
  $("status").textContent = count
    ? (rows.some((p) => p.incoming && p.control) ? "遠端操作中" : "已連線") +
      " · " +
      count
    : viewerSession
      ? "正在連線"
      : hostSession?.ready || phoneState.listening
        ? "等候連線"
        : hostSession
          ? "正在連線"
          : "未連線";
  updatePresence();
}
function syncPhone() {
  if (!window.PhoneDevices?.sessionState) return;
  const next = JSON.parse(window.PhoneDevices.sessionState());
  if (JSON.stringify(phoneState) === JSON.stringify(next)) return;
  phoneState = next;
  renderConnections();
}
window.openDeviceList = () => {
  if (viewerSession) return;
  selected = null;
  renderDevices();
  go("devices", false);
};
window.refreshDashboard = () => {
  syncPhone();
  refreshDevices().catch((err) => say(err.message));
};
if (window.PhoneDevices) {
  syncPhone();
  setInterval(() => {
    if (!document.hidden) syncPhone();
  }, 1000);
}
function recoverViewer(s) {
  if (!current(s) || s.host || !s.resumeNetwork) return false;
  const pair = contacts.find(c => c.listen === s.pair?.listen && c.address === s.address);
  if (!pair) return false;
  const attempts = (s.networkAttempts || 0) + 1;
  const delay = Math.min(30000, 1000 * 2 ** Math.min(5, attempts - 1));
  const mode = s.resumeViewOnly ?? s.viewOnly;
  closeSession(s, "");
  const next = begin(false);
  next.resumeNetwork = true;
  next.viewOnly = mode;
  next.pair = { ...pair, saved: true };
  next.address = pair.address;
  next.invite = pair.dial;
  next.networkAttempts = attempts;
  $("boot-recover").hidden = mode || pair.platform !== "Windows" || !pair.console;
  $("joining-title").textContent = "重新連接「" + displayName(pair) + "」";
  viewerNote(next, "連線已中斷，將在 " + Math.ceil(delay / 1000) + " 秒後重試。可按取消回到裝置列表。");
  next.retryTimer = setTimeout(() => {
    if (current(next)) connectRelay(next).catch(() => recoverViewer(next));
  }, delay);
  return true;
}

function peerLeft(s, id) {
  const p = s.peers.get(id);
  if (!p) return;
  s.peers.delete(id);
  p.ws?.close();
  clearTimeout(p.retryApproval);
  clearTimeout(p.avcTimer);
  renderConnections();
  if (s.host)
    for (const waiting of s.peers.values())
      if (waiting.row && !waiting.approved && !waiting.claiming)
        renderRequest(s, waiting);
  if (s.host && ![...s.peers.values()].some((v) => v.approved)) {
    s.reading = false;
    s.hasFrame = false;
    s.desktopLocked = false;
    clearTimeout(s.lockPoll);
    if (s.source) s.source.width = 2;
  }
  p.dc?.close();
  p.pc?.close();
  p.video?.pause();
  if (p.decoder && p.decoder.state !== "closed") p.decoder.close();
  if (p.avcEncoder && p.avcEncoder.state !== "closed") p.avcEncoder.close();
  clearTimeout(p.timeout);
  p.row?.remove();
  placeHostRequests();
  if (current(s) && !s.host && !recoverViewer(s)) closeSession(s, "分享已結束。");
}
async function connectRelay(s) {
  const address =
    s.address || new URL($("relay").value.trim()).href.replace(/\/+$/, "");
  s.address = address;
  let transport;
  const events = {
    reconnecting() {
      if (!current(s)) return;
      s.ready = false;
      $("invitation").hidden = true;
      $("invite").value = "";
      renderConnections();
      say(managedHost ? "正在重新連接配對服務…" : "正在重新連接配對服務，請保持這個分頁開啟。");
    },
    ready(code) {
      if (!current(s)) return;
      clearTimeout(s.deadline);
      hostFailures = 0;
      s.ready = true;
      renderConnections();
      $("invitation").hidden = false;
      $("invite").value = code;
      say(managedHost
        ? "關閉視窗後會繼續待命。新裝置可輸入四碼，已配對裝置可直接重連。"
        : "請保持此分頁開啟。新裝置可輸入四碼，已配對裝置可直接重連。");
    },
    paired(id, pair) {
      if (!current(s)) return;
      const p = { id, approved: false, pair };
      s.peers.set(id, p);
      p.timeout = setTimeout(() => s.relay.drop(id), 120000);
      if (!s.host) {
        clearTimeout(s.deadline);
        s.relay.json(id, {
          t: "request",
          viewOnly: !!s.viewOnly,
          monitorControls: true,
          lockDisplay: !!s.pair?.saved && !s.viewOnly,
          avc: false,
          desktopAvc: typeof VideoDecoder === "function" && typeof EncodedVideoChunk === "function",
          frameParts: true,
          jpegRows: true,
          jpegWindow: true,
          rollingRows: true,
          screenRequest: !!window.PhoneDevices,
          ...(s.resume?.length ? { resume: s.resume.map((r) => r.offer) } : {}),
          ...profile(null, 60),
          nativeDetail: true,
          name: $("name").value.trim() || defaultName,
          platform,
        });
        viewerNote(
          s,
          s.pair?.check
            ? "請與分享端核對 " + s.pair.check + "，並等候同意。"
            : "已向對方送出連線請求。",
        );
      }
    },
    left(id) {
      peerLeft(s, id);
    },
    unavailable() {
      if (!current(s) || s.relay !== transport) return;
      if (recoverViewer(s)) return;
      if (s.pair?.saved) {
        if (!s.viewOnly && !s.askedPhone && !s.bootRetry &&
            ["Windows", "Linux", "Darwin"].includes(s.pair.platform)) {
          closeSession(s, "");
          return waitForBoot(s.pair);
        }
        const delays = [1500, 3000, 6000, 10000];
        const attempt = s.attempt || 0;
        if (
          attempt < delays.length ||
          (s.askedPhone && Date.now() < s.waitUntil)
        ) {
          s.attempt = attempt + 1;
          s.relay = null;
          transport.close();
          viewerNote(
            s,
            s.askedPhone
              ? "正在等候手機開放分享。請在手機點邀請上的按鈕，或在裝置列表點「我的手機連線碼」並開放整個螢幕連線。"
              : s.pair.platform === "Android"
                ? "正在尋找手機。請在手機開啟「我的手機連線碼」並開放整個螢幕連線。"
                : "正在等候已配對裝置恢復連線…",
          );
          s.retryTimer = setTimeout(
            () => {
              if (current(s))
                connectRelay(s).catch((err) => closeSession(s, err.message));
            },
            delays[Math.min(attempt, delays.length - 1)],
          );
          return;
        }
        closeSession(
          s,
          s.pair.platform === "Android"
            ? "手機尚未開放分享。請在手機點「我的手機連線碼」→「開放整個螢幕連線」，再從裝置列表連線。"
            : "配對服務找不到這台裝置。請確認對方電腦已喚醒並登入，且 Uniway Remote 正在待命。若對方已重新安裝，可使用目前顯示的四碼配對。",
        );
        $("pair-again").hidden = false;
      } else
        closeSession(s, "找不到這次分享，請使用對方目前顯示的四碼重新連線。");
    },
    closed() {
      if (s.relay === transport && !recoverViewer(s))
        closeSession(s, "與配對服務的網路連線已結束。請確認網路後再試。");
    },
    async packet(id, type, data) {
      if (!current(s)) return;
      const p = s.peers.get(id);
      if (!p) return;
      if (type === 8) {
        if (!s.host && s.desktopLocked && p.approved && p.control && s.resumeNetwork &&
            s.pair?.saved && p.platform === "Windows" && data.length > 32 && data.length <= 230032)
          await s.paintLock?.(data);
        return;
      }
      if (type === 3 && !s.host && p.approved && !p.noAVC) {
        if (!p.direct && !p.waitingScreen) receiveVideo(s, p, data);
        return;
      }
      if (type === 7 && !s.host && p.approved && data.length > 4 && data.length <= SINGLE_IMAGE + 4) {
        const serial = new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
        if (!serial) return;
        data = data.subarray(4);
        p.receivedBase = { serial, image: data };
        s.relay.json(id, { t: "image-received", serial });
        type = 2;
      }
      if (type === 4 && !s.host && p.approved) {
        p.assembly ??= new ImageAssembly();
        const frame = p.assembly.accept(data);
        if (!frame) return;
        s.relay.json(id, { t: "image-received", serial: frame.serial });
        p.receivedBase = frame;
        data = frame.image;
        type = 2;
      }
      if (type === 6 && !s.host && p.approved && data.length > 4 && data.length <= SINGLE_IMAGE + 4) {
        const serial = new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
        const ack = () => s.relay.json(id, { t: "image-received", serial });
        if (p.direct || p.waitingScreen) return ack();
        const image = restoreRowPatch(p.receivedBase, data.subarray(4));
        if (image) {
          // Ordered relay delivery lets even a superseded paint serve as a reference.
          if (p.rollingRows) p.receivedBase = { serial, image };
          ack();
          receiveJpeg(s, p, image);
        } else {
          s.relay.json(id, { t: "need-full-image" });
          ack();
        }
        return;
      }
      if (type === 2) {
        p.assembly?.reset();
        if (!s.host && p.approved && !p.direct && !p.waitingScreen)
          receiveJpeg(s, p, data);
        return;
      }
      if (type !== 1 || data.length > 96000) return;
      const m = JSON.parse(decoder.decode(data));
      await handlePeerJson(s, p, m, { address, fromDirect: false });
    },
  };
  if (s.host) {
    s.relay = transport = new HostChannels(address, events);
    await refreshDevices();
    if (current(s)) await s.relay.start(contacts);
  } else {
    s.relay = transport = new Relay(address, false, s.invite, events);
    await s.relay.start();
  }
}
function sendControl(s, p, message) {
  if (!current(s) || !p || s.peers.get(p.id) !== p) return;
  if (p.dc?.readyState === "open" && p.dc.bufferedAmount < 128 * 1024) {
    try {
      p.dc.send(JSON.stringify(message));
      return;
    } catch {
      /* Fall back to the encrypted relay channel. */
    }
  }
  s.relay?.json(p.id, message);
}
async function handlePeerJson(s, p, m, { address = s.address, fromDirect = false } = {}) {
  const id = p.id;
  if (fromDirect && !p.approved) return;
      if (
        !s.host &&
        p.approved &&
        m.t === "ask-phone-screen" &&
        window.PhoneDevices &&
        !p.screenRequestShown
      ) {
        p.screenRequestShown = true;
        $("share-requester").textContent =
          "「" +
          p.name +
          (m.control === true
            ? "」要求操作這支手機。"
            : "」想觀看這支手機的畫面。");
        $("switch-share").textContent =
          m.control === true ? "開啟手機操作設定" : "切換為分享手機";
        $("share-request").hidden = false;
        return;
      }
      if (!s.host && !p.approved && m.t === "resume") {
        const match = s.resume?.find((r) => r.answer === m.proof);
        if (!match) return;
        const pair = contacts.find(
          (c) =>
            c.listen === match.pair.listen &&
            c.dial === match.pair.dial &&
            c.address === s.address,
        );
        if (!pair) return closeSession(s, "配對紀錄已變更，請重新連線。");
        closeSession(s, "");
        return joinDevice(pair, s.viewOnly);
      }
      if (
        !s.host &&
        p.control &&
        p.approved &&
        m.t === "keyboard" && !s.desktopLocked &&
        !s.switchingScreen && Number.isInteger(s.tap) && s.tap === m.serial
      ) {
        keyboard(m.editable === true);
        return;
      }
      if (!s.host && m.t === "session-ended") {
        s.resumeNetwork = false;
        return closeSession(s, "對方已結束這次連線。");
      }
      if (!s.host && !fromDirect && p.approved && m.t === "desktop-lock") {
        return viewerLock(s, p, m.locked === true, m.lockDisplay === true);
      }
      if (!s.host && !fromDirect && s.desktopLocked && p.approved && p.control && m.t === "lock-unavailable") {
        return lockUnavailable(s, p);
      }
      if (!s.host && m.t === "capture-error") {
        const linuxGuide = linuxCaptureGuide(m.reason);
        if (!p.approved && !linuxGuide) return;
        closeSession(
          s,
          linuxGuide || (m.platform === "Darwin" && m.reason === "permission"
            ? "macOS 回報螢幕擷取被拒絕。若「螢幕與系統錄音」已開，請在 Mac 的進階設定重新開啟 RemoteControl。"
            : "對方暫時無法擷取畫面。請確認對方螢幕已喚醒，再重新連線。"),
        );
        return;
      }
      if (!s.host && !p.approved && m.t === "control-pending") {
        $("join-watch").hidden =
          s.viewOnly ||
          !m.canView ||
          !["access", "busy", "unavailable"].includes(m.reason);
        viewerNote(
          s,
          m.reason === "busy"
            ? "另一台裝置正在操作。結束操作後，已信任的裝置可自動接上。"
            : m.reason === "projection"
              ? "手機已收到連線。請在手機開啟整個螢幕分享。"
              : m.reason === "access" && m.platform === "Darwin"
                ? "Mac 回報目前的 RemoteControl 程序尚無鍵鼠操作權限。若系統開關已開，請在 Mac 的進階設定查看實際執行路徑與權限。"
                : m.reason === "unavailable"
                  ? "對方目前無法傳送鍵鼠事件。可在對方檢查顯示器狀態，或先觀看畫面。"
                  : m.reason === "access" && m.platform === "Android"
                    ? "請在手機開啟「遠端桌面觸控操作」，並分享整個螢幕。"
                    : s.pair?.check
                      ? "請核對 " + s.pair.check + "，並在對方裝置允許操作。"
                      : "已送出操作請求，請在對方的主機分頁確認。",
        );
        return;
      }
      if (s.host) {
        if (!fromDirect && m.t === "request" && !p.requested) {
          p.requested = true;
          if (p.pair && !p.pair.saved && m.resume?.length) {
            const proof = await resumeAnswer(
              m.resume,
              contacts,
              s.address,
              p.pair.listen,
            );
            if (!current(s) || s.peers.get(id) !== p) return;
            if (proof) return s.relay.json(id, { t: "resume", proof });
          }
          p.profile = profile(m);
          p.nativeDetail = m.nativeDetail === true && m.frameParts === true;
          p.desktopAvc = m.desktopAvc === true;
          p.frameParts = m.frameParts === true;
          p.jpegRows = p.frameParts && m.jpegRows === true;
          p.jpegWindow = p.jpegRows && m.jpegWindow === true;
          p.rollingRows = p.jpegWindow && m.rollingRows === true;
          p.supportsScreens = m.monitorControls === true;
          p.lockDisplay = m.lockDisplay === true;
          p.viewOnly = m.viewOnly === true;
          p.platform = platforms.has(m.platform) ? m.platform : "";
          p.screenRequest =
            m.screenRequest === true && p.platform === "Android";
          return request(s, p, safeText(m.name, 48));
        }
        if (!fromDirect && m.t === "view-only" && p.localId && !p.approved && !p.claiming) {
          p.viewOnly = true;
          renderRequest(s, p);
          return;
        }
        if (!p.approved) return;
        if (m.t === "lock-input") {
          if (!fromDirect && lockGranted(s, p) && p.paused && s.desktopLocked && p.lockId &&
              p.lockId === m.generation && s.local.readyState === 1)
            s.local.send(JSON.stringify({type: "lock-input", id: p.localId,
              generation: p.lockId, event: m.event}));
          return;
        }
        if (m.t === "need-full-image" && (p.jpegRows || p.desktopAvc)) {
          p.jpegBase = null;
          p.lastImage = null;
          p.forceAvcKey = true;
          return;
        }
        if (m.t === "image-received")
          return s.relay.imageReceived(p.id, m.serial);
        if (m.t === "select-screen" && s.screens.some((screen) => screen.id === m.screen)) {
          selectHostScreen(s, p, m.screen);
          return;
        }
        if (m.t === "quality") {
          p.lastImage = null;
          p.profile = profile(m);
          if (m.avc === false) {
            p.noAVC = true;
            closeAvcEncoder(p);
          } else if (m.avc === true && p.desktopAvc) {
            p.noAVC = false;
          }
          if (detailStream(p)) closeAvcEncoder(p);
          p.forceAvcKey = true;
          tuneSender(s, p);
          return nextFrame(s);
        }
        if (m.t === "screenshot") {
          if (p.control && s.windowsScreenshots && s.hasFrame && !p.pendingScreen &&
              m.screen === p.screen && s.local.readyState === 1)
            s.local.send(JSON.stringify({ type: "screenshot", id: p.localId, mode: m.mode, screen: p.screen }));
          return;
        }
        if (
          m.t === "input" &&
          p.control &&
          s.hasFrame &&
          eligible(s) &&
          m.event &&
          !p.pendingScreen &&
          (!p.supportsScreens || !p.hasSwitched || m.screen === p.screen) &&
          s.local.readyState === 1
        ) {
          s.local.send(
            JSON.stringify({ type: "input", id: p.localId, event: m.event, screen: p.screen }),
          );
        } else if (!fromDirect && m.t === "answer" && p.pc) {
          await p.pc.setRemoteDescription(m.sdp);
          await flushIceCandidates(p);
          tuneSender(s, p);
        } else if (!fromDirect && m.t === "ice" && m.candidate) {
          await acceptIceCandidate(p, m.candidate);
        } else if (m.t === "direct") {
          p.direct = m.on === true;
          if (p.direct) closeAvcEncoder(p);
          else p.forceAvcKey = true;
        }
      } else if (!fromDirect && m.t === "approved" && !p.approved) {
        p.name = safeText(m.name) || s.pair?.name || "已配對裝置";
        p.platform = platforms.has(m.platform) ? m.platform : s.pair?.platform;
        $("joining").hidden = true;
        $("stage").hidden = false;
        $("leave").hidden = false;
        $("first-picture").hidden = false;
        $("first-picture").textContent =
          "已連到「" + p.name + "」，正在等候第一張畫面…";
        let saveWarning =
          s.pair && m.remembered === false ? "對方未能儲存這次授權。" : "";
        if (s.pair && m.remembered) {
          const { listen, dial } = s.pair;
          try {
            await refreshDevices(s.pair.saved ? "identify" : "save", {
              listen,
              dial,
              address,
              name: p.name,
              platform: platforms.has(m.platform)
                ? m.platform
                : s.pair.platform || "",
              grant: s.pair.grant || "",
            });
            const saved = contacts.find(
              (c) => c.listen === listen && c.address === address,
            );
            if (saved && hostSession?.address === address)
              hostSession.relay?.remember(saved);
          } catch (err) {
            saveWarning = "本機未能儲存配對，請檢查儲存空間與配對數量。";
          }
        }
        if (!current(s) || s.peers.get(id) !== p) return;
        clearTimeout(p.timeout);
        p.approved = true;
        p.rollingRows = m.rollingRows === true;
        p.screen = m.screen || null;
        viewerScreens(s, p, m.screens);
        s.wasApproved = true;
        s.resumeNetwork = m.canReconnect === true && m.remembered === true &&
          contacts.some(c => c.listen === s.pair?.listen && c.address === s.address);
        s.resumeViewOnly = m.control !== true || s.viewOnly;
        s.networkAttempts = 0;
        hostChoices();
        p.control = m.control === true && !s.viewOnly;
        if (p.control && m.windowsScreenshots === true) {
          $("screenshot-menu").hidden = false;
          s.screenshot = (mode) => {
            if (!current(s) || !s.hasPicture || s.switchingScreen || s.screenshotTimer) return false;
            $("screenshot-menu").open = false;
            canvas.focus({ preventScroll: true });
            screenshotStatus(s, mode === "snip" ? "正在開啟 Windows 截圖工具…" : "正在 Windows 儲存截圖…", 0);
            s.screenshotTimer = setTimeout(() => {
              s.screenshotTimer = null;
              screenshotStatus(s, "未收到 Windows 的截圖結果。");
            }, 10000);
            if (mode === "snip") s.sendInput?.({kind: "release"});
            sendControl(s, p, { t: "screenshot", mode, screen: p.screen });
            return true;
          };
          window.ViewerScreen?.setScreenshotEnabled?.(true);
        }
        p.maxFps = m.maxFps === 120 ? 120 : 60;
        p.qualityControls = m.qualityControls === true;
        p.nativeDetail = m.nativeDetail === true;
        p.profile = profile(null, p.maxFps);
        if (profile().fps > 60 && p.maxFps === 120)
          sendControl(s, p, {
            t: "quality",
            ...profile(),
            avc: !p.noAVC && p.platform !== "Android" && typeof VideoDecoder === "function" && typeof EncodedVideoChunk === "function",
          });
        $("view-mode").hidden = p.control;
        $("ask-control").hidden =
          p.control || p.platform !== "Android" || !s.pair || !m.remembered;
        if (!$("ask-control").hidden)
          $("ask-control").onclick = () => {
            const saved = contacts.find(
              (c) => c.listen === s.pair.listen && c.address === s.address,
            );
            if (!saved || !current(s)) return;
            closeSession(s, "");
            joinDevice(saved, false);
          };
        $("save-warning").textContent = saveWarning;
        $("save-warning").hidden = !saveWarning;
        $("joinbox").hidden = true;
        $("stage").hidden = false;
        s.mediaTimer = setTimeout(() => {
          if (current(s) && !s.hasPicture)
            $("first-picture").textContent =
              p.platform === "Android"
                ? "手機尚未送達畫面。請保持手機解鎖，從連線碼頁切回主畫面或開啟一般 App。"
                : "仍在等候對方裝置的畫面。";
        }, 5000);
        mobileView(true);
        refreshFullscreenButton();
        updateQualityNotice(p);
        canvas.focus({ preventScroll: true });
        renderConnections();
        say(
          p.control
            ? "已獲准操作。點一下可操作該位置，雙指可捲動。"
            : "已獲准觀看。",
        );
        if (p.control) {
          s.inputPacer = paceInput((event) => {
            if (current(s) && s.peers.get(id) === p && s.hasPicture && !s.switchingScreen)
              sendControl(s, p, { t: "input", event, screen: p.screen });
          });
          s.phoneClipboard = m.phoneClipboard === true;
          s.canCopy = m.copy === true;
          s.copyContext = ++clipboardSerial;
          $("copy-button").hidden = !s.canCopy;
          s.sendInput = (event) => {
            if (s.canCopy && event.kind === "button" && event.down && (event.button === 0 || event.button === 2))
              event = { ...event, copyContext: s.copyContext };
            if (s.hasPicture && !s.switchingScreen) s.inputPacer.push(event);
          };
          $("keyboard-button").hidden = !m.keyboard;
          s.canPaste = m.paste === true;
          $("paste-button").hidden = !s.canPaste;
          $("paste-button").textContent = s.phoneClipboard ? "傳至手機" : "貼上";
          s.detach = attachInput(
            canvas,
            (event) => {
              if (event.tap) s.tap = event.tap;
              s.sendInput(event);
            },
            {
              detectText: m.keyboard === true,
              repeatDelete: p.platform !== "Android",
              scrollScale: (bounds) => scrollSpeedFactor(bounds),
            },
          );
          if (s.canPaste && s.hasPicture) startControllerClipboardSync(s);
        }
      } else if (p.approved && p.control && s.canCopy && m.t === "remote-copy") {
        receiveCopy(s, m);
      } else if (p.approved && p.control && (s.canCopy || s.phoneClipboard) && m.t === "clipboard-sync") {
        receiveClipboardSync(s, m);
      } else if (p.approved && p.control && s.canPaste && m.t === "paste-result") {
        screenshotStatus(s, m.error ? safeText(m.error, 100) : s.phoneClipboard
          ? "已傳至手機剪貼簿，在輸入欄長按即可貼上。" : "已將文字送到電腦的輸入位置。");
      } else if (p.approved && m.t === "screenshot-result" && s.screenshotTimer) {
        clearTimeout(s.screenshotTimer);
        s.screenshotTimer = null;
        screenshotStatus(s, m.error ? safeText(m.error, 100) : m.mode === "snip"
          ? "請在遠端 Windows 畫面框選要截圖的區域。"
          : "已儲存到 Windows「圖片 → 螢幕擷取畫面」 · " + safeText(m.filename, 80));
      } else if (p.approved && m.t === "desktop-screens") {
        viewerScreens(s, p, m.screens);
      } else if (p.approved && m.t === "screen-active") {
        if (!p.waitingScreen || p.requestedScreen === m.screen) {
          p.screen = m.screen;
          p.waitingScreen = false;
          viewerScreens(s, p, p.screens);
        }
      } else if (!fromDirect && !s.host && p.approved && m.t === "offer") {
        // ICE gathering may take seconds. Let incoming relay frames keep painting meanwhile.
        direct(s, p, m.sdp).catch(() => {
          p.dc?.close();
          p.pc?.close();
          p.dc = p.pc = null;
        });
      } else if (!fromDirect && !s.host && p.approved && m.t === "ice" && m.candidate) {
        await acceptIceCandidate(p, m.candidate);
      }
}
async function decodeJpeg(bytes) {
  const blob = new Blob([bytes], { type: "image/jpeg" });
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(blob);
    } catch {
      /* Try the browser's image loader. */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}
function paint(s, p, image, w, h, format) {
  if (!current(s) || s.desktopLocked || s.peers.get(p.id) !== p || w <= 0 || h <= 0) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    updateFrameSize();
  }
  if (format === "direct") {
    if (directVideo) directVideo.hidden = false;
    if (image) ctx.drawImage(image, 0, 0, w, h);
  } else {
    if (directVideo && !directVideo.hidden) directVideo.hidden = true;
    ctx.drawImage(image, 0, 0, w, h);
  }
  if (s.switchingScreen) {
    s.switchingScreen = false;
    $("first-picture").hidden = true;
    $("switch-display").disabled = false;
  }
  if (!s.hasPicture) {
    s.hasPicture = true;
    $("switch-display").disabled = false;
    if (s.canPaste) startControllerClipboardSync(s);
    clearTimeout(s.mediaTimer);
    $("first-picture").hidden = true;
    s.statTick = performance.now();
    s.painted = 0;
    s.statsTimer = setInterval(() => {
      const now = performance.now();
      const fps = Math.round((s.painted * 1000) / (now - s.statTick));
      reportPicture(s, p, fps);
      s.statTick = now;
      s.painted = 0;
    }, 1000);
  }
  if (format === "avc") clearTimeout(p.avcTimer);
  if (
    format === "jpeg" &&
    p.platform === "Android" &&
    !p.avcRequested &&
    !p.noAVC &&
    typeof VideoDecoder === "function" &&
    typeof EncodedVideoChunk === "function"
  ) {
    p.avcRequested = true;
    sendControl(s, p, { t: "quality", ...profile(null, p.maxFps), avc: true });
    p.avcTimer = setTimeout(() => compatibleVideo(s, p), 5000);
  }
  if (s.format !== format || s.reportedWidth !== w || s.reportedHeight !== h) {
    s.format = format;
    reportPicture(s, p);
  }
  s.painted++;
}
function reportPicture(s, p, fps) {
  const { width, height } = canvas;
  s.reportedWidth = width;
  s.reportedHeight = height;
  const format = { avc: "H.264", direct: "直連 WebRTC", jpeg: detailStream(p) ? "清晰 JPEG" : "中繼 JPEG" }[s.format];
  const controlPath = p.dc?.readyState === "open" ? " · P2P 控制" : "";
  $("stats").textContent = `實收 ${width} × ${height}${fps === undefined ? "" : ` · ${fps} fps`} · ${format}${controlPath}`;
  const { edge } = profile();
  $("resolution-note").hidden = Math.max(width, height) >= edge - 1 || Math.min(width, height) >= edge * 9 / 16 - 1;
}
function localSocket() {
  return new WebSocket(
    (location.protocol === "https:" ? "wss://" : "ws://") +
      location.host +
      "/ws",
  );
}
function eligible(s) {
  return s.primary && s.cap?.control;
}
function request(s, p, name) {
  if (!name) return s.relay.drop(p.id);
  p.name = name;
  p.ws = localSocket();
  p.ws.onopen = () =>
    p.ws.send(JSON.stringify({ type: "join", name, code: s.localCode }));
  p.ws.onmessage = async (e) => {
    if (!current(s) || !s.peers.has(p.id)) return;
    const m = JSON.parse(e.data);
    if (m.type === "pending") {
      p.localId = m.id;
      if (m.capabilities) s.cap = m.capabilities;
      renderRequest(s, p);
      if (!p.claiming && !p.ending) {
        selected = null;
        renderDevices();
        go("devices");
      }
    }
    if (m.type === "keyboard" && p.approved && p.control)
      sendControl(s, p, {
        t: "keyboard",
        editable: m.editable,
        serial: m.serial,
      });
    if (m.type === "paste-result" && p.approved && p.control)
      sendControl(s, p, {t: "paste-result", error: m.error});
    if (m.type === "screenshot-result" && p.approved && p.control)
      sendControl(s, p, { t: "screenshot-result", mode: m.mode, filename: m.filename, error: m.error });
    if (m.type === "approved") {
      clearTimeout(p.timeout);
      p.control = m.control;
      p.claiming = false;
      p.approved = true;
      p.screen = s.screens[0]?.id || null;
      renderConnections();
      renderRequest(s, p);
      let remembered = !!p.pair?.saved;
      if (p.pair) {
        const { listen, dial } = p.pair;
        try {
          await refreshDevices(
            remembered && !p.localGrant ? "identify" : "save",
            {
              listen,
              dial,
              address: s.address,
              grant:
                p.localGrant ||
                (contacts.find((c) => c.listen === listen)?.grant ?? ""),
              platform: p.platform || p.pair.platform || "",
              name: p.name,
            },
          );
          s.relay.remember(p.pair);
          remembered = true;
        } catch (err) {
          if (p.localGrant) remembered = false;
          say(err.message);
        }
      }
      s.relay.json(p.id, {
        t: "approved",
        control: p.control,
        keyboard: !!s.cap?.keyboard,
        paste: !!s.cap?.paste,
        copy: !!s.cap?.copy,
        rollingRows: p.rollingRows,
        canReconnect: true,
        windowsScreenshots: s.windowsScreenshots,
        remembered,
        qualityControls: true,
        nativeDetail: p.nativeDetail,
        maxFps: 120,
        screens: s.screens,
        screen: p.screen,
        name: $("name").value.trim() || defaultName,
        platform,
      });
      nextFrame(s);
      if (!s.desktopLocked) startDirect(s, p);
    }
    if (["error", "left", "denied"].includes(m.type)) s.relay.drop(p.id);
  };
  p.ws.onclose = () => s.relay.drop(p.id);
}
function canOfferControl(s) {
  return (
    eligible(s) && ![...s.peers.values()].some((v) => v.control || v.claiming)
  );
}
function placeHostRequests() {
  const overlay = $("incoming-requests");
  for (const p of hostSession?.peers.values() || []) {
    if (!p.row?.isConnected) continue;
    const container = viewerSession && !p.approved ? overlay : $("devices");
    if (p.row.parentElement !== container) container.append(p.row);
  }
  overlay.hidden = !overlay.querySelector(".device");
}
function renderRequest(s, p) {
  p.row?.remove();
  const blocked = s.cap?.captureBlocked;
  if (!p.approved && linuxCaptureGuide(blocked)) {
    if (!p.ending) endCaptureViewer(s, p, blocked);
    return;
  }
  if (!p.approved && p.pair?.saved) {
    const grant = contacts.find(
      (c) => c.listen === p.pair.listen && c.address === s.address,
    )?.grant;
    const trustedView = p.viewOnly && (grant === "view" || grant === "control");
    p.trustedControl = !p.viewOnly && grant === "control";
    if (trustedView || (p.trustedControl && canOfferControl(s))) {
      p.claiming = true;
      s.local.send(
        JSON.stringify({
          type: "approve",
          id: p.localId,
          control: p.trustedControl,
          ...(p.trustedControl && p.lockDisplay && platform === "Windows" ? {
            lockPair: {listen: p.pair.listen, dial: p.pair.dial, address: s.address},
          } : {}),
        }),
      );
      return;
    }
  }
  const row = (p.row = document.createElement("div"));
  row.className = "card device";
  const name = document.createElement("strong");
  name.textContent = p.pair?.saved
    ? p.name + "（已配對）"
    : p.name + (p.pair?.check ? " · 核對 " + p.pair.check : "");
  row.append(name);
  const button = (label, fn) => {
    const b = document.createElement("button");
    b.className = "secondary";
    b.textContent = label;
    b.onclick = fn;
    row.append(b);
  };
  if (!p.approved) {
    const approve = (control) => {
      const stored = contacts.find((c) => c.listen === p.pair?.listen);
      p.localGrant =
        control || stored?.grant === "control" ? "control" : "view";
      p.claiming = control;
      for (const b of row.querySelectorAll("button")) b.disabled = true;
      s.local.send(JSON.stringify({ type: "approve", id: p.localId, control }));
    };
    const hint = document.createElement("small");
    hint.textContent =
      !p.viewOnly && eligible(s) && platform === "Darwin"
        ? "macOS 已允許鍵鼠操作。這是此裝置的連線授權，選「允許操作」後會記住。"
        : "允許後會記住此裝置與權限，下次可直接連線。";
    row.append(hint);
    if (!p.viewOnly) {
      if (canOfferControl(s)) {
        button("允許操作", () => approve(true));
      } else if (!eligible(s)) {
        hint.textContent =
          s.cap?.controlHint ||
          "主機目前無法使用鍵盤及滑鼠操作。請檢查系統權限。";
        if (!s.permissionTimer)
          s.permissionTimer = setInterval(() => {
            if (
              current(s) &&
              s.local.readyState === 1 &&
              [...s.peers.values()].some(
                (peer) =>
                  peer.row &&
                  !peer.approved &&
                  !peer.claiming &&
                  !peer.viewOnly,
              )
            )
              s.local.send(JSON.stringify({ type: "capabilities" }));
            else {
              clearInterval(s.permissionTimer);
              s.permissionTimer = null;
            }
          }, 1500);
        if (platform === "Darwin")
          button("查看目前的 Mac 權限", () => go("settings"));
        button("重新檢查操作權限", () =>
          s.local.send(JSON.stringify({ type: "capabilities" })),
        );
      } else
        hint.textContent = p.trustedControl
          ? "這台裝置已獲准操作，正在等候目前的操作者離開。"
          : "另一台裝置正在操作本機。可先允許觀看，或等對方結束控制。";
      const reason = eligible(s)
        ? p.trustedControl
          ? "busy"
          : "approval"
        : s.cap?.controlReason || "access";
      if (p.sentReason !== reason)
        s.relay.json(p.id, {
          t: "control-pending",
          platform,
          reason,
          canView: true,
        });
      p.sentReason = reason;
    }
    if (!p.trustedControl) button("允許觀看", () => approve(false));
    button(p.trustedControl ? "取消等候" : "拒絕", () => endHostPeer(s, p));
  } else button("中斷連線", () => endHostPeer(s, p));
  $("devices").append(row);
  placeHostRequests();
}
function wireDirectChannel(s, p, dc) {
  p.dc = dc;
  dc.onopen = () => {
    if (current(s) && s.peers.get(p.id) === p && !s.host && s.hasPicture)
      reportPicture(s, p);
  };
  dc.onclose = () => {
    if (p.dc === dc) p.dc = null;
    if (current(s) && s.peers.get(p.id) === p && !s.host && s.hasPicture)
      reportPicture(s, p);
  };
  dc.onerror = () => { if (p.dc === dc) p.dc = null; };
  dc.onmessage = ({ data }) => {
    if (!current(s) || s.peers.get(p.id) !== p || p.dc !== dc || typeof data !== "string" || data.length > 96000) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== "object") return;
    const allowed = s.host
      ? ["input", "screenshot", "select-screen", "quality", "direct", "need-full-image"]
      : ["keyboard", "remote-copy", "clipboard-sync", "paste-result", "screenshot-result", "desktop-screens", "screen-active"];
    if (!allowed.includes(m.t)) return;
    handlePeerJson(s, p, m, { fromDirect: true }).catch(() => {});
  };
}
async function acceptIceCandidate(p, candidate) {
  if (p.pc?.remoteDescription) {
    await p.pc.addIceCandidate(candidate).catch(() => {});
  } else {
    p.pendingIce ??= [];
    if (p.pendingIce.length < 128) p.pendingIce.push(candidate);
  }
}
async function flushIceCandidates(p) {
  if (!p.pc?.remoteDescription || !p.pendingIce?.length) return;
  const queued = p.pendingIce.splice(0);
  for (const candidate of queued) await p.pc.addIceCandidate(candidate).catch(() => {});
}
function hostSharesOneScreen(s) {
  return new Set([...s.peers.values()].filter((v) => v.approved).map((v) => v.screen)).size <= 1;
}
async function direct(s, p, offer) {
  if (typeof RTCPeerConnection === "undefined" || p.pc ||
      (s.host && (!s.stream || !hostSharesOneScreen(s))))
    return;
  const iceServers = s.iceServers?.length
    ? s.iceServers
    : [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
  const pc = (p.pc = new RTCPeerConnection({ iceServers }));
  p.pendingIce ??= [];
  pc.onicecandidate = (e) => {
    if (e.candidate && current(s) && s.peers.get(p.id) === p && p.pc === pc)
      s.relay.json(p.id, { t: "ice", candidate: e.candidate.toJSON() });
  };
  if (s.host) {
    p.sender = pc.addTrack(s.stream.getVideoTracks()[0], s.stream);
    // Encoder settings belong to this sender, even if the display size did
    // not change while the session was locked.
    p.tuned = null;
    wireDirectChannel(s, p, pc.createDataChannel("control", { ordered: true }));
    await pc.setLocalDescription(await pc.createOffer());
  } else {
    pc.ondatachannel = (e) => {
      if (e.channel.label === "control" && current(s) && s.peers.get(p.id) === p && p.pc === pc)
        wireDirectChannel(s, p, e.channel);
    };
    pc.ontrack = (e) => {
      try {
        if ("playoutDelayHint" in e.receiver) e.receiver.playoutDelayHint = 0;
        if ("jitterBufferTarget" in e.receiver) e.receiver.jitterBufferTarget = 0;
      } catch { /* Browser may ignore latency hints. */ }
      const v = directVideo || document.createElement("video");
      p.video = v;
      v.muted = true;
      v.playsInline = true;
      v.srcObject = new MediaStream([e.track]);
      v.play().catch(() => {});
      let previousTime = -1;
      const draw = (_now, metadata) => {
        if (
          !current(s) ||
          !s.peers.has(p.id) || p.pc !== pc ||
          pc.connectionState === "closed"
        )
          return;
        const frameTime = metadata?.mediaTime ?? v.currentTime;
        if (
          v.readyState >= 2 &&
          pc.connectionState === "connected" &&
          !p.waitingScreen && !s.desktopLocked &&
          v.videoWidth > 2 &&
          v.videoHeight > 2 &&
          frameTime !== previousTime
        ) {
          previousTime = frameTime;
          const needSnapshot = !s.hasPicture || canvas.width !== v.videoWidth || canvas.height !== v.videoHeight;
          paint(s, p, !directVideo || needSnapshot ? v : null, v.videoWidth, v.videoHeight, "direct");
          if (!p.direct) {
            p.direct = true;
            sendControl(s, p, { t: "direct", on: true });
          }
        }
        if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(draw);
        else requestAnimationFrame(draw);
      };
      draw();
    };
    pc.onconnectionstatechange = () => {
      if (p.pc !== pc) return;
      if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
        if (directVideo) {
          directVideo.hidden = true;
          directVideo.srcObject = null;
        }
        p.direct = false;
        if (current(s) && s.peers.get(p.id) === p)
          s.relay.json(p.id, { t: "direct", on: false });
      }
    };
    await pc.setRemoteDescription(offer);
    await flushIceCandidates(p);
    await pc.setLocalDescription(await pc.createAnswer());
  }
  if (current(s) && s.peers.get(p.id) === p && p.pc === pc && pc.signalingState !== "closed")
    s.relay.json(p.id, {
      t: s.host ? "offer" : "answer",
      sdp: pc.localDescription,
    });
}
function mobileView(on) {
  const immersive =
    on && (window.ViewerScreen || matchMedia("(pointer: coarse)").matches);
  document.body.classList.toggle("remote-viewing", Boolean(immersive));
  window.ViewerScreen?.setActive(Boolean(immersive));
}
const fullscreenButton = $("viewer-fullscreen");
function refreshFullscreenButton() {
  fullscreenButton.hidden = !!window.ViewerScreen || !document.fullscreenEnabled;
  fullscreenButton.textContent = document.fullscreenElement ? "離開全螢幕" : "全螢幕";
}
document.addEventListener("fullscreenchange", refreshFullscreenButton);
fullscreenButton.onclick = async () => {
  const session = viewerSession;
  if (!session) return;
  fullscreenButton.disabled = true;
  closeTools();
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    if (current(session)) screenshotStatus(session, "無法切換全螢幕。");
  } finally {
    if (!current(session)) restoreViewerWindow();
    else canvas.focus({ preventScroll: true });
    fullscreenButton.disabled = false;
    refreshFullscreenButton();
  }
};
function restoreViewerWindow() {
  if (document.fullscreenElement === document.documentElement)
    document.exitFullscreen().catch(() => {});
}

function compatibleVideo(s, p) {
  if (p.noAVC || !current(s) || s.peers.get(p.id) !== p) return;
  clearTimeout(p.avcTimer);
  p.noAVC = true;
  if (p.decoder && p.decoder.state !== "closed") p.decoder.close();
  s.relay.json(p.id, { t: "quality", ...profile(null, p.maxFps), avc: false });
}
async function receiveJpeg(s, p, data) {
  if (p.painting) {
    // Keep the newest complete frame while an image is being decoded.
    p.nextJpeg = data;
    return;
  }
  p.painting = true;
  const revision = p.screenRevision;
  let image;
  try {
    image = await decodeJpeg(data);
    if (current(s) && s.peers.get(p.id) === p && !p.direct &&
        !p.waitingScreen && p.screenRevision === revision)
      paint(s, p, image, image.width, image.height, "jpeg");
  } catch {
    // A damaged image does not affect subsequent independently encoded frames.
  } finally {
    image?.close?.();
    p.painting = false;
    const next = p.nextJpeg;
    p.nextJpeg = null;
    if (next && current(s) && s.peers.get(p.id) === p && !p.direct && !p.waitingScreen)
      receiveJpeg(s, p, next);
  }
}

function receiveVideo(s, p, bytes) {
  const fallback = () => compatibleVideo(s, p);
  if (bytes.length <= 9 || bytes[0] > 1 || typeof VideoDecoder !== "function")
    return fallback();
  try {
    const data = bytes.subarray(9),
      key = bytes[0] === 1;
    if (key) {
      let codec;
      for (let i = 0; i + 6 < data.length; i++)
        if (
          !data[i] &&
          !data[i + 1] &&
          data[i + 2] === 1 &&
          (data[i + 3] & 31) === 7
        ) {
          codec =
            "avc1." +
            Array.from(data.subarray(i + 4, i + 7), (b) =>
              b.toString(16).padStart(2, "0"),
            ).join("");
          break;
        }
      if (!codec) return fallback();
      if (!p.decoder)
        p.decoder = new VideoDecoder({
          output: (f) => {
            try {
              if (current(s) && s.peers.get(p.id) === p)
                paint(s, p, f, f.displayWidth, f.displayHeight, "avc");
            } catch {
              fallback();
            } finally {
              f.close();
            }
          },
          error: fallback,
        });
      if (p.codec !== codec || p.needKey) {
        p.decoder.configure({ codec, optimizeForLatency: true });
        p.codec = codec;
      }
      p.needKey = false;
    }
    if (!p.decoder || p.needKey) return;
    if (p.decoder.decodeQueueSize > 6) {
      p.decoder.reset();
      p.needKey = true;
      s.relay.json(p.id, {t: "need-full-image"});
      return;
    }
    p.decoder.decode(
      new EncodedVideoChunk({
        type: key ? "key" : "delta",
        timestamp: Number(
          new DataView(bytes.buffer, bytes.byteOffset + 1, 8).getBigUint64(0),
        ),
        data,
      }),
    );
  } catch {
    fallback();
  }
}
const viewport = $("screen-viewport");
const navigatorButton = $("pan-view");
function updateFrameSize() {
  const ratio = window.devicePixelRatio || 1;
  viewport.style.setProperty("--frame-width", `${canvas.width / ratio}px`);
  viewport.style.setProperty("--frame-height", `${canvas.height / ratio}px`);
  updateNavigator();
}
window.addEventListener("resize", updateFrameSize);
function updateNavigator() {
  const { clientWidth: w, clientHeight: h, scrollWidth: fullW, scrollHeight: fullH } = viewport;
  navigatorButton.hidden = !viewport.classList.contains("native") || !w || !h ||
    (fullW <= w && fullH <= h);
  if (navigatorButton.hidden) return;
  navigatorButton.style.width = Math.min(92, 76 * fullW / fullH) + "px";
  navigatorButton.style.aspectRatio = fullW + " / " + fullH;
  const thumb = navigatorButton.firstElementChild.style;
  thumb.width = (100 * w / fullW) + "%";
  thumb.height = (100 * h / fullH) + "%";
  thumb.left = (100 * viewport.scrollLeft / fullW) + "%";
  thumb.top = (100 * viewport.scrollTop / fullH) + "%";
}
function updateViewScale() {
  const native = $("view-scale").value === "native";
  viewport.classList.toggle("native", native);
  updateFrameSize();
  viewport.scrollTo((viewport.scrollWidth - viewport.clientWidth) / 2,
                    (viewport.scrollHeight - viewport.clientHeight) / 2);
  updateNavigator();
}
$("view-scale").onchange = updateViewScale;
new ResizeObserver(updateNavigator).observe(viewport);
viewport.addEventListener("scroll", updateNavigator);
function panView(event) {
  const rect = navigatorButton.getBoundingClientRect();
  viewport.scrollTo((event.clientX - rect.left) / rect.width * viewport.scrollWidth - viewport.clientWidth / 2,
                    (event.clientY - rect.top) / rect.height * viewport.scrollHeight - viewport.clientHeight / 2);
}
navigatorButton.onpointerdown = (event) => {
  if (!event.isPrimary || event.button !== 0) return;
  navigatorButton.setPointerCapture(event.pointerId);
  panView(event);
};
navigatorButton.onpointermove = (event) => {
  if (navigatorButton.hasPointerCapture(event.pointerId)) panView(event);
};
navigatorButton.onkeydown = (event) => {
  const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (!direction) return;
  event.preventDefault();
  viewport.scrollBy(direction[0] * viewport.clientWidth / 2, direction[1] * viewport.clientHeight / 2);
};
function profile(values, maxFps = 120) {
  const edge = Number(values ? values.edge : $("quality").value);
  const fps = Number(values ? values.fps : $("fps").value);
  const sharp = values
    ? values.sharp === true
    : $("detail-quality").value === "sharp";
  return {
    edge: edge === 3840 ? 2560 : EDGES.includes(edge) ? edge : 1920,
    sharp,
    fps: FRAME_RATES.includes(fps) ? Math.min(maxFps, fps) : 30,
  };
}
function updateQualityNotice(peer) {
  const limited = profile().fps > peer.maxFps;
  const notice = $("quality-compat");
  notice.hidden = peer.qualityControls && !limited;
  notice.textContent = limited ? "已向舊版分享端要求 60 fps。將分享端更新至 0.5.14 即可選用 120 fps。"
    : "舊版分享端僅支援部分畫質設定。請參考下方實收尺寸。";
  window.ViewerScreen?.setTargetFps?.(profile(null, peer.maxFps).fps);
}
function scrollSpeedFactor(bounds) {
  const raw = $("scroll-speed")?.value || "auto";
  if (raw === "auto") {
    if (bounds?.height > 0 && canvas.height > 0)
      return Math.max(1.25, Math.min(3, 1.25 * canvas.height / bounds.height));
    return 1;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 1;
}
{
  const scrollSelect = $("scroll-speed");
  if (scrollSelect) {
    scrollSelect.value = localStorage.getItem("rc-scroll-speed") || "auto";
    if (!scrollSelect.value) scrollSelect.value = "auto";
    scrollSelect.onchange = () => localStorage.setItem("rc-scroll-speed", scrollSelect.value);
  }
}
for (const [id, key, defaultValue] of [
  ["quality", "edge", 2560],
  ["detail-quality", "detail", "balanced"],
  ["fps", "fps", 60],
]) {
  const select = $(id);
  select.value =
    localStorage.getItem("rc-video-" + key) || String(defaultValue);
  if (!select.value) select.value = String(defaultValue);
  select.onchange = () => {
    localStorage.setItem("rc-video-" + key, select.value);
    if (viewerSession)
      for (const peer of viewerSession.peers.values())
        if (peer.approved) {
          const s = viewerSession;
          const settings = profile(null, peer.maxFps);
          peer.profile = settings;
          updateQualityNotice(peer);
          const avc = !peer.noAVC && (peer.platform === "Android"
            ? !!peer.avcRequested
            : typeof VideoDecoder === "function" && typeof EncodedVideoChunk === "function");
          if (avc && peer.platform === "Android") {
            clearTimeout(peer.avcTimer);
            peer.avcTimer = setTimeout(() => compatibleVideo(s, peer), 5000);
          }
          sendControl(s, peer, { t: "quality", ...settings, avc });
        }
  };
}
function detailStream(peer) {
  // Sharp mode uses crisp 4:4:4 native JPEG over Relay; when direct WebRTC P2P
  // is connected, WebRTC delivers high-bitrate 60fps with maintain-resolution.
  return !peer.direct && peer.nativeDetail && peer.profile?.sharp;
}
function canHostAvc(peer) {
  return !peer.direct && !detailStream(peer) && peer.desktopAvc && !peer.noAVC &&
    typeof VideoEncoder === "function" && typeof VideoFrame === "function";
}
function closeAvcEncoder(p) {
  if (p.avcEncoder && p.avcEncoder.state !== "closed") {
    try { p.avcEncoder.close(); } catch { /* Already closed. */ }
  }
  p.avcEncoder = null;
  p.avcConfigKey = null;
  p.avcStarting = null;
  p.avcCount = 0;
}
async function ensureAvcEncoder(s, p, width, height, fps) {
  const w = Math.max(2, width & ~1), h = Math.max(2, height & ~1);
  const key = `${w}x${h}@${fps}`;
  if (p.avcEncoder && p.avcEncoder.state === "configured" && p.avcConfigKey === key)
    return p.avcEncoder;
  if (p.avcStarting) return p.avcStarting;
  closeAvcEncoder(p);
  p.avcStarting = (async () => {
    const bitrate = Math.min(6_000_000, Math.max(1_200_000, Math.round(w * h * fps * 0.08)));
    const codecs = ["avc1.420033", "avc1.4d0033", "avc1.640033", "avc1.42002a", "avc1.4d002a", "avc1.42e01f"];
    let chosen = null;
    for (const hw of ["prefer-hardware", "no-preference"]) {
      for (const codec of codecs) {
        const cfg = {
          codec, width: w, height: h, bitrate, framerate: fps,
          latencyMode: "realtime", bitrateMode: "variable",
          hardwareAcceleration: hw, avc: { format: "annexb" },
        };
        try {
          const support = await VideoEncoder.isConfigSupported(cfg);
          if (support?.supported) { chosen = cfg; break; }
        } catch { /* Try next profile. */ }
      }
      if (chosen) break;
    }
    if (!chosen || !current(s) || s.peers.get(p.id) !== p || p.direct || detailStream(p)) {
      if (!chosen) p.noAVC = true;
      return null;
    }
    const encoder = new VideoEncoder({
      output(chunk) {
        if (!current(s) || s.peers.get(p.id) !== p || p.direct || detailStream(p)) return;
        if (9 + chunk.byteLength > SINGLE_IMAGE) {
          p.noAVC = true;
          closeAvcEncoder(p);
          return;
        }
        const packet = new Uint8Array(9 + chunk.byteLength);
        packet[0] = chunk.type === "key" ? 1 : 0;
        new DataView(packet.buffer).setBigUint64(1, BigInt(Math.max(0, Math.round(chunk.timestamp))));
        chunk.copyTo(packet.subarray(9));
        // A dropped inter-frame breaks the chain until the next key frame.
        if (!s.relay.send(p.id, 3, packet)) p.forceAvcKey = true;
      },
      error() {
        p.noAVC = true;
        closeAvcEncoder(p);
      },
    });
    encoder.configure(chosen);
    p.avcEncoder = encoder;
    p.avcConfigKey = key;
    p.avcCount = 0;
    p.forceAvcKey = true;
    return encoder;
  })().finally(() => { p.avcStarting = null; });
  return p.avcStarting;
}
async function tuneSender(s, p) {
  if (!p.sender || !p.profile || !s.hasFrame || p.tuning) return;
  const { edge, fps, sharp } = p.profile,
    scale = videoScale(s.source.width, s.source.height, edge);
  const key = [edge, fps, sharp, s.source.width, s.source.height].join("/");
  if (p.tuned === key) return;
  try {
    p.tuning = true;
    const sender = p.sender;
    const params = sender.getParameters();
    if (!params.encodings?.length) return;
    params.degradationPreference = sharp ? "maintain-resolution" : "balanced";
    Object.assign(params.encodings[0], {
      maxFramerate: fps,
      scaleResolutionDownBy: 1 / scale,
      maxBitrate: Math.min(
        48000000,
        Math.round(
          s.source.width *
            s.source.height *
            scale ** 2 *
            fps *
            (sharp ? 0.23 : 0.115),
        ),
      ),
    });
    await sender.setParameters(params);
    if (p.sender === sender) p.tuned = key;
  } catch {
    /* The captured stream and JPEG relay still follow the target. */
  } finally {
    p.tuning = false;
  }
}
function startDirect(s, p) {
  direct(s, p).catch(() => {
    p.pc?.close();
    p.pc = null;
  });
}
function pauseMedia(p) {
  p.dc?.close();
  p.pc?.close();
  p.dc = p.pc = p.sender = null;
  p.direct = false;
  p.pendingIce = [];
  p.lastImage = p.jpegBase = p.receivedBase = p.nextJpeg = null;
  p.screenRevision = (p.screenRevision || 0) + 1;
  p.forceAvcKey = p.needKey = true;
  closeAvcEncoder(p);
  clearTimeout(p.avcTimer);
  if (p.decoder && p.decoder.state !== "closed") p.decoder.close();
  p.decoder = null;
}
function lockGranted(s, p) {
  return platform === "Windows" && p.approved && !p.ending && p.lockDisplay &&
    p.control && p.trustedControl && p.pair?.saved && !p.viewOnly &&
    contacts.some(c => c.listen === p.pair.listen && c.dial === p.pair.dial &&
      c.address === s.address && c.grant === "control");
}
function hostLock(s, locked) {
  s.desktopLocked = locked;
  if (locked) {
    s.hasFrame = false;
    s.source.width = 2;
  }
  for (const p of s.peers.values()) {
    if (!p.approved || p.ending || !!p.paused === locked) continue;
    p.paused = locked;
    p.lockId = null;
    if (locked) {
      s.relay.cancelImage(p.id);
      pauseMedia(p);
    }
    s.relay.json(p.id, { t: "desktop-lock", locked, lockDisplay: s.lockDisplay && lockGranted(s, p) });
    if (locked && lockGranted(s, p))
      s.local.send(JSON.stringify({type: "lock-start", id: p.localId}));
    if (!locked) startDirect(s, p);
  }
}
function viewerLock(s, p, locked, available) {
  if (s.desktopLocked === locked) return;
  s.lockAbort?.abort();
  s.paintLock = null;
  s.desktopLocked = locked;
  const notice = $("first-picture");
  notice.hidden = false;
  if (!locked) {
    notice.textContent = "已解鎖，正在恢復畫面…";
    return;
  }
  pauseMedia(p);
  s.hasPicture = false;
  s.tap = s.clipboardRequest = null;
  clearTimeout(s.mediaTimer);
  clearInterval(s.statsTimer);
  s.inputPacer?.cancel();
  stopControllerClipboardSync(s);
  resetRemoteCopy(s);
  keyboard(false);
  $("paste-dialog").close();
  $("switch-display").disabled = true;
  if (directVideo) {
    directVideo.hidden = true;
    directVideo.srcObject = null;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $("stats").textContent = "已鎖定";
  notice.textContent = "Windows 已鎖定。解鎖後會自動恢復，無須重新配對。";
  if (!p.control) return;
  if (!s.resumeNetwork || !s.pair) return;
  if (!s.pair.saved || p.platform !== "Windows") return;
  if (!available) return lockUnavailable(s, p);
  notice.textContent = "Windows 已鎖定，正在連接鎖定畫面…";
  const controller = s.lockAbort = new AbortController();
  const timer = setTimeout(() => lockUnavailable(s, p), 22000);
  const cancel = () => controller.abort();
  s.abort.signal.addEventListener("abort", cancel, {once: true});
  controller.signal.addEventListener("abort", () => {
    clearTimeout(timer);
    s.abort.signal.removeEventListener("abort", cancel);
  }, {once: true});
  const paint = lockedDesktop(p.name, controller.signal, (generation, event) => {
    if (current(s) && s.desktopLocked && !controller.signal.aborted && p.control)
      s.relay.json(p.id, {t: "lock-input", generation, event});
  }, () => closeSession(s, "已結束鎖定畫面連線。"));
  s.paintLock = async frame => {
    try {
      await paint(frame);
      clearTimeout(timer);
    } catch {
      if (!controller.signal.aborted) lockUnavailable(s, p);
    }
  };
}
function lockUnavailable(s, p) {
  if (!current(s) || !s.desktopLocked || !p.control) return;
  s.lockAbort?.abort();
  s.paintLock = null;
  const notice = $("first-picture");
  notice.textContent = "Windows 已鎖定，尚未取得登入畫面。請在電腦的 Uniway「進階設定 → 鎖定畫面」允許這台裝置，或確認顯示元件已啟動。解鎖後會自動恢復。";
  if (!s.pair?.console) return;
  const button = document.createElement("button");
  button.className = "primary";
  button.textContent = "開啟 Windows 登入畫面";
  button.onclick = e => {
    if (!e.isTrusted || !current(s) || !s.desktopLocked || !p.control) return;
    closeSession(s, "");
    openLogin(s.pair);
  };
  notice.append(button);
}
function nextFrame(s) {
  if (!current(s) || s.reading || s.local.readyState !== 1) return;
  // While a relay image is in flight, wait for the writer to request a fresh
  // capture instead of repeatedly capturing and decoding frames it cannot send.
  const peers = [...s.peers.values()].filter((p) => p.approved && !p.ending &&
    (!p.sendingImage || p.direct || canHostAvc(p) || p.pc?.connectionState === "connected"));
  if (!peers.length) return;
  s.reading = true;
  s.captureNumber = ((s.captureNumber || 0) + 1) >>> 0 || 1;
  const screens = [...new Set(peers.map((p) => p.screen))];
  const active = (s.screenCursor || 0) % screens.length;
  s.screenCursor = active + 1;
  s.captureScreen = screens[active];
  const selected = peers.filter((p) => p.screen === s.captureScreen);
  s.captureProfiles = new Map(selected.map((p) => [p.id, p.profile]));
  const settings = selected.map((p) => p.profile);
  const now = performance.now();
  const needsSharpJpeg = selected.some((p) => detailStream(p) || (p.direct && p.profile.sharp));
  const fastVideoOnly = !needsSharpJpeg && selected.every((p) => p.direct || canHostAvc(p) || p.pc?.connectionState === "connected");
  s.captureEdge = Math.max(...settings.map((p) => p.edge));
  s.captureSharp = needsSharpJpeg;
  s.captureFps = Math.min(120, screens.length * Math.max(...settings.map((p) => p.fps)));
  s.local.send(
    JSON.stringify({
      type: "primary-frame",
      ...(s.captureSequence ? {
        frame: s.captureNumber,
        skipDuplicate: selected.every((p) => p.lastImage && now - p.lastImageAt < 2000 &&
          !p.direct && !canHostAvc(p) && p.pc?.connectionState !== "connected"),
      } : {}),
      edge: s.captureEdge,
      sharp: s.captureSharp,
      motion: fastVideoOnly,
      fps: s.captureFps,
      screen: s.captureScreen,
    }),
  );
}
function viewerScreens(s, p, screens) {
  p.screens = Array.isArray(screens) ? screens : [];
  const button = $("switch-display");
  button.hidden = p.screens.length < 2;
  const active = p.screens.findIndex((screen) => screen.id === p.screen);
  button.textContent = `螢幕 ${Math.max(1, active + 1)} / ${p.screens.length}`;
  button.disabled = !!(s.switchingScreen || s.desktopLocked);
  if (p.screen && active < 0) {
    p.dc?.close();
    p.pc?.close();
    p.dc = p.pc = null;
    p.direct = false;
    if (directVideo) {
      directVideo.hidden = true;
      directVideo.srcObject = null;
    }
  }
  if ((!p.waitingScreen && p.screen && active < 0) ||
      (p.waitingScreen && !p.screens.some((screen) => screen.id === p.requestedScreen)))
    waitForScreen(s, p, p.screens[0]?.id ?? null);
  button.onclick = () => {
    const selected = p.screens[(active + 1) % p.screens.length];
    if (!selected || !current(s) || s.switchingScreen) return;
    if (p.control) s.sendInput?.({ kind: "release" });
    waitForScreen(s, p, selected.id);
    s.relay.json(p.id, { t: "select-screen", screen: selected.id });
  };
}
function waitForScreen(s, p, screen) {
  resetRemoteCopy(s);
  s.inputPacer?.cancel();
  s.tap = null;
  s.clipboardRequest = null;
  $("paste-dialog").close();
  keyboard(false);
  p.nextJpeg = null;
  p.receivedBase = null;
  p.needKey = true;
  if (directVideo) {
    directVideo.hidden = true;
  }
  p.waitingScreen = true;
  p.requestedScreen = screen;
  p.screenRevision = (p.screenRevision || 0) + 1;
  s.switchingScreen = true;
  $("switch-display").disabled = true;
  $("first-picture").textContent = "正在切換螢幕…";
  $("first-picture").hidden = false;
}
function selectHostScreen(s, p, screen) {
  if (p.screen === screen) return;
  if (p.control)
    s.local.send(JSON.stringify({ type: "input", id: p.localId, event: { kind: "release" } }));
  p.screen = screen;
  s.relay.cancelImage(p.id);
  p.jpegBase = null;
  p.forceAvcKey = true;
  p.hasSwitched = true;
  p.pendingScreen = true;
  p.lastImage = null;
  p.nextFrame = 0;
  if (!hostSharesOneScreen(s)) {
    for (const peer of s.peers.values()) {
      if (peer.pc) {
        peer.dc?.close();
        peer.pc.close();
        peer.dc = peer.pc = peer.sender = null;
        peer.direct = false;
      }
    }
  }
}
function updateHostScreens(s, screens) {
  if (!Array.isArray(screens) || JSON.stringify(screens) === JSON.stringify(s.screens)) return;
  s.screens = screens;
  for (const p of s.peers.values()) {
    if (!p.approved) continue;
    if (!screens.some((screen) => screen.id === p.screen)) {
      p.dc?.close();
      p.pc?.close();
      p.dc = p.pc = p.sender = null;
      p.direct = false;
      selectHostScreen(s, p, screens[0]?.id ?? null);
    }
    sendControl(s, p, { t: "desktop-screens", screens });
  }
}
function startCapture(s) {
  const source = (s.source = document.createElement("canvas"));
  source.width = source.height = 2;
  s.stream = source.captureStream?.(120);
  const track = s.stream?.getVideoTracks()[0];
  const fallback = document.createElement("canvas");
  const sizeLimit = (p) => p.frameParts ? MAX_IMAGE : SINGLE_IMAGE;
  const matchesCapture = (p, data) => p.profile.edge >= s.captureEdge &&
    p.profile.sharp === s.captureSharp && data.byteLength <= sizeLimit(p);

  return async (data, frame) => {
    const now = performance.now();
    const peers = [...s.peers.values()].filter((p) => p.approved && p.screen === s.captureScreen);
    // A quality change during native capture applies to the next capture. Re-encoding
    // an obsolete frame wastes a decode and can briefly show the former setting.
    const avcPeers = peers.filter((p) => s.captureProfiles.get(p.id) === p.profile &&
      canHostAvc(p) && (p.profile.fps >= s.captureFps || now >= (p.nextFrame || 0)));
    const viewers = peers.filter((p) => s.captureProfiles.get(p.id) === p.profile &&
      !p.direct && !canHostAvc(p) && !p.sendingImage && (p.profile.fps >= s.captureFps || now >= (p.nextFrame || 0)));
    const webRTC = peers.some((p) => p.pc?.connectionState === "connected");
    let image;
    try {
      // The native capture is already the correct JPEG for sharp/JPEG relay viewers.
      // Only decode it when WebRTC, WebCodecs H.264, or a resized profile needs pixels.
      if (webRTC || avcPeers.length || viewers.some((p) => !matchesCapture(p, data)))
        image = await decodeJpeg(data);
      if (!current(s) || s.captureNumber !== frame) return;
      s.hasFrame = true;
      if (webRTC && image) {
        if (source.width !== image.width || source.height !== image.height) {
          source.width = image.width;
          source.height = image.height;
        }
        const sharpRTC = peers.some((p) => p.pc?.connectionState === "connected" && p.profile?.sharp);
        if (track && "contentHint" in track) track.contentHint = sharpRTC ? "detail" : "motion";
        source.getContext("2d").drawImage(image, 0, 0);
        track?.requestFrame?.();
        for (const p of peers) {
          if (p.pendingScreen && p.direct) {
            p.pendingScreen = false;
            sendControl(s, p, { t: "screen-active", screen: p.screen });
          }
          tuneSender(s, p);
        }
      }
      for (const p of avcPeers) {
        if (!image || !current(s) || s.captureNumber !== frame) break;
        if (s.peers.get(p.id) !== p || p.direct || !canHostAvc(p) || p.screen !== s.captureScreen) continue;
        const { edge, fps } = p.profile;
        const scale = videoScale(image.width, image.height, edge);
        const w = Math.max(2, Math.round(image.width * scale) & ~1);
        const h = Math.max(2, Math.round(image.height * scale) & ~1);
        if (p.pendingScreen) {
          p.pendingScreen = false;
          sendControl(s, p, { t: "screen-active", screen: p.screen });
          p.forceAvcKey = true;
        }
        const encoder = await ensureAvcEncoder(s, p, w, h, fps);
        if (!encoder || encoder.state !== "configured" || !current(s) || s.peers.get(p.id) !== p) {
          // Encoder unavailable on this platform; fall back to JPEG for this peer.
          if (p.noAVC && !p.sendingImage) viewers.push(p);
          continue;
        }
        if (encoder.encodeQueueSize >= 2 || s.relay.videoBacklogged(p.id)) {
          // The frame never entered the encoder. The reference chain is intact.
          continue;
        }
        p.nextFrame = now + 1000 / fps - 1;
        let frameSource = image;
        if (image.width !== w || image.height !== h) {
          fallback.width = w;
          fallback.height = h;
          fallback.getContext("2d").drawImage(image, 0, 0, w, h);
          frameSource = fallback;
        }
        const vf = new VideoFrame(frameSource, { timestamp: Math.round(now * 1000) });
        try {
          const keyFrame = Boolean(p.forceAvcKey || (p.avcCount++ % Math.max(60, fps * 2) === 0));
          p.forceAvcKey = false;
          encoder.encode(vf, { keyFrame });
        } catch {
          p.noAVC = true;
          closeAvcEncoder(p);
        } finally {
          vf.close();
        }
      }
      const encoded = new Map();
      for (const p of viewers) {
        const { edge, fps, sharp } = p.profile;
        const limit = sizeLimit(p), key = [edge, sharp, limit].join("/");
        let jpeg = encoded.get(key);
        if (!jpeg) {
          if (matchesCapture(p, data)) {
            jpeg = data;
          } else {
            image ??= await decodeJpeg(data);
            const scale = videoScale(image.width, image.height, edge);
            if (scale === 1 && sharp === s.captureSharp && data.byteLength <= limit) {
              jpeg = data;
            } else {
              fallback.width = Math.max(1, Math.round(image.width * scale));
              fallback.height = Math.max(1, Math.round(image.height * scale));
              fallback.getContext("2d").drawImage(image, 0, 0, fallback.width, fallback.height);
              const levels = p.frameParts ? (sharp ? [0.95, 0.88, 0.78] : [0.8, 0.72]) : [0.88, 0.72, 0.54, 0.36];
              for (const q of levels) {
                const blob = await new Promise((done) => fallback.toBlob(done, "image/jpeg", q));
                if (blob && blob.size <= limit) {
                  jpeg = new Uint8Array(await blob.arrayBuffer());
                  break;
                }
              }
            }
          }
          if (!jpeg) continue;
          encoded.set(key, jpeg);
        }
        if (!current(s) || s.captureNumber !== frame) return;
        if (s.peers.get(p.id) !== p || s.captureProfiles.get(p.id) !== p.profile ||
            p.direct || p.screen !== s.captureScreen) continue;
        p.nextFrame = now + 1000 / fps - 1;
        if (now - p.lastImageAt < 2000 && sameImage(p.lastImage, jpeg)) continue;
        p.lastImage = jpeg;
        p.lastImageAt = now;
        p.sendingImage = true;
        const switchNotice = p.pendingScreen
          ? s.relay.json(p.id, { t: "screen-active", screen: p.screen })
          : null;
        p.pendingScreen = false;
        const screen = p.screen;
        Promise.resolve(switchNotice).then(async () => {
          const base = p.jpegBase;
          const canReference = p.jpegRows && (p.jpegWindow || jpeg.length > SINGLE_IMAGE);
          const rows = canReference ? restartRows(jpeg) : null;
          const patch = rowPatch(base, jpeg, p.jpegWindow, rows);
          const serial = await s.relay.sendImage(p.id, patch || jpeg, p.frameParts, !!patch, p.jpegWindow ? p.profile.fps : 0);
          if (serial && (!patch || p.rollingRows) && canReference && p.screen === screen && p.jpegBase === base)
            p.jpegBase = jpegReference(serial, jpeg, rows);
        })
          .finally(() => {
            p.sendingImage = false;
            nextFrame(s);
          });
      }
    } finally {
      image?.close?.();
    }
  };
}
async function endHostPeer(s, p) {
  p.ending = true;
  await s.relay.json(p.id, { t: "session-ended" });
  if (current(s)) s.relay.drop(p.id);
}
async function endCaptureViewer(s, peer, reason) {
  peer.ending = true;
  await s.relay.json(peer.id, { t: "capture-error", platform, reason });
  if (current(s) && s.peers.get(peer.id) === peer) s.relay.drop(peer.id);
}
async function captureFailed(s, reason, kind = "unavailable") {
  if (!current(s)) return;
  s.hasFrame = false;
  s.reading = false;
  say(reason || "無法擷取主螢幕，請檢查系統權限後再連線。");
  const viewers = [...s.peers.values()].filter((p) => p.approved && !p.ending);
  await Promise.all(viewers.map((peer) => endCaptureViewer(s, peer, kind)));
}
function standby() {
  clearTimeout(hostRetry);
  if (!token || hostSession || virtualHostActive) return;
  const s = begin(true);
  s.local = localSocket();
  s.local.binaryType = "arraybuffer";
  s.local.onopen = () => s.local.send(JSON.stringify({ type: "host", token }));
  s.local.onmessage = async (e) => {
    if (!current(s)) return;
    try {
      if (e.data instanceof ArrayBuffer) {
        const frame = s.captureNumber;
        if (s.captureSequence && (e.data.byteLength < 5 || !s.reading ||
            new DataView(e.data).getUint32(0) !== frame)) return;
        try {
          if (s.desktopLocked) hostLock(s, false);
          await s.frame(new Uint8Array(e.data, s.captureSequence ? 4 : 0), frame);
        } catch {
          if (s.captureNumber === frame)
            await captureFailed(s, "無法處理主螢幕畫面。請重新連線，或用新版瀏覽器開啟主機分頁。");
        } finally {
          if (s.captureNumber === frame) {
            s.reading = false;
            nextFrame(s);
          }
        }
        return;
      }
      const m = JSON.parse(e.data);
      if (m.type === "lock-display") {
        const p = [...s.peers.values()].find(peer => peer.localId === m.id);
        if (!p || !p.paused || !s.desktopLocked || !lockGranted(s, p)) return;
        if (!m.frame) {
          p.lockId = null;
          return s.relay.json(p.id, {t: "lock-unavailable"});
        }
        p.lockId = m.generation;
        const bytes = Uint8Array.from(atob(m.frame), ch => ch.charCodeAt(0));
        const payload = new Uint8Array(32 + bytes.length);
        payload.set(new TextEncoder().encode(p.lockId));
        payload.set(bytes, 32);
        s.relay.send(p.id, 8, payload);
        return;
      }
      if (m.type === "hosted") {
        clearTimeout(s.deadline);
        s.localCode = m.code;
        s.cap = m.capabilities;
        s.iceServers = Array.isArray(m.iceServers) ? m.iceServers : [];
        showHostCaptureStatus(s);
        s.primary = m.primaryCapture;
        s.captureSequence = m.captureSequence === true;
        s.windowsScreenshots = m.windowsScreenshots === true;
        s.lockDisplay = m.lockDisplay === true;
        s.screens = m.screens || [];
        if (!s.primary) throw Error("請開啟新版桌面程式以連接主螢幕。");
        s.frame = startCapture(s);
        await connectRelay(s);
        if (current(s)) s.screenPoll = setInterval(() => {
          if (s.local.readyState === 1) s.local.send(JSON.stringify({ type: "capabilities" }));
        }, 2500);
      }
      if (m.type === "remote-copy") {
        const p = [...s.peers.values()].find(peer => peer.localId === m.id);
        if (p?.approved && p.control && !p.pendingScreen && !p.ending)
          sendControl(s, p, {t: "remote-copy", context: m.context, serial: m.serial,
            version: m.version, text: m.text, error: m.error});
        return;
      }
      if (m.type === "clipboard-sync") {
        const p = [...s.peers.values()].find(peer => peer.localId === m.id);
        if (p?.approved && p.control && !p.pendingScreen && !p.ending)
          sendControl(s, p, { t: "clipboard-sync", version: m.version, text: m.text });
        return;
      }
      if (m.type === "screen-changed") {
        if (s.captureSequence && m.frame !== s.captureNumber) return;
        s.reading = false;
        updateHostScreens(s, m.screens);
        nextFrame(s);
      }
      if (m.type === "capture-locked" && m.frame === s.captureNumber) {
        hostLock(s, true);
        // Keep the approved session, requesting only lock status until unlock.
        s.lockPoll = setTimeout(() => {
          if (!current(s) || m.frame !== s.captureNumber) return;
          s.reading = false;
          nextFrame(s);
        }, 500);
        return;
      }
      if (m.type === "capture-busy" && m.frame === s.captureNumber) {
        s.reading = false;
        setTimeout(() => nextFrame(s), 20);
      }
      if (m.type === "capture-unchanged" && m.frame === s.captureNumber) {
        s.reading = false;
        nextFrame(s);
      }
      if (m.type === "capture-error")
        if (!s.captureSequence || m.frame === s.captureNumber)
          await captureFailed(s, m.message, m.reason);
      if (m.type === "capabilities") {
        const changed =
          JSON.stringify(s.cap) !== JSON.stringify(m.capabilities);
        s.cap = m.capabilities;
        if (changed) showHostCaptureStatus(s);
        updateHostScreens(s, m.screens);
        if (changed)
          for (const p of s.peers.values())
            if (p.row && !p.approved && !p.claiming) renderRequest(s, p);
      }
      if (m.type === "error" && !m.id) throw Error(m.message);
      if (m.type === "error" && m.id)
        for (const p of s.peers.values())
          if (p.localId === m.id) {
            if (m.code !== "control-unavailable" || !p.trustedControl) {
              s.relay.drop(p.id);
              continue;
            }
            s.cap = m.capabilities;
            clearTimeout(p.retryApproval);
            p.retryApproval = setTimeout(() => {
              if (!current(s) || s.peers.get(p.id) !== p || p.approved) return;
              p.claiming = false;
              renderRequest(s, p);
            }, 1500);
          }
    } catch (err) {
      closeSession(s, err.message);
    }
  };
  s.local.onclose = () => closeSession(s, "本機連線服務已停止。");
}
$("start").onclick = standby;
$("pair-again").onclick = () => {
  $("pair-again").hidden = true;
  $("code").value = "";
  requestViewOnly = false;
  say("");
  go("connect");
  $("code").focus();
};
$("relay").onchange = () => {
  localStorage.setItem("rc-relay", $("relay").value.trim());
  if (hostSession && !hostSession.peers.size) {
    hostSession.stopped = true;
    closeSession(hostSession, "");
    standby();
  }
};
$("boot-recover").onclick = () => {
  const s = viewerSession;
  if (!s?.resumeNetwork || s.wasApproved || s.viewOnly || s.pair?.platform !== "Windows") return;
  closeSession(s, "");
  openLogin(s.pair);
};
$("boot-login").onclick = () => {
  const s = viewerSession;
  if (!s?.bootPair || s.bootPair.platform !== "Windows") return;
  closeSession(s, "");
  openLogin(s.bootPair);
};
async function matchingPair(pair) {
  return (await devices(token)).find(entry => entry.listen === pair.listen &&
    entry.dial === pair.dial && entry.address === pair.address);
}
async function openLogin(pair) {
  const s = begin(false);
  clearTimeout(s.deadline);
  try {
    const saved = await matchingPair(pair);
    if (!current(s)) return;
    if (saved?.platform !== "Windows")
      return closeSession(s, "配對紀錄已變更，請重新選取 Windows 電腦。");
    mobileView(false);
    loginConsole(saved, s.abort.signal, async url => {
      if (!current(s)) throw Error();
      await refreshDevices("console", {listen: saved.listen, dial: saved.dial, address: saved.address, console: url});
    }, reconnect => {
      if (!current(s)) return;
      closeSession(s, "登入連線已結束。");
      if (reconnect) waitForBoot(saved);
    });
  } catch {
    closeSession(s, "無法開啟登入畫面，請確認配對。");
  }
}

// A probe establishes availability only. Always re-read the local pairing
// before starting the normal authenticated viewer, even after an app switch.
function waitForBoot(pair) {
  const s = begin(false);
  s.bootPair = pair;
  const { signal } = s.abort;
  const until = Date.now() + 300000;
  const expired = () => closeSession(s, "已等候 5 分鐘。請確認電腦已開機、連上網路且完成登入，再試一次。");
  clearTimeout(s.deadline);
  s.deadline = setTimeout(expired, 300000);
  $("joining-title").textContent = "等候「" + displayName(pair) + "」上線";
  $("boot-options").hidden = false;
  $("boot-guide").textContent = {
    Windows: pair.console ? "若尚未登入 Windows，可使用已設定的登入閘道。" :
      "若剛重新開機，請先在這台電腦登入一次。Win＋L 鎖定後仍可透過已授權的裝置解鎖。",
    Linux: "已啟用 Ubuntu 無螢幕桌面時，開機後可直接連到獨立桌面。一般桌面需先登入 X11 並啟動 Uniway。",
    Darwin: "請先在 Mac 解鎖 FileVault，登入桌面並開啟 Uniway。",
  }[pair.platform];
  $("boot-login").hidden = pair.platform !== "Windows" || !pair.console;
  viewerNote(s, "正在確認主機狀態，最多等候 5 分鐘。");
  let checking = false;
  let delay = 2000;
  async function poll() {
    if (!current(s) || checking) return;
    if (Date.now() >= until) return expired();
    clearTimeout(s.retryTimer);
    if (document.hidden) return;
    checking = true;
    try {
      const result = navigator.onLine === false ? "unknown" : await checkPresence(pair, signal);
      if (!current(s) || document.hidden) return;
      if (result === "online") {
        const saved = await matchingPair(pair);
        if (!current(s) || document.hidden) return;
        if (Date.now() >= until) return expired();
        if (!saved) return closeSession(s, "配對紀錄已變更，請重新選取裝置。");
        closeSession(s, "");
        return joinDevice(saved, false, true);
      }
      viewerNote(s, result === "offline"
        ? "主機尚未上線，5 分鐘內會自動重試。"
        : "無法確認主機狀態，正在等候網路或配對服務恢復。");
      s.retryTimer = setTimeout(poll, delay);
      delay = Math.min(delay * 2, 10000);
    } catch {
      closeSession(s, "無法確認配對紀錄，請重新選取裝置。");
    } finally {
      checking = false;
    }
  }
  document.addEventListener("visibilitychange", poll, { signal });
  window.addEventListener("focus", poll, { signal });
  window.addEventListener("online", poll, { signal });
  poll();
}

async function joinDevice(saved, viewOnly = false, bootRetry = false) {
  if (viewerSession) {
    say("請先結束目前的連線。");
    return;
  }
  const s = begin(false);
  s.bootRetry = bootRetry;
  s.viewOnly = viewOnly;
  s.waitUntil = Date.now() + 90000;
  if (saved)
    $("joining-title").textContent =
      (viewOnly ? "觀看" : "連接") + "「" + displayName(saved) + "」";
  try {
    await identityReady;
    if (!current(s)) return;
    const value = $("code").value.trim();
    if (saved) {
      s.address = saved.address;
      s.pair = { ...saved, saved: true };
      const incoming = [...(hostSession?.peers.values() || [])].find(
        (p) =>
          p.approved &&
          p.pair?.listen === saved.listen &&
          hostSession.address === saved.address &&
          p.screenRequest,
      );
      if (incoming) {
        s.askedPhone = true;
        hostSession.relay.json(incoming.id, {
          t: "ask-phone-screen",
          control: !viewOnly,
        });
      }
    } else if (/^[0-9]{4}$/.test(value)) {
      const address = new URL($("relay").value.trim()).href.replace(/\/+$/, "");
      if (
        hostSession?.ready &&
        hostSession.address === address &&
        value === $("invite").value
      ) {
        closeSession(
          s,
          "這是本機的連線碼。要連接手機，請輸入手機「我的手機連線碼」裡的四碼。",
        );
        return;
      }
      s.pair = await findPin(address, value, s.abort.signal);
      await refreshDevices();
      s.resume = await resumeOffers(contacts, address, s.pair.dial);
    } else {
      const parsed = parseInvite(value, $("relay").value.trim());
      s.address = parsed.address;
      s.invite = parsed.invite;
    }
    if (!current(s)) return;
    if (s.pair) s.invite = s.pair.dial;
    await connectRelay(s);
  } catch (err) {
    closeSession(s, err.message);
  }
}
$("code").addEventListener("input", () => {
  if (/^[0-9]{4}$/.test($("code").value) && $("name").value.trim())
    joinDevice(null, requestViewOnly);
});
$("join").onsubmit = (e) => {
  e.preventDefault();
  joinDevice(null, requestViewOnly);
};
$("copy").onclick = () =>
  navigator.clipboard
    .writeText($("invite").value)
    .catch(() => say("請手動輸入畫面上的四位數。"));
$("join-watch").onclick = () => {
  const s = viewerSession;
  if (!s || s.wasApproved) return;
  s.viewOnly = true;
  $("join-watch").hidden = true;
  for (const p of s.peers.values()) s.relay.json(p.id, { t: "view-only" });
  viewerNote(s, "已改為觀看，正在等候分享端。");
};
$("switch-share").onclick = () => {
  if (viewerSession) closeSession(viewerSession, "正在切換分享方向。");
  window.PhoneDevices?.openHost();
};
$("skip-share").onclick = () => {
  $("share-request").hidden = true;
};
$("cancel").onclick = $("leave").onclick = () => {
  if (viewerSession) closeSession(viewerSession, "連線已結束。");
};
$("stop").onclick = async () => {
  clearTimeout(hostRetry);
  if (hostSession) {
    hostSession.stopped = true;
    const s = hostSession;
    await Promise.all([...s.peers.values()].map(p => endHostPeer(s, p)));
    closeSession(s, "已停止接受連線。");
  }
};
window.addEventListener("pagehide", () => {
  clearTimeout(hostRetry);
  if (viewerSession) closeSession(viewerSession, "連線已結束。");
  if (hostSession) {
    hostSession.stopped = true;
    closeSession(hostSession, "連線已結束。");
  }
  presence.sync([], new Set(), false, false);
});

const ime = $("ime");
const remoteEditor = bindRemoteEditor(ime, {
  onKey(code) {
    if (viewerSession?.sendInput) tapKey(viewerSession.sendInput, code);
  },
  onText(text, pasted) {
    if (viewerSession?.canPaste && (pasted || /[\r\n\t]/.test(text))) {
      pasteText(viewerSession, text);
      return;
    }
    const letters = Array.from(text.replace(/[\x00-\x1f]/g, ""));
    while (letters.length)
      viewerSession?.sendInput?.({ kind: "text", text: letters.splice(0, 120).join("") });
  },
  onEscape() {
    if (viewerSession) viewerSession.tap = null;
    keyboard(false);
  },
});
function keyboard(on) {
  if (on && viewerSession?.sendInput) {
    if (ime.hidden) {
      ime.hidden = false;
      remoteEditor.reset();
    }
    ime.focus({ preventScroll: true });
    window.ViewerScreen?.keyboard(true);
  } else if (!ime.hidden) {
    ime.hidden = true;
    remoteEditor.clear();
    window.ViewerScreen?.keyboard(false);
    canvas.focus({ preventScroll: true });
  }
}
$("keyboard-button").onclick = () => {
  if (!viewerSession?.hasPicture || viewerSession.switchingScreen) return;
  viewerSession.tap = null;
  keyboard(true);
};

let clipboardSerial = 0;
function normalizeClipboardText(text) {
  return typeof text === "string" ? text.replace(/\r\n?/g, "\n") : text;
}
function validClipboardText(text) {
  return typeof text === "string" && text.length > 0 && text.length <= 16384 &&
    Array.from(text).length <= 8192 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u.test(text);
}
function resetRemoteCopy(s) {
  s.copyContext = ++clipboardSerial;
  s.copyPending = null;
  s.remoteText = null;
  s.copyDelivery = null;
  clearTimeout(s.copyTimeout);
  $("save-copy").hidden = true;
  $("copy-dialog").close();
  $("copy-text").value = "";
}
function copySelection(s) {
  if (!s?.canCopy || !s.hasPicture || s.switchingScreen) return;
  resetRemoteCopy(s);
  s.clipboardRequest = null;
  if (document.activeElement === $("copy-button")) canvas.focus({preventScroll: true});
  s.copyPending = ++clipboardSerial;
  s.copyTimeout = setTimeout(() => {
    if (!current(s) || !s.copyPending) return;
    s.copyPending = null;
    screenshotStatus(s, "尚未收到複製結果。");
  }, 4500);
  s.sendInput({kind: "copy", copyContext: s.copyContext, copySerial: s.copyPending});
}
function copyStored(id, success) {
  const s = viewerSession;
  if (!(s?.canCopy || s?.phoneClipboard) || s.copyDelivery !== id || !s.hasPicture || s.switchingScreen) return;
  if (success) s.storedCopyVersion = s.copyVersion;
  $("save-copy").hidden = success;
  screenshotStatus(s, success ? "已複製，可在本機或遠端貼上。" : "已在遠端複製，點「存到本機」可在這台裝置貼上。");
}
window.remoteCopyStored = copyStored;
async function localClipboard(action, text) {
  if (!token || window.ViewerScreen) return null;
  try {
    const response = await fetch("/api/clipboard", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Host-Token": token },
      body: JSON.stringify(text === undefined ? { action } : { action, text }),
    });
    if (response.status === 423) return {locked: true};
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}
async function storeCopy(s, manual = false, quiet = false) {
  const id = s.copyDelivery = ++clipboardSerial;
  if (window.ViewerScreen?.writeRemoteClipboard) {
    window.ViewerScreen.writeRemoteClipboard(id, s.remoteText);
    return;
  }
  const write = localClipboard("write", s.remoteText);
  s.writingClipboard = write;
  const nativeResult = await write;
  if (s.writingClipboard === write) s.writingClipboard = null;
  if (!current(s) || s.copyDelivery !== id || !s.hasPicture) return;
  if (nativeResult?.locked) return;
  if (nativeResult?.ok) {
    s.lastLocalClipboardRev = nativeResult.revision;
    if (quiet) {
      s.storedCopyVersion = s.copyVersion;
      $("save-copy").hidden = true;
    } else {
      copyStored(id, true);
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(s.remoteText);
    if (!current(s) || s.copyDelivery !== id || !s.hasPicture) return;
    if (quiet) {
      s.storedCopyVersion = s.copyVersion;
      $("save-copy").hidden = true;
    } else {
      copyStored(id, true);
    }
  } catch {
    if (!current(s) || s.copyDelivery !== id || !s.hasPicture) return;
    if (quiet) {
      $("save-copy").hidden = false;
    } else {
      copyStored(id, false);
    }
    if (manual && current(s) && s.copyDelivery === id) {
      $("copy-text").value = s.remoteText;
      $("copy-dialog").showModal();
      $("copy-text").select();
    }
  }
}
function receiveCopy(s, m) {
  if (!s.hasPicture || s.switchingScreen || m.context !== s.copyContext) return;
  if (m.serial && m.serial !== s.copyPending) return;
  if (m.version && m.version < (s.copyVersion || 0)) return;
  if (m.serial) {
    clearTimeout(s.copyTimeout);
    s.copyPending = null;
  }
  if (!validClipboardText(m.text)) {
    if (m.serial) screenshotStatus(s, "未取得新複製的純文字（最多 8192 個字元）。");
    return;
  }
  s.copyVersion = m.version;
  s.remoteText = m.text;
  storeCopy(s);
}
function receiveClipboardSync(s, m) {
  if (!s.hasPicture || s.switchingScreen || !validClipboardText(m.text)) return;
  if (!Number.isSafeInteger(m.version) || m.version <= (s.copyVersion || 0)) return;
  s.copyVersion = m.version;
  s.remoteText = m.text;
  storeCopy(s, false, true);
}
function forwardLocalText(s, text) {
  if (!current(s) || !s.canPaste || !s.hasPicture || s.switchingScreen || !validClipboardText(text)) return;
  resetRemoteCopy(s);
  s.sendInput({ kind: "clipboard-set", text });
}
window.remoteLocalClipboard = (generation, text) => {
  const s = viewerSession;
  if (!s || !generation || generation !== s.clipboardGeneration) return;
  forwardLocalText(s, normalizeClipboardText(text));
};
function stopControllerClipboardSync(s) {
  clearInterval(s.clipboardPoll);
  s.clipboardPoll = null;
  s.clipboardGeneration = 0;
  window.ViewerScreen?.setClipboardSync?.(0);
}
function startControllerClipboardSync(s) {
  if (s.clipboardGeneration) return;
  const generation = s.clipboardGeneration = ++clipboardSerial;
  if (window.ViewerScreen) {
    window.ViewerScreen.setClipboardSync?.(generation);
    return;
  }
  if (!token) return; // Browser-only viewers can use an explicit paste action.
  let busy = false, baseline = false;
  const active = () => current(s) && s.clipboardGeneration === generation && s.hasPicture;
  async function poll() {
    if (!active() || busy || s.switchingScreen || s.writingClipboard) return;
    busy = true;
    const delivery = s.copyDelivery;
    const revision = s.lastLocalClipboardRev;
    const valid = () => active() && !s.switchingScreen && s.copyDelivery === delivery &&
      revision === s.lastLocalClipboardRev;
    try {
      const check = await localClipboard("revision");
      if (!valid()) return;
      if (!check?.supported) {
        baseline = false;
        return;
      }
      // Only a new revision can initiate a sync, even when the window regains focus.
      if (!baseline) {
        baseline = true;
        s.lastLocalClipboardRev = check.revision;
        return;
      }
      if (check.revision === revision) return;
      const read = await localClipboard("read");
      if (!valid() || read?.revision !== check.revision) return;
      s.lastLocalClipboardRev = read.revision;
      forwardLocalText(s, normalizeClipboardText(read.text));
    } finally {
      busy = false;
    }
  }
  poll();
  s.clipboardPoll = setInterval(poll, 150);
}
async function pasteFromDesktopShortcut(s) {
  if (!current(s) || !s.canPaste || !s.hasPicture || s.switchingScreen) return;
  if (s.canCopy && s.copyPending) {
    s.sendInput({ kind: "paste-remote" });
    return;
  }
  const seenCopy = s.storedCopyVersion || 0;
  let text = null;
  if (token && !window.ViewerScreen) {
    const read = await localClipboard("read");
    if (!current(s)) return;
    if (read?.locked) return;
    if (read && read.revision !== null) {
      s.lastLocalClipboardRev = read.revision;
      text = normalizeClipboardText(read.text);
    }
  }
  if (text === null && navigator.clipboard?.readText) {
    text = normalizeClipboardText(await navigator.clipboard.readText().catch(() => null));
    if (!current(s)) return;
  }
  if (validClipboardText(text) && (s.phoneClipboard || text !== s.remoteText)) {
    pasteText(s, text, true, seenCopy);
  } else {
    s.sendInput({ kind: "paste-remote" });
  }
}
$("copy-button").onclick = e => { if (e.isTrusted) copySelection(viewerSession); };
$("save-copy").onclick = e => {
  if (e.isTrusted && viewerSession?.remoteText) storeCopy(viewerSession, true);
};
$("copy-close").onclick = () => $("copy-dialog").close();
$("copy-dialog").onclose = () => { $("copy-text").value = ""; };
function pasteText(s, text, fromShortcut = false, seenCopy = 0) {
  if (!s || !current(s) || !s.canPaste || !s.hasPicture || s.switchingScreen) return;
  if (s.canCopy && fromShortcut && (s.copyPending || text === s.remoteText)) {
    s.sendInput({kind: "paste-remote"});
    return;
  }
  if (!validClipboardText(text)) {
    screenshotStatus(s, "請貼上 1 至 8192 個字元的純文字。");
    return;
  }
  s.sendInput({kind: "paste", text, ...(fromShortcut ? {fromShortcut: true, seenCopy} : {})});
}

function clipboardText(request, text) {
  const s = viewerSession;
  if (!s?.canPaste || s.clipboardRequest !== request || !s.hasPicture || s.switchingScreen) return;
  s.clipboardRequest = null;
  if (s.canCopy && s.pasteShortcut && (text === null || text === "")) {
    s.sendInput({kind: "paste-remote"});
  } else if (text === null || text === "") {
    $("paste-dialog").showModal();
    $("paste-text").focus();
  } else {
    pasteText(s, text, s.pasteShortcut, s.pasteSeenCopy);
  }
}
window.remoteClipboardText = clipboardText;

async function readClipboard(fromShortcut = false) {
  const s = viewerSession;
  if (!s?.canPaste || !s.hasPicture || s.switchingScreen || $("paste-dialog").open) return;
  s.tap = null;
  s.pasteShortcut = fromShortcut;
  s.pasteSeenCopy = s.storedCopyVersion || 0;
  if (fromShortcut && s.canCopy && s.copyPending) {
    s.clipboardRequest = null;
    s.sendInput({kind: "paste-remote"});
    return;
  }
  const request = s.clipboardRequest = ++clipboardSerial;
  if (window.ViewerScreen?.pasteFromClipboard) {
    window.ViewerScreen.pasteFromClipboard(request);
    return;
  }
  if (token && !window.ViewerScreen) {
    const read = await localClipboard("read");
    if (read?.locked) return;
    if (read && read.revision !== null) {
      s.lastLocalClipboardRev = read.revision;
      clipboardText(request, normalizeClipboardText(read.text) ?? "");
      return;
    }
  }
  try {
    clipboardText(request, normalizeClipboardText(await navigator.clipboard.readText()));
  } catch {
    clipboardText(request, null);
  }
}

$("paste-button").onclick = (e) => { if (e.isTrusted) readClipboard(); };
$("paste-cancel").onclick = () => $("paste-dialog").close();
$("paste-dialog").onclose = () => { $("paste-text").value = ""; };
$("paste-send").onclick = () => {
  const text = $("paste-text").value;
  $("paste-dialog").close();
  pasteText(viewerSession, text);
};

window.addEventListener("keydown", (e) => {
  if (!e.isTrusted || (e.target !== canvas && e.target !== ime) ||
      !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.isComposing) return;
  if (e.code === "KeyC" && viewerSession?.canCopy) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) copySelection(viewerSession);
  } else if (e.code === "KeyV" && viewerSession?.canPaste) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) {
      if (window.ViewerScreen) readClipboard(true);
      else pasteFromDesktopShortcut(viewerSession);
    }
  }
}, true);
for (const field of [canvas, ime]) {
  field.addEventListener("paste", (e) => {
    if (!e.isTrusted || !viewerSession?.canPaste || !e.clipboardData) return;
    e.preventDefault();
    pasteText(viewerSession, e.clipboardData.getData("text/plain"));
  });
}
function screenshotStatus(s, message, duration = 5500) {
  clearTimeout(s.screenshotStatusTimer);
  $("screenshot-status").textContent = message;
  $("screenshot-status").hidden = false;
  if (duration) s.screenshotStatusTimer = setTimeout(() => {
    if (current(s)) $("screenshot-status").hidden = true;
  }, duration);
}
$("screenshot-menu").addEventListener("toggle", () => {
  if ($("screenshot-menu").open) $("video-menu").open = false;
});
$("video-menu").addEventListener("toggle", () => {
  if ($("video-menu").open) $("screenshot-menu").open = false;
});
$("save-screenshot").onclick = () => viewerSession?.screenshot?.("save");
$("open-snip").onclick = () => viewerSession?.screenshot?.("snip");
window.remoteControlAndroidScreenshot = () => viewerSession?.screenshot?.("snip") === true;
function screenshotKey(event) {
  const s = viewerSession;
  if (!s?.screenshot || !s.hasPicture || s.switchingScreen || event.isComposing) return;
  const print = event.code === "PrintScreen" || event.key === "PrintScreen";
  const shortcut = event.code === "KeyS" && event.ctrlKey && event.altKey && event.shiftKey && !event.metaKey;
  if (!print && !shortcut) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.type === "keydown" && !event.repeat) {
    s.printPressed = print;
    s.screenshot("snip");
  } else if (event.type === "keyup" && print) {
    if (!s.printPressed) s.screenshot("snip"); // Some desktop browsers deliver only keyup.
    s.printPressed = false;
  }
}
window.addEventListener("keydown", screenshotKey, true);
window.addEventListener("keyup", screenshotKey, true);
identityReady.then(standby);

if (window.PhoneUpdates) {
  $("updates").hidden = false;
  window.phoneUpdateState = (message, available, busy) => {
    $("update-status").textContent = message;
    $("install-update").hidden = !available;
    $("check-update").disabled = $("install-update").disabled = busy;
    $("update-badge").hidden = !available;
  };
  $("check-update").onclick = () => window.PhoneUpdates.action(false);
  $("install-update").onclick = () => window.PhoneUpdates.action(true);
  window.PhoneUpdates.refresh();
} else if (token) {
  async function update(action) {
    const check = $("check-update"),
      install = $("install-update"),
      status = $("update-status");
    if (action === "install" && (viewerSession || hostSession?.peers.size)) {
      status.textContent = "請先結束遠端連線，再安裝更新。";
      return;
    }
    check.disabled = install.disabled = true;
    status.textContent =
      action === "check" ? "正在檢查版本…" : "正在下載並驗證安裝檔…";
    try {
      const response = await fetch("/api/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Host-Token": token },
        body: JSON.stringify({ action }),
      });
      if ([404, 405].includes(response.status)) {
        $("updates").hidden = true;
        return;
      }
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "更新服務暫時無法使用。");
      if (result.installing) {
        status.textContent = platform === "Windows"
          ? "已開啟安裝程式。安裝完成後，可從 Windows 開始功能表開啟 RemoteControl。"
          : "已開啟安裝程式。完成後請重新開啟遠端桌面。";
        install.hidden = true;
      } else {
        status.textContent = result.available
          ? "目前版本 " + result.current + "，可更新至 " + result.latest
          : "目前版本 " + result.current + " 已是最新。";
        install.hidden = !result.available;
        $("update-badge").hidden = !result.available;
      }
    } catch (err) {
      status.textContent = "更新失敗，可再試一次。" + err.message;
    } finally {
      check.disabled = install.disabled = false;
    }
  }
  $("updates").hidden = false;
  $("check-update").onclick = () => update("check");
  $("install-update").onclick = () => update("install");
  update("check");
}
