// The endpoint is set by the local user. No endpoint, protocol settings or
// credentials come from the relay or from a peer's identification packet.
export function loginURL(value) {
  if (typeof value !== "string" || value.length > 512 ||
      !/^wss:\/\/[a-zA-Z0-9.\-\[\]:]+(?:\/[a-zA-Z0-9_./-]*)?$/.test(value))
    throw Error("請輸入 wss:// 開頭、不含帳密或網址參數的私有閘道。");
  const url = new URL(value);
  if (!url.hostname || url.port === "0" || url.href.length > 512)
    throw Error("請檢查登入閘道的主機名稱和連接埠。");
  return url.href;
}

const $ = id => document.getElementById(id);

export function loginConsole(pair, signal, save, exit) {
  const dialog = $("login-console"), screen = $("login-screen"), card = $("login-card");
  const status = $("login-status"), config = $("login-config"), auth = $("login-auth");
  const endpoint = $("login-url"), secret = $("login-secret"), ime = $("login-ime");
  let saved = pair.console || "";
  let rfb = null, generation = 0, timeout, lookup;
  const on = (node, type, fn) => node.addEventListener(type, fn, {signal});
  const hideKeys = () => {
    ime.value = "";
    ime.blur();
    $("login-keypad").hidden = true;
  };
  function reset() {
    generation++;
    clearTimeout(timeout);
    const old = rfb;
    rfb = null;
    old?.disconnect();
    screen.replaceChildren();
    hideKeys();
    secret.value = "";
    auth.hidden = screen.hidden = $("login-keys").hidden = $("login-sas").hidden = true;
    card.hidden = config.hidden = false;
    $("login-clear").hidden = !saved;
    $("login-title").textContent = "開機與解鎖";
  }
  function failure(message) {
    reset();
    status.textContent = message;
  }
  async function connect() {
    let url;
    try {
      url = loginURL(endpoint.value.trim());
    } catch {
      return failure("請輸入有效的 wss:// 網址，不要加入帳密、參數或片段。");
    }
    reset();
    const id = generation;
    const current = () => id === generation && !signal.aborted;
    const host = new URL(url).host;
    config.hidden = true;
    status.textContent = "正在連接 " + host + "…";
    function limit(ms) {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        if (current()) failure("登入連線逾時。請確認主機、私人網路和閘道，再重新連線。");
      }, ms);
    }
    limit(20000);
    try {
      const [{default: RFB}, {default: keysyms}] = await Promise.all([
        import("./vendor/novnc/core/rfb.js"),
        import("./vendor/novnc/core/input/keysymdef.js"),
      ]);
      if (!current()) return;
      lookup = keysyms.lookup;
      // Never grant input on an unauthenticated or silent connection.
      let challenged = false;
      rfb = new RFB(screen, url, {shared: true});
      rfb.viewOnly = true;
      rfb.scaleViewport = true;
      rfb.addEventListener("credentialsrequired", e => {
        if (!current()) return;
        if (challenged || e.detail.types.length !== 1 || e.detail.types[0] !== "password")
          return failure("此閘道需要其他驗證方式。請使用啟用密碼驗證的 VNC 服務。");
        challenged = true;
        status.textContent = "請確認閘道　" + host;
        auth.hidden = false;
        secret.focus();
        limit(90000);
      });
      rfb.addEventListener("serververification", () => {
        if (current()) failure("無法驗證 VNC 伺服器。請檢查私有閘道。");
      });
      rfb.addEventListener("securityfailure", () => {
        if (current()) failure("VNC 驗證失敗，請確認主機設定和專用密碼。");
      });
      rfb.addEventListener("disconnect", () => {
        if (current()) failure("登入連線已中斷。請確認私有網路、TLS 憑證與 VNC 服務。");
      });
      rfb.addEventListener("connect", async () => {
        if (!current()) return;
        if (!challenged || !auth.hidden)
          return failure("主機未要求 VNC 密碼，已停止連線。請先啟用驗證。");
        clearTimeout(timeout);
        try {
          await save(url);
        } catch {
          if (current()) failure("配對已變更或無法儲存閘道，請重新確認裝置。");
          return;
        }
        if (!current()) return;
        saved = url;
        $("login-title").textContent = host;
        card.hidden = true;
        screen.hidden = $("login-keys").hidden = $("login-sas").hidden = false;
        rfb.viewOnly = false;
        rfb.focus();
        limit(300000);
      });
    } catch {
      if (current()) failure("無法啟動內建登入畫面，請確認程式已更新。");
    }
  }
  $("login-name").textContent = pair.name;
  endpoint.value = saved;
  reset();
  status.textContent = "使用內建 noVNC 連接 Windows。完成登入後按「接回 Uniway」。";
  dialog.showModal();
  on(config, "submit", e => { e.preventDefault(); if (e.isTrusted) connect(); });
  on($("login-edit"), "click", () => {
    reset();
    status.textContent = "請核對這台電腦的私有登入閘道。";
    endpoint.focus();
  });
  on(auth, "submit", e => {
    e.preventDefault();
    if (!e.isTrusted || auth.hidden || !rfb || !secret.value) return;
    auth.hidden = true;
    status.textContent = "正在驗證…";
    try { rfb.sendCredentials({password: secret.value}); }
    finally { secret.value = ""; }
  });
  on($("login-clear"), "click", async () => {
    try {
      await save("");
      if (signal.aborted) return;
      saved = endpoint.value = "";
      failure("已移除此裝置的登入閘道。");
    } catch {
      if (!signal.aborted) failure("無法更新配對，請重新選取裝置。");
    }
  });
  on($("login-keys"), "click", () => {
    if (!$("login-keypad").hidden) return hideKeys();
    $("login-keypad").hidden = false;
    ime.focus();
  });
  on($("login-sas"), "click", () => rfb?.sendCtrlAltDel());
  on($("login-backspace"), "click", () => rfb?.sendKey(0xff08, "Backspace"));
  on($("login-enter"), "click", () => rfb?.sendKey(0xff0d, "Enter"));
  // Physical keyboards are handled by noVNC. The Android IME has no
  // canvas input target. Consume each committed character and immediately
  // clear the temporary input, without using either clipboard.
  on(ime, "input", e => {
    if (e.isComposing) return;
    const chars = ime.value;
    ime.value = "";
    if (rfb && !screen.hidden && e.isTrusted)
      for (const ch of chars) rfb.sendKey(lookup(ch.codePointAt(0)));
  });
  on(ime, "keydown", e => {
    if (!e.isComposing && ["Backspace", "Enter"].includes(e.key)) {
      e.preventDefault();
      rfb?.sendKey(e.key === "Enter" ? 0xff0d : 0xff08, e.key);
    }
  });
  on(ime, "paste", e => e.preventDefault());
  on(dialog, "cancel", e => { e.preventDefault(); exit(false); });
  on($("login-exit"), "click", () => exit(false));
  on($("login-return"), "click", () => exit(true));
  on(document, "visibilitychange", () => {
    if (document.hidden) failure("已關閉背景登入畫面。需要時請重新連線。");
  });
  signal.addEventListener("abort", () => {
    reset();
    endpoint.value = "";
    dialog.close();
  }, {once: true});
  if (saved) connect();
}

// A keypad for a live, authenticated Windows display. There is no local
// Windows password field and no buffer of the user's keystrokes.
export function lockedDesktop(name, signal, send, exit) {
  const dialog = $("locked-desktop"), canvas = $("lock-image");
  const ctx = canvas.getContext("2d");
  let generation = "", sequence = 0;
  const on = (node, event, handler) => node.addEventListener(event, handler, {signal});
  const active = () => !signal.aborted && dialog.open && generation && !document.hidden;
  const digit = key => /^[0-9]$/.test(key) || ["Space", "Backspace", "Enter"].includes(key);
  $("lock-device-name").textContent = name;
  on($("lock-tools"), "click", e => {
    if (!e.isTrusted || !active()) return;
    const key = e.target.closest("button")?.dataset.key;
    if (key && digit(key)) send(generation, {key});
  });
  on(dialog, "keydown", e => {
    if (!active() || !e.isTrusted || e.altKey || e.ctrlKey || e.metaKey) return;
    const key = e.key === " " ? "Space" : e.key;
    if (!digit(key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) send(generation, {key});
  });
  on(canvas, "click", e => {
    if (!e.isTrusted || !active()) return;
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
    const x = .5 + (e.clientX - rect.left - rect.width / 2) / (canvas.width * scale);
    const y = .5 + (e.clientY - rect.top - rect.height / 2) / (canvas.height * scale);
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) send(generation, {tap: true, x, y});
  });
  on(dialog, "cancel", e => { e.preventDefault(); exit(); });
  on($("lock-exit"), "click", exit);
  on(document, "visibilitychange", () => { if (document.hidden) exit(); });
  signal.addEventListener("abort", () => {
    generation = "";
    dialog.close();
    canvas.width = canvas.height = 1;
    $("lock-device-name").textContent = "";
  }, {once: true});
  return async payload => {
    if (document.hidden) return exit();
    const id = new TextDecoder().decode(payload.subarray(0, 32));
    if (!/^[a-f0-9]{32}$/.test(id) || (generation && generation !== id)) return;
    const serial = ++sequence;
    const bitmap = await createImageBitmap(new Blob([payload.subarray(32)], {type: "image/jpeg"}));
    try {
      if (signal.aborted || sequence !== serial || document.hidden) return;
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      ctx.drawImage(bitmap, 0, 0);
      generation = id;
      if (!dialog.open) {
        dialog.showModal();
        canvas.focus({preventScroll: true});
      }
    } finally { bitmap.close(); }
  };
}
