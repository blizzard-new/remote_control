// Matches the visible picture in a centered video with object-fit: contain.
export function pictureBounds(video) {
  const rect = video.getBoundingClientRect();
  const sourceWidth = video.videoWidth ?? video.width;
  const sourceHeight = video.videoHeight ?? video.height;
  if (!(sourceWidth > 0 && sourceHeight > 0 && rect.width > 0 && rect.height > 0)) return null;
  const scale = Math.min(rect.width / sourceWidth, rect.height / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  return { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height };
}

export function screenPoint(bounds, clientX, clientY, clamp = false) {
  if (!bounds || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  const x = (clientX - bounds.left) / bounds.width;
  const y = (clientY - bounds.top) / bounds.height;
  if (!clamp && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}

export function wheelPixels(event, bounds, lineHeight = 16) {
  // Read deltaMode first. Some browsers choose compatible units based on access order.
  const mode = event.deltaMode;
  const dx = event.deltaX * (mode === 2 ? bounds.width : mode === 1 ? lineHeight : 1);
  const dy = event.deltaY * (mode === 2 ? bounds.height : mode === 1 ? lineHeight : 1);
  return Number.isFinite(dx) && Number.isFinite(dy) ? { dx, dy } : null;
}

// Send isolated input immediately. A burst gets one position or accumulated
// wheel delta per interval, with discrete input kept in its original order.
export function paceInput(send, clock = performance, timers = globalThis) {
  const interval = 1000 / 120;
  let last = -Infinity, pending = null, timer = null;
  function flush() {
    timers.clearTimeout(timer);
    timer = null;
    if (!pending) return;
    const event = pending;
    pending = null;
    last = clock.now();
    send(event);
  }
  function push(event) {
    if (event.kind !== "move" && event.kind !== "wheel") {
      flush();
      send(event);
      return;
    }
    if (pending && pending.kind !== event.kind) flush();
    if (pending && event.kind === "wheel") {
      const dx = pending.dx + event.dx, dy = pending.dy + event.dy;
      const sameSpot = (event.x === pending.x || Math.abs(event.x - pending.x) < 0.015) &&
        (event.y === pending.y || Math.abs(event.y - pending.y) < 0.015);
      if (sameSpot && event.precise === pending.precise &&
          pending.dx * event.dx >= 0 && pending.dy * event.dy >= 0 &&
          Math.abs(dx) <= 8192 && Math.abs(dy) <= 8192) {
        event = { ...event, dx, dy };
      } else flush();
    }
    pending = event;
    const wait = interval - (clock.now() - last);
    if (wait <= 0) flush();
    else if (timer === null) timer = timers.setTimeout(flush, Math.ceil(wait));
  }
  return { push, cancel() {
    timers.clearTimeout(timer);
    timer = pending = null;
    last = -Infinity;
  } };
}

export function tapKey(send, code) {
  send({ kind: 'key', code, down: true });
  send({ kind: 'key', code, down: false });
}

// A remote editor needs a local caret even when the remote text is unknown.
// Let native IME deletes edit this buffer before replenishing it; cancelling
// beforeinput can leave Android's InputConnection believing the buffer is empty.
export function bindRemoteEditor(field, {onKey, onText, onEscape}) {
  const anchor = "\u200b";
  let composing = false, compositionTimer, caretTimer, editorGeneration = 0;
  function syncAndroidEditor() {
    const bridge = field.ownerDocument.defaultView.ViewerScreen;
    if (!bridge?.setRemoteEditor) return;
    const active = !field.hidden && !composing && field.ownerDocument.activeElement === field;
    const token = active ? ++editorGeneration : 0;
    field.dataset.remoteEditor = String(token);
    bridge.setRemoteEditor(token);
  }
  field.addEventListener('focus', syncAndroidEditor);
  field.addEventListener('blur', () => {
    field.dataset.remoteEditor = '0';
    field.ownerDocument.defaultView.ViewerScreen?.setRemoteEditor?.(0);
  });
  field.addEventListener('remote-delete', e => {
    if (field.hidden || composing || field.ownerDocument.activeElement !== field ||
        !Number.isInteger(e.detail) || Math.abs(e.detail) > 128) return;
    for (let i = 0; i < Math.abs(e.detail); i++) onKey(e.detail < 0 ? 'Backspace' : 'Delete');
  });
  function reset() {
    field.value = anchor + anchor;
    field.setSelectionRange(1, 1);
  }
  function commit(pasted = false) {
    if (composing || field.hidden) return;
    const text = field.value.replace(/^\u200b/, "").replace(/\u200b$/, "");
    if (text) onText(text, pasted);
    reset();
  }
  field.addEventListener('compositionstart', () => {
    composing = true;
    syncAndroidEditor();
  });
  field.addEventListener('compositionend', () => {
    composing = false;
    syncAndroidEditor();
    clearTimeout(compositionTimer);
    compositionTimer = setTimeout(commit, 0);
  });
  field.addEventListener('keydown', e => {
    if (e.isComposing || composing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onEscape();
    } else if (['Enter', 'Tab', 'Backspace', 'Delete'].includes(e.key)) {
      e.preventDefault();
      onKey(e.key);
    }
  });
  field.addEventListener('beforeinput', e => {
    if (!composing && !e.isComposing && e.cancelable &&
        (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak')) {
      e.preventDefault();
      onKey('Enter');
    }
  });
  field.addEventListener('input', e => {
    if (composing || e.isComposing || field.hidden) return;
    if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward' ||
        (!e.inputType && field.value.length < 2 && !field.value.replace(anchor, ''))) {
      onKey(e.inputType === 'deleteContentForward' ? 'Delete' : 'Backspace');
    } else if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      onKey('Enter');
    } else {
      commit(e.inputType === 'insertFromPaste');
      return;
    }
    reset();
    // Some WebViews apply the IME's final selection after dispatching input.
    clearTimeout(caretTimer);
    caretTimer = setTimeout(() => {
      if (field.ownerDocument.activeElement === field && !composing && !field.hidden &&
          field.value === anchor + anchor) field.setSelectionRange(1, 1);
    }, 0);
  });
  if (field.ownerDocument.activeElement === field) syncAndroidEditor();
  return {reset, clear() {
    clearTimeout(caretTimer);
    clearTimeout(compositionTimer);
    composing = false;
    field.value = '';
  }};
}

export function attachInput(video, send, {detectText = false, repeatDelete = true, scrollScale = null} = {}) {
  const doc = video.ownerDocument;
  const win = doc.defaultView;
  const cleanup = new AbortController();
  const options = { signal: cleanup.signal, passive: false };
  const previousTabIndex = video.getAttribute('tabindex');
  const previousTouchAction = video.style.touchAction;
  if (video.tabIndex < 0) video.tabIndex = 0;
  video.style.touchAction = 'none';

  // Cache video bounding rect in real DOM environments to avoid forced layout on every pointermove.
  const canCacheRect = typeof ResizeObserver === 'function' && typeof Element === 'function' && video instanceof Element;
  let cachedRect = null;
  let resizeObserver = null;
  function invalidateRect() { cachedRect = null; }
  if (canCacheRect) {
    resizeObserver = new ResizeObserver(invalidateRect);
    resizeObserver.observe(video);
    win.addEventListener('resize', invalidateRect, { signal: cleanup.signal, passive: true });
    win.addEventListener('scroll', invalidateRect, { signal: cleanup.signal, passive: true, capture: true });
  }
  function boundsOfVideo() {
    const sourceWidth = video.videoWidth ?? video.width;
    const sourceHeight = video.videoHeight ?? video.height;
    const rect = canCacheRect ? (cachedRect ??= video.getBoundingClientRect()) : video.getBoundingClientRect();
    if (!(sourceWidth > 0 && sourceHeight > 0 && rect.width > 0 && rect.height > 0)) return null;
    const scale = Math.min(rect.width / sourceWidth, rect.height / sourceHeight);
    const width = sourceWidth * scale;
    const height = sourceHeight * scale;
    return { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height };
  }
  function scaledWheel(dx, dy, bounds) {
    const raw = typeof scrollScale === 'function' ? scrollScale(bounds) : 1;
    const factor = Number.isFinite(raw) && raw > 0 ? Math.min(6, Math.max(0.25, raw)) : 1;
    return {
      dx: Math.max(-8192, Math.min(8192, dx * factor)),
      dy: Math.max(-8192, Math.min(8192, dy * factor)),
    };
  }

  const touches = new Map();
  const keys = new Set();
  const buttons = [1, 4, 2]; // PointerEvent.buttons bits in DOM button index order.
  let mouseId = null;
  let mouseButtons = 0;
  let lastMoveX = NaN;
  let lastMoveY = NaN;
  let touchStart = null;
  let dragging = false;
  let multiTouch = false;
  let scrollAnchor = null;

  function reset() {
    touches.clear();
    keys.clear();
    mouseId = null;
    mouseButtons = 0;
    lastMoveX = NaN;
    lastMoveY = NaN;
    touchStart = null;
    dragging = false;
    multiTouch = false;
    scrollAnchor = null;
    invalidateRect();
    send({ kind: 'release' });
  }

  function centroid() {
    if (touches.size !== 2) return null;
    const [a, b] = touches.values();
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function position(event, clamp = false) {
    return screenPoint(boundsOfVideo(), event.clientX, event.clientY, clamp);
  }

  function syncButtons(mask, point) {
    buttons.forEach((bit, button) => {
      if ((mouseButtons ^ mask) & bit) send({ kind: 'button', button, down: Boolean(mask & bit), ...point });
    });
    mouseButtons = mask;
  }

  let serial = 0;
  function touchButton(down, point, tap = false) {
    send({ ...(tap && detectText ? {tap:++serial} : {}), kind: 'button', button: 0, down, ...point });
  }

  video.addEventListener('pointerdown', event => {
    invalidateRect();
    const point = position(event);
    if (!point) return;
    lastMoveX = point.x;
    lastMoveY = point.y;
    if (event.pointerType === 'touch') {
      if (mouseId !== null) return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size === 1) {
        touchStart = { x: event.clientX, y: event.clientY, point };
      } else {
        // A second finger turns a pending tap into scroll without clicking.
        if (dragging) touchButton(false);
        dragging = false;
        multiTouch = true;
        const center = centroid();
        if (center) scrollAnchor = screenPoint(boundsOfVideo(), center.x, center.y, true);
      }
    } else {
      if (touches.size || !(event.buttons & 7)) return;
      if (mouseId !== null && mouseId !== event.pointerId) return;
      mouseId = event.pointerId;
      syncButtons(event.buttons, point);
    }
    event.preventDefault();
    video.focus({ preventScroll: true });
    video.setPointerCapture(event.pointerId);
  }, options);

  video.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch') {
      if (touches.size || (mouseId !== null && mouseId !== event.pointerId)) return;
      if (mouseId === null && event.buttons) return;
      const point = position(event, mouseId !== null);
      if (!point) return;
      if (mouseId !== null) syncButtons(event.buttons, point);
      if (point.x === lastMoveX && point.y === lastMoveY) return;
      lastMoveX = point.x;
      lastMoveY = point.y;
      send({ kind: 'move', ...point });
      return;
    }
    if (!touches.has(event.pointerId)) return;
    const before = centroid();
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (multiTouch) {
      const after = centroid();
      if (before && after) {
        const dx = before.x - after.x;
        const dy = before.y - after.y;
        if (dx || dy) send({ kind: 'wheel', ...scaledWheel(dx, dy, boundsOfVideo()), precise: true, ...scrollAnchor });
      }
      return;
    }
    const point = position(event, true);
    if (!point) return;
    if (!dragging && Math.hypot(event.clientX - touchStart.x, event.clientY - touchStart.y) >= 6) {
      touchButton(true, touchStart.point);
      dragging = true;
    }
    if (dragging) send({ kind: 'move', ...point });
  }, options);

  video.addEventListener('pointerup', event => {
    const point = position(event, true);
    if (event.pointerType === 'touch') {
      if (!touches.delete(event.pointerId)) return;
      if (!multiTouch) {
        if (dragging) touchButton(false, point);
        else if (position(event)) {
          touchButton(true, point);
          touchButton(false, point, true);
        }
      }
      if (!touches.size) {
        dragging = false;
        multiTouch = false;
        touchStart = null;
        scrollAnchor = null;
      }
    } else if (mouseId === event.pointerId) {
      syncButtons(event.buttons & 7, point);
      if (!(event.buttons & 7)) {
        mouseId = null;
        lastMoveX = NaN;
        lastMoveY = NaN;
      }
    }
  }, options);

  function cancelPointer(event) {
    if (touches.has(event.pointerId) || mouseId === event.pointerId) reset();
  }
  video.addEventListener('pointercancel', cancelPointer, options);
  video.addEventListener('lostpointercapture', cancelPointer, options);
  video.addEventListener('contextmenu', event => {
    if (position(event)) event.preventDefault();
  }, options);
  // The Android viewer intercepts ACTION_SCROLL before WebView handles it.
  // Returning false lets WebView deliver the original event exactly once.
  function androidWheel(xFraction, yFraction, dxFraction, dyFraction) {
    if (cleanup.signal.aborted || doc.hidden) return false;
    if (![xFraction, yFraction, dxFraction, dyFraction].every(Number.isFinite)) return false;
    if (xFraction < 0 || xFraction > 1 || yFraction < 0 || yFraction > 1) return false;
    const viewport = win.visualViewport;
    const width = viewport?.width ?? win.innerWidth;
    const height = viewport?.height ?? win.innerHeight;
    if (!(width > 0 && height > 0)) return false;
    const clientX = (viewport?.offsetLeft ?? 0) + xFraction * width;
    const clientY = (viewport?.offsetTop ?? 0) + yFraction * height;
    if (doc.elementFromPoint(clientX, clientY) !== video) return false;
    const bounds = boundsOfVideo();
    const point = screenPoint(bounds, clientX, clientY);
    const dx = dxFraction * width;
    const dy = dyFraction * height;
    if (!point || !Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return false;
    send({ kind: 'wheel', ...scaledWheel(dx, dy, bounds), precise: Math.max(Math.abs(dx), Math.abs(dy)) < 48, ...point });
    return true;
  }
  win.remoteControlAndroidWheel = androidWheel;

  video.addEventListener('wheel', event => {
    const bounds = boundsOfVideo();
    const point = screenPoint(bounds, event.clientX, event.clientY);
    if (!point) return;
    const cssLineHeight = event.deltaMode === 1 ? parseFloat(win.getComputedStyle(video).lineHeight) : 0;
    const delta = wheelPixels(event, bounds, cssLineHeight || 16);
    if (!delta) return;
    event.preventDefault();
    if (delta.dx || delta.dy) {
      const precise = event.deltaMode === 0 && Math.max(Math.abs(delta.dx), Math.abs(delta.dy)) < 48;
      send({ kind: 'wheel', ...scaledWheel(delta.dx, delta.dy, bounds), precise, ...point });
    }
  }, options);
  video.addEventListener('keydown', event => {
    if (event.code === 'Escape' && event.shiftKey) {
      event.preventDefault();
      video.blur();
      return;
    }
    if (event.isComposing) return;
    const code = keyCode(event);
    if (!code) return;
    event.preventDefault();
    if (event.repeat && !keys.has(code)) return; // Focus was lost during a hold.
    if (repeatDelete && (code === 'Backspace' || code === 'Delete')) {
      if (!keys.has(code) || event.repeat) tapKey(send, code);
    } else if (!keys.has(code)) {
      send({ kind: 'key', code, down: true });
    }
    keys.add(code);
  }, options);
  function keyCode(event) {
    if (event.code && event.code !== 'Unidentified') return event.code;
    if (event.key === 'Backspace' || event.key === 'Delete') return event.key;
  }
  video.addEventListener('keyup', event => {
    const code = keyCode(event);
    if (keys.delete(code)) {
      event.preventDefault();
      if (!repeatDelete || (code !== 'Backspace' && code !== 'Delete'))
        send({ kind: 'key', code, down: false });
    }
  }, options);
  video.addEventListener('blur', reset, options);
  win.addEventListener('blur', reset, options);
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) reset();
  }, options);
  return () => {
    if (cleanup.signal.aborted) return;
    cleanup.abort();
    resizeObserver?.disconnect();
    if (win.remoteControlAndroidWheel === androidWheel) delete win.remoteControlAndroidWheel;
    reset();
    video.style.touchAction = previousTouchAction;
    if (previousTabIndex === null) video.removeAttribute('tabindex');
    else video.setAttribute('tabindex', previousTabIndex);
  };
}
