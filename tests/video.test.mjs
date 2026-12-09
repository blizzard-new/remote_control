import assert from "node:assert/strict";
import test from "node:test";
import { Relay } from "../web/relay.mjs";
import {
  ImageAssembly,
  imagePiece,
  jpegReference,
  rowPatch,
  restoreRowPatch,
  MAX_IMAGE,
  PIECE_BYTES,
} from "../web/video.mjs";

test("only complete, bounded, ordered relay images reach the decoder", () => {
  const image = new Uint8Array(2 * PIECE_BYTES + 10);
  image.fill(101, PIECE_BYTES);
  image[image.length - 1] = 111;
  const receiver = new ImageAssembly();
  const finish = imagePiece(image, 2 * PIECE_BYTES, 7);
  const first = imagePiece(image, 0, 7);
  const middle = imagePiece(image, PIECE_BYTES, 7);
  assert.equal(receiver.accept(middle), undefined);
  assert.equal(receiver.accept(first), undefined);
  assert.equal(receiver.accept(finish), undefined);
  assert.equal(receiver.accept(middle), undefined);
  assert.equal(receiver.accept(first), undefined);
  assert.equal(receiver.accept(first), undefined);
  assert.equal(receiver.accept(middle), undefined);
  assert.deepEqual(receiver.accept(finish), { image, serial: 7 });
  const malformed = first.slice();
  new DataView(malformed.buffer).setUint32(0, MAX_IMAGE + 1);
  assert.equal(receiver.accept(malformed), undefined);
  assert.equal(receiver.image, null);
});

test("switching monitors can cancel a frame without waiting on its acknowledgment", async () => {
  const relay = new Relay("http://127.0.0.1", true, "", {});
  relay.ws = { readyState: 1, bufferedAmount: 0 };
  const peer = {};
  relay.peers.set(7, peer);
  const sent = [];
  relay.send = async (id, type, packet) => {
    sent.push([type, packet]);
    relay.cancelImage(id);
  };
  await relay.sendImage(7, new Uint8Array(3 * PIECE_BYTES), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 4);
  assert.equal(peer.sendingImage, false);
});

test("a cold relay transmits the first two pieces immediately and shares its byte budget", () => {
  const relay = new Relay("", true, "", {});
  const piece = PIECE_BYTES + 64;
  assert.equal(relay.mediaDelay(piece, 0), 0);
  assert.equal(relay.mediaDelay(piece, 0), 0);
  const wait = relay.mediaDelay(piece, 0);
  assert.ok(wait > 0 && wait < 69);
  assert.equal(relay.mediaDelay(piece, wait - 1), 1);
  assert.equal(relay.mediaDelay(piece, wait), 0);
  let inWindow = 0;
  for (let ms = 1000; ms < 2000; ms++)
    while (relay.mediaDelay(piece, ms) === 0) inWindow += piece;
  assert.ok(inWindow > 3_200_000 && inWindow < 4_500_000);
});

test("scroll row references reconstruct the exact compressed image, including shifted markers", () => {
  function image(rows, width = 16000) {
    const bytes = [255, 216, 255, 221, 0, 4, 0, 90, 255, 218, 0, 2];
    rows.forEach((color, i) => {
      bytes.push(...new Array(width).fill(color), 255, 0, 255, i + 1 === rows.length ? 217 : 208 + i % 8);
    });
    return Uint8Array.from(bytes);
  }
  const rows = Array.from({ length: 30 }, (_, i) => i);
  const compact = image(rows, 1200);
  const compactNext = image([88, ...rows.slice(0, 29)], 1200);
  const compactBase = jpegReference(4, compact);
  assert.equal(rowPatch(compactBase, compactNext), null); // legacy receiver
  const smallPatch = rowPatch(compactBase, compactNext, true);
  assert.ok(smallPatch.length < 2500);
  assert.deepEqual(restoreRowPatch(compactBase, smallPatch), compactNext);
  const original = image(rows), base = jpegReference(5, original);
  const next = image([88, ...rows.slice(0, 29)]);
  const patch = rowPatch(base, next);
  assert.ok(patch.length < 20000);
  assert.deepEqual(restoreRowPatch(base, patch), next);
  assert.equal(restoreRowPatch({ ...base, serial: 6 }, patch), null);
  assert.equal(restoreRowPatch(base, patch.slice(0, -1)), null);
  const corrupt = patch.slice();
  new DataView(corrupt.buffer).setUint32(16, MAX_IMAGE + 1);
  assert.equal(restoreRowPatch(base, corrupt), null);
  assert.equal(rowPatch(base, image(rows.map((c) => c + 100))), null);
  assert.equal(jpegReference(1, new Uint8Array(500)), null);
  assert.equal(restoreRowPatch(null, original), null);
});

test("a slow viewer can have only one outstanding compressed row update", async () => {
  const relay = new Relay("", true, "", {});
  relay.ws = { readyState: 1, bufferedAmount: 0 };
  relay.peers.set(1, {});
  const packets = [];
  relay.send = async (_id, type, bytes) => packets.push({ type, bytes });
  const frame = Uint8Array.of(0x55, 0x52, 0x44, 0x31);
  const waiting = relay.sendImage(1, frame, true, true);
  await relay.sendImage(1, frame, true, true);
  assert.equal(packets.length, 1);
  assert.equal(packets[0].type, 6);
  assert.deepEqual(packets[0].bytes.slice(4), frame);
  const serial = new DataView(packets[0].bytes.buffer).getUint32(0);
  relay.imageReceived(1, serial + 1);
  assert.equal(relay.peers.get(1).sendingImage, true);
  relay.imageReceived(1, serial);
  assert.equal(await waiting, serial);
  assert.equal(relay.peers.get(1).sendingImage, false);
});

test("windowed frames overlap a delayed receipt but cannot queue a third frame", async () => {
  const relay = new Relay("", true, "", {});
  relay.ws = { readyState: 1, bufferedAmount: 0 };
  const peer = {};
  relay.peers.set(1, peer);
  const packets = [];
  relay.send = async (_id, type, bytes) => {
    packets.push([type, new DataView(bytes.buffer).getUint32(0)]);
  };
  const image = Uint8Array.of(255, 216, 255, 217);
  assert.equal(await relay.sendImage(1, image, true, false, 30), 1);
  const second = relay.sendImage(1, image, true, true, 30);
  await relay.sendImage(1, image, true, true, 30);
  assert.deepEqual(packets, [[7, 1], [6, 2]]);
  relay.imageReceived(1, 1);
  assert.equal(await second, 2);
  const third = relay.sendImage(1, image, true, false, 30);
  await Promise.resolve();
  assert.equal(peer.receipts.size, 2);
  relay.cancelImage(1);
  assert.equal(await third, undefined);
  assert.equal(peer.receipts.size, 0);
  relay.imageReceived(1, 2); // late acknowledgment from the previous screen
  assert.equal(await relay.sendImage(1, image, true, false, 30), 4);
  relay.imageReceived(1, 4);
  assert.equal(peer.receipts.size, 0);
});

test("the frame window covers the base RTT at the selected fps and stays bounded", async () => {
  const relay = new Relay("", true, "", {});
  relay.ws = { readyState: 1, bufferedAmount: 0 };
  const peer = { imageRtt: 95 };
  relay.peers.set(1, peer);
  relay.send = async () => {};
  const frame = Uint8Array.of(255, 216, 255, 217);
  for (let serial = 1; serial <= 3; serial++)
    assert.equal(await relay.sendImage(1, frame, true, false, 30), serial);
  const fourth = relay.sendImage(1, frame, true, false, 30);
  await Promise.resolve();
  assert.equal(peer.receipts.size, 4);
  assert.equal(await relay.sendImage(1, frame, true, false, 30), undefined);
  peer.receipts.get(1).sentAt = performance.now() - 500;
  relay.imageReceived(1, 1);
  assert.equal(await fourth, 4);
  assert.equal(peer.imageRtt, 95);
  relay.cancelImage(1);
  peer.imageRtt = 1000;
  for (let serial = 5; serial < 12; serial++)
    assert.equal(await relay.sendImage(1, frame, true, false, 60), serial);
  const last = relay.sendImage(1, frame, true, false, 60);
  await Promise.resolve();
  assert.equal(peer.receipts.size, 8);
  relay.cancelImage(1);
  assert.equal(await last, undefined);
});

test("relay send prioritizes control/input packets ahead of queued video chunks", async () => {
  const relay = new Relay("http://127.0.0.1", true, "", {});
  const transmitted = [];
  relay.ws = { readyState: 1, bufferedAmount: 0, send(packet) { transmitted.push(packet[4]); } };
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  let seals = 0;
  relay.peers.set(1, {
    cipher: {
      async seal(bytes) {
        if (++seals === 1) await firstGate;
        return bytes;
      },
    },
    high: [],
    low: [],
    pumping: false,
    pending: 0,
  });
  const p1 = relay.send(1, 4, Uint8Array.of(10));
  const p2 = relay.send(1, 4, Uint8Array.of(20));
  const p3 = relay.send(1, 1, Uint8Array.of(99));
  releaseFirst();
  await Promise.all([p1, p2, p3]);
  // First chunk was already in flight; control packet (type 1) jumps ahead of queued chunk #2 (type 4).
  assert.deepEqual(transmitted, [4, 1, 4]);
});
