import { freshNonce, PRESENCE_PREFIX, relayEndpoint, roomName } from "./relay.mjs";

// A saved device has its own unguessable listener. Use only the relay greeting.
// Never create a viewer session, send a request packet or ask for screen access.
export async function checkPresence(pair, signal, timeout = 6000) {
  try {
    const endpoint = relayEndpoint(pair.address);
    const room = await roomName(pair.dial);
    if (signal.aborted) return "unknown";
    return await new Promise((resolve) => {
      const socket = new WebSocket(endpoint);
      let peer;
      const cancel = () => finish("unknown");
      const timer = setTimeout(cancel, timeout);
      function finish(state) {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
        socket.close();
        resolve(state);
      }
      signal.addEventListener("abort", cancel, { once: true });
      socket.onerror = socket.onclose = cancel;
      socket.onopen = () => {
        const nonce = PRESENCE_PREFIX + freshNonce().slice(PRESENCE_PREFIX.length);
        socket.send(JSON.stringify({ role: "viewer", room, nonce }));
      };
      socket.onmessage = ({ data }) => {
        try {
          const msg = JSON.parse(data);
          if (peer === undefined) {
            if (msg.t === "unavailable") return finish("offline");
            if (msg.t === "waiting" && Number.isSafeInteger(msg.id) && msg.id > 0) {
              peer = msg.id;
              return;
            }
          } else if (msg.t === "hello" && msg.id === peer && /^[0-9a-f]{32}$/.test(msg.nonce)) {
            // 'waiting' alone only confirms the relay still has a registration.
            return finish("online");
          }
        } catch { /* A malformed response says nothing about this computer. */ }
        cancel();
      };
    });
  } catch {
    return "unknown";
  }
}

export class PresenceMonitor {
  constructor(changed, check = checkPresence) {
    this.changed = changed;
    this.check = check;
    this.entries = new Map();
    this.starts = [];
  }

  state(pair) {
    return this.entries.get(pair.listen)?.state || "checking";
  }

  sync(pairs, connected, visible, network, refresh = false) {
    const next = new Map();
    const now = Date.now();
    for (const pair of pairs) {
      const old = this.entries.get(pair.listen);
      const same = old && pair.dial === old.pair.dial && pair.address === old.pair.address;
      const entry = same ? old : { pair, state: "checking", due: 0 };
      next.set(pair.listen, entry);
      if (connected.has(pair.listen)) {
        entry.state = "connected";
        entry.due = 0;
      } else if (!network) {
        entry.state = "unknown";
        entry.due = 0;
      } else if (entry.state === "connected" ||
                 (!this.visible && visible && now - (entry.checked || 0) >= 3000)) {
        entry.state = "checking";
        entry.due = 0;
      } else if (refresh) {
        entry.due = 0;
      }
    }
    for (const [key, entry] of this.entries) {
      if (entry !== next.get(key) || entry.state === "connected" || !visible || !network) {
        entry.request?.abort();
        entry.request = null;
      }
    }
    this.entries = next;
    this.visible = visible && network;
    this.tick();
  }

  tick() {
    clearTimeout(this.timer);
    const now = Date.now();
    const entries = Array.from(this.entries.values());
    this.starts = this.starts.filter(t => now - t < 60000);
    let pending = entries.filter(e => e.request).length;
    // Leave headroom for real connections under the relay's per-IP limit.
    const cadence = Math.max(12000, entries.length * 4000);
    let delay = Infinity;
    if (!this.visible) {
      this.changed(false);
      return;
    }
    for (const entry of entries.sort((a, b) => a.due - b.due)) {
      if (entry.state === "connected" || entry.request) continue;
      if (pending >= 3) break; // Completion restarts the scheduler.
      if (this.starts.length >= 24) {
        delay = this.starts[0] + 60000 - now;
        break;
      }
      if (entry.due > now) {
        delay = entry.due - now;
        break;
      }
      const request = entry.request = new AbortController();
      this.starts.push(now);
      pending++;
      this.check(entry.pair, request.signal).then(state => {
        if (request.signal.aborted || entry.request !== request) return;
        entry.request = null;
        entry.state = state;
        entry.checked = Date.now();
        entry.due = entry.checked + cadence;
        this.tick();
      });
    }
    if (Number.isFinite(delay)) this.timer = setTimeout(() => this.tick(), delay);
    this.changed(pending > 0);
  }
}
