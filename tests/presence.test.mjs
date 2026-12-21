import test from "node:test";
import assert from "node:assert/strict";
import { checkPresence, PresenceMonitor } from "../web/presence.mjs";
import { newInvite, PRESENCE_PREFIX, Relay, roomName } from "../web/relay.mjs";

const pair = { name: "Lab PC", address: "https://relay.invalid", listen: newInvite(), dial: newInvite() };

test("presence never creates a peer or calls the approval path", async () => {
  const sent = [];
  const host = new Relay(pair.address, true, pair.dial, { paired: assert.fail });
  host.ws = { readyState: 1, send: data => sent.push(JSON.parse(data)) };
  await host.receive(JSON.stringify({ t: "join", id: 22, nonce: PRESENCE_PREFIX + "0".repeat(24) }));
  assert.deepEqual(sent.map(m => [m.t, m.id]), [["hello", 22], ["drop", 22]]);
  assert.equal(host.peers.size, 0);
});

test("the same listener works with old hosts, and a relay registration is not a reply", async t => {
  const sockets = [];
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  let responses;
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url;
      this.sent = [];
      sockets.push(this);
      queueMicrotask(() => this.onopen());
    }
    send(message) {
      this.sent.push(JSON.parse(message));
      for (const data of responses) this.onmessage?.({ data: JSON.stringify(data) });
    }
    close() { this.closed = true; }
  };
  const waiting = {t: "waiting", id: 12};
  const hello = {t: "hello", id: 12, nonce: "a".repeat(32)};
  for (const [messages, expected] of [
    [[waiting, hello], "online"], [[{t: "unavailable"}], "offline"],
    [[waiting], "unknown"], [[hello], "unknown"],
    [[waiting, {...hello, id: 111}], "unknown"], [[waiting, {t: "left"}], "unknown"],
    [[waiting, {...hello, nonce: "bad"}], "unknown"],
  ]) {
    responses = messages;
    assert.equal(await checkPresence(pair, new AbortController().signal, 30), expected);
    const socket = sockets.at(-1);
    assert.equal(socket.closed, true);
    assert.equal(socket.sent.length, 1);
    assert.equal(socket.url, "wss://relay.invalid/v1/session");
    const [first] = socket.sent;
    assert.deepEqual(first, {role: "viewer", room: await roomName(pair.dial), nonce: first.nonce});
    assert.match(first.nonce, /^55525031[a-f0-9]{24}$/);
  }
});

test("late results cannot overwrite a live session, a forgotten device or a network outage", async () => {
  const requests = [];
  const monitor = new PresenceMonitor(() => {}, (device, signal) =>
    new Promise(resolve => requests.push({device, signal, resolve})));
  const other = {...pair, listen: newInvite(), dial: newInvite()};
  monitor.sync([pair, other], new Set(), true, true);
  assert.equal(requests.length, 2);
  monitor.sync([pair], new Set([pair.listen]), true, true);
  for (const request of requests) {
    assert.ok(request.signal.aborted);
    request.resolve("offline");
  }
  await Promise.resolve();
  assert.equal(monitor.state(pair), "connected");
  assert.equal(monitor.entries.size, 1);
  monitor.sync([pair], new Set(), true, true);
  assert.equal(monitor.state(pair), "checking");
  monitor.sync([pair], new Set(), true, false);
  requests.at(-1).resolve("online");
  await Promise.resolve();
  assert.equal(monitor.state(pair), "unknown");
  monitor.sync([pair], new Set(), false, true);
  assert.equal(requests.length, 3);
  monitor.sync([pair], new Set(), true, true);
  assert.equal(requests.length, 4);
  monitor.sync([], new Set(), false, false);
  assert.ok(requests.at(-1).signal.aborted);
});

test("bound concurrent checks and stop polling offscreen", async () => {
  const starts = [];
  const monitor = new PresenceMonitor(() => {}, (device, signal) =>
    new Promise(resolve => starts.push({resolve, signal})));
  const devices = Array.from({length: 16}, () => ({...pair, listen: newInvite(), dial: newInvite()}));
  monitor.sync(devices, new Set(), true, true);
  assert.equal(starts.length, 3);
  starts[0].resolve("online");
  await Promise.resolve();
  assert.equal(starts.length, 4);
  monitor.sync(devices, new Set(), false, true);
  assert.ok(starts.slice(1).every(s => s.signal.aborted));
});

test("two saved computers refresh automatically without a manual action", async t => {
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: 100000});
  const other = {...pair, listen: newInvite(), dial: newInvite()};
  let online = pair;
  const monitor = new PresenceMonitor(() => {}, async device => device === online ? "online" : "offline");
  monitor.sync([pair, other], new Set(), true, true);
  await Promise.resolve();
  assert.deepEqual([monitor.state(pair), monitor.state(other)], ["online", "offline"]);
  online = other;
  t.mock.timers.tick(12001);
  await Promise.resolve();
  assert.deepEqual([monitor.state(pair), monitor.state(other)], ["offline", "online"]);
  monitor.sync([], new Set(), false, false);
});
