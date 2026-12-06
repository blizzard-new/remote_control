// Store proportions of the usable area so the handle stays reachable after rotation.
export function floatingTools(space, handle, menu) {
  const key = "rc-floating-tools-position";
  let position = { x: 1, y: 0.5 };
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved && [saved.x, saved.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1))
      position = saved;
  } catch { /* Storage can be unavailable in an embedded browser. */ }

  const clamp = n => Math.max(0, Math.min(1, n));
  let drag = null;

  function layout() {
    if (!space.clientHeight || !space.clientWidth) return;
    const x = Math.round(position.x * Math.max(0, space.clientWidth - handle.offsetWidth));
    const y = Math.round(position.y * Math.max(0, space.clientHeight - handle.offsetHeight));
    space.style.setProperty("--tool-x", x + "px");
    space.style.setProperty("--tool-y", y + "px");
    if (!menu.hidden) {
      const below = space.clientHeight - y - handle.offsetHeight - 6;
      menu.classList.toggle("open-above", below < menu.scrollHeight && y - 6 > below);
    }
  }

  function fitViewport() {
    const v = window.visualViewport;
    if (v) {
      space.style.setProperty("--visible-left", Math.max(0, v.offsetLeft) + "px");
      space.style.setProperty("--visible-top", Math.max(0, v.offsetTop) + "px");
      space.style.setProperty("--visible-right", Math.max(0, innerWidth - v.offsetLeft - v.width) + "px");
      space.style.setProperty("--visible-bottom", Math.max(0, innerHeight - v.offsetTop - v.height) + "px");
    }
    layout();
  }

  function setOpen(open) {
    menu.hidden = !open;
    handle.setAttribute("aria-expanded", String(open));
    handle.setAttribute("aria-label", open ? "收合遠端工具" : "展開遠端工具");
    if (!open) {
      for (const panel of menu.querySelectorAll("details[open]")) panel.open = false;
      menu.scrollTop = 0;
    }
    layout();
  }

  handle.addEventListener("pointerdown", e => {
    if (!e.isPrimary || e.button !== 0 || drag) return;
    const rect = handle.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    handle.setPointerCapture(e.pointerId);
  });
  function move(e) {
    if (!drag || drag.id !== e.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      drag.moved = true;
      setOpen(false);
    }
    const rect = space.getBoundingClientRect();
    position = {
      x: clamp((e.clientX - rect.left - drag.dx) / Math.max(1, rect.width - handle.offsetWidth)),
      y: clamp((e.clientY - rect.top - drag.dy) / Math.max(1, rect.height - handle.offsetHeight)),
    };
    layout();
  }
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", e => {
    if (drag?.id !== e.pointerId) return;
    move(e);
    if (drag.moved) {
      try { localStorage.setItem(key, JSON.stringify(position)); } catch { /* Keep it for this session. */ }
    } else {
      setOpen(menu.hidden);
    }
    drag = null;
  });
  handle.addEventListener("lostpointercapture", () => { drag = null; });
  handle.addEventListener("pointercancel", () => { drag = null; });
  // Android can suppress the compatibility click immediately after a touch drag.
  // Pointer taps finish on pointerup; keyboard and assistive activation use click.
  handle.addEventListener("click", e => {
    if (e.detail === 0 && !e.pointerType) setOpen(menu.hidden);
  });
  space.addEventListener("keydown", e => {
    if (e.key === "Escape" && !menu.hidden) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      handle.focus({ preventScroll: true });
    }
  });
  space.parentElement.addEventListener("pointerdown", e => {
    if (!menu.hidden && !space.contains(e.target)) setOpen(false);
  });
  const observer = new ResizeObserver(layout);
  observer.observe(space);
  observer.observe(menu);
  menu.addEventListener("toggle", layout, true);
  window.visualViewport?.addEventListener("resize", fitViewport);
  window.visualViewport?.addEventListener("scroll", fitViewport);
  fitViewport();
  return () => {
    if (drag && handle.hasPointerCapture(drag.id)) handle.releasePointerCapture(drag.id);
    drag = null;
    setOpen(false);
  };
}
