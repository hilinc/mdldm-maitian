import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function setupShim(t, { closeDelayMs = 20, hangClose = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'maitian-shim-close-'));
  const cfg = path.join(dir, 'cfg.json'), previous = process.env.MAITIAN_CONFIG;
  process.env.MAITIAN_CONFIG = cfg;
  await writeFile(cfg, JSON.stringify({ chromePort: 9333, chromeProfile: path.join(dir, 'default') }));
  t.after(async () => {
    if (previous === undefined) delete process.env.MAITIAN_CONFIG; else process.env.MAITIAN_CONFIG = previous;
    await rm(dir, { recursive: true, force: true });
  });

  const closedTargets = [], sockets = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url);
    return { ok: true, json: async () => ({ webSocketDebuggerUrl: `ws://127.0.0.1:${u.port}/devtools/browser/test` }) };
  });

  class DelayedSocket {
    next = 0;
    constructor(url) {
      this.port = url.port;
      this.readyState = 1;
      this.rooms = [];
      sockets.push(this);
      queueMicrotask(() => this.onopen());
    }
    send(raw) {
      const { id, method, params } = JSON.parse(raw);
      const reply = (result = {}) => {
        if (this.readyState !== 1) return;
        this.onmessage?.({ data: JSON.stringify({ id, result }) });
      };
      if (method === 'Target.createTarget') {
        const targetId = String(++this.next);
        this.rooms.push({ targetId, type: 'page', url: params.url });
        queueMicrotask(() => reply({ targetId }));
        return;
      }
      if (method === 'Target.attachToTarget') {
        setTimeout(() => reply({ sessionId: `${this.port}:${params.targetId}` }), closeDelayMs);
        return;
      }
      if (method === 'Page.enable') {
        setTimeout(() => reply({}), closeDelayMs);
        return;
      }
      if (method === 'Target.closeTarget') {
        if (hangClose) return;
        setTimeout(() => {
          if (this.readyState !== 1) return;
          closedTargets.push(params.targetId);
          this.rooms = this.rooms.filter(x => x.targetId !== params.targetId);
          reply({ success: true });
          this.onmessage?.({ data: JSON.stringify({ method: 'Target.targetDestroyed', params: { targetId: params.targetId } }) });
        }, closeDelayMs);
        return;
      }
      queueMicrotask(() => reply({}));
    }
    close() { this.readyState = 3; this.onclose?.(); }
  }

  const realWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = DelayedSocket;
  t.after(() => { globalThis.WebSocket = realWebSocket; });

  const mod = await import(`../src/chrome-shim.mjs?case=${Date.now()}-${Math.random()}`);
  return { ...mod, closedTargets, sockets };
}

test('closeConnection waits for unawaited tabs.remove after debugger.detach (Issue #114)', async (t) => {
  const { chrome, closeConnection, closedTargets, sockets } = await setupShim(t, { closeDelayMs: 15 });

  const tab1 = await chrome.tabs.create({ url: 'https://member.bilibili.com/platform/upload/video/frame' });
  const tab2 = await chrome.tabs.create({ url: 'https://creator.douyin.com/' });
  await chrome.debugger.attach({ tabId: tab1.id });
  await chrome.debugger.attach({ tabId: tab2.id });

  // 复现插件 preflight：先 detach 清空 sessionId，再 fire-and-forget 调 tabs.remove
  await chrome.debugger.detach({ tabId: tab1.id });
  await chrome.debugger.detach({ tabId: tab2.id });
  chrome.tabs.remove(tab1.id).catch(() => {});
  chrome.tabs.remove([tab2.id]).catch(() => {});

  // 短命进程立刻断开连接，应等挂起的 Target.closeTarget 发完再关闭 ws
  await closeConnection(2000);
  assert.deepEqual(closedTargets.sort(), ['1', '2']);
  assert.ok(sockets.every(s => s.readyState === 3));
});

test('closeConnection enforces timeout when Target.closeTarget hangs', async (t) => {
  const { chrome, closeConnection, closedTargets, sockets } = await setupShim(t, { closeDelayMs: 5, hangClose: true });

  const tab = await chrome.tabs.create({ url: 'https://member.bilibili.com/' });
  chrome.tabs.remove(tab.id).catch(() => {});

  const start = Date.now();
  await closeConnection(120);
  const elapsed = Date.now() - start;

  assert.equal(closedTargets.length, 0);
  assert.ok(elapsed < 1000, `expected bounded timeout, took ${elapsed}ms`);
  assert.ok(sockets.every(s => s.readyState === 3));
});
