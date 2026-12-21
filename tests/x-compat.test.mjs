import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'maitian-x-test-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
process.env.MAITIAN_CONFIG = path.join(root, 'config.json');
process.env.MAITIAN_DB = path.join(root, 'hub.db');
writeFileSync(process.env.MAITIAN_CONFIG, JSON.stringify({ chromeProfile: root, driver: 'direct', plugin: 'store' }));
const ext = path.join(root, 'Default/Extensions/eaaipbilkhibicihiollecmbpneikpnj/0.7.1_0');
mkdirSync(path.join(ext, 'lib'), { recursive: true });
writeFileSync(path.join(ext, 'manifest.json'), '{"version":"0.7.1"}');
writeFileSync(path.join(ext, 'package.json'), '{"type":"module"}');
writeFileSync(path.join(ext, 'lib/cdp.js'), '');
writeFileSync(path.join(ext, 'lib/publish.js'), `
  export const ADAPTERS = { x: {
    ready: "!!document.querySelector('[data-testid=tweetTextarea_0]') && !!document.querySelector('input[data-testid=fileInput]')",
    fill() { return 'original'; }
  }};
  export async function preflight() { return {x:{ok: globalThis.testPage(ADAPTERS.x.ready)}}; }
`);
const driver = await import('../src/driver.mjs');

function fixture() {
  const location = new URL('https://x.com/compose/post');
  const box = { value: '', focus() { document.activeElement = this; } };
  const file = { accept: 'image/jpeg,.mp4,video/mp4,video/quicktime' };
  const nodes = { textarea: box, 'input[type=file]': file, 'video[src], video source[src]': {} };
  const button = { innerText: 'Post', getAttribute: () => null, clicks: 0, click() { this.clicks++; } };
  const buttons = [button];
  const dialog = {
    innerText: 'Create post', querySelector: s => nodes[s] ?? null,
    querySelectorAll: s => s === 'button' ? buttons : nodes[s] ? [nodes[s]] : [],
  };
  const dialogs = [dialog];
  const legacy = {};
  const document = {
    querySelectorAll: s => s === '[role=dialog]' ? dialogs : [],
    querySelector: s => legacy[s] ?? null,
  };
  const run = expression => vm.runInNewContext(expression, { location, document });
  return { box, file, nodes, button, buttons, dialog, dialogs, location, legacy, run };
}

test('direct 驱动预检识别新版 X，保留旧版，首页和登录页不能通过', async () => {
  const f = fixture();
  globalThis.testPage = f.run;
  const ok = async () => (await driver.checkLogin(['x'])).x.ok;
  assert.equal(await ok(), true);
  f.location.pathname = '/home';
  assert.equal(await ok(), false);
  f.location.pathname = '/i/flow/login';
  assert.equal(await ok(), false);
  f.location.pathname = '/compose/post';
  f.dialogs.length = 0;
  assert.equal(await ok(), false);
  f.legacy['[data-testid=tweetTextarea_0]'] = {};
  f.legacy['input[data-testid=fileInput]'] = {};
  assert.equal(await ok(), true);
  delete globalThis.testPage;
});

const { compatibleX, xCheck, xFilled, xReady } = await import('../src/x-compat.mjs');
const { findX } = await import('../src/x-lookup.mjs');

test('发帖页排除同页其他弹窗、纯图片上传框和仿冒域名', () => {
  const f = fixture();
  assert.equal(f.run(xFilled), false);
  f.box.value = '内容';
  assert.equal(f.run(xFilled), true);
  f.dialogs.push(f.dialog);
  assert.equal(f.run(xReady), false);
  f.dialogs.pop();
  f.file.accept = 'image/png';
  assert.equal(f.run(xReady), false);
  f.file.accept = 'video/mp4';
  f.location.hostname = 'notx.com';
  assert.equal(f.run(xReady), false);
});

test('旧页面委托原适配器，新页面聚焦、回读多行正文后只用弹窗内的上传框', async () => {
  const f = fixture(), files = [];
  let old = true;
  const cdp = {
    evaluate: async (_, js) => js === 'oldReady' ? old : f.run(js),
    insertText: async (_, text) => { f.box.value = text; },
    setFiles: async (_, js, paths) => { assert.equal(f.run(js), f.file); files.push(...paths); },
    sleep: async () => {},
  };
  const adapter = compatibleX({ ready: 'oldReady', fill: () => 'legacy' }, cdp);
  const ctx = { tabId: 1, p: { text: '第一行\n第二行' }, video: '/test.mp4', log() {} };
  assert.equal(await adapter.fill(ctx), 'legacy');
  old = false;
  await adapter.fill(ctx);
  assert.equal(f.box.value, ctx.p.text);
  await assert.rejects(adapter.fill(ctx), /非空/);
  f.box.value = '';
  cdp.insertText = async () => { f.box.value = '错误'; };
  await assert.rejects(adapter.fill(ctx), /回读/);
  assert.deepEqual(files, ['/test.mp4']);
});

test('新版提交在点击前核对文案、视频、按钮唯一性和定时模式，不接受同页背景内容', () => {
  const f = fixture();
  const attempt = () => f.run(xCheck('示例', null, true));
  f.box.value = '不同正文';
  assert.match(attempt().reason, /文案/);
  f.box.value = '示例';
  f.buttons.push(f.button);
  assert.match(attempt().reason, /唯一/);
  f.buttons.pop();
  f.button.disabled = true;
  assert.equal(attempt().pending, true);
  f.button.disabled = false;
  const video = 'video[src], video source[src]';
  delete f.nodes[video];
  assert.match(attempt().reason, /视频/);
  f.nodes[video] = {};
  f.buttons.push({ innerText: 'Will send on Sat, Dec 26, 2026 at 6:03 PM' });
  assert.match(attempt().reason, /定时/);
  assert.equal(f.button.clicks, 0);
  f.buttons.pop();
  assert.equal(attempt().ok, true);
  assert.equal(f.button.clicks, 1);
});

test('定时按北京时间精确核对到分钟，绝不降级为立即发布', () => {
  const f = fixture();
  f.box.value = '示例';
  const run = () => f.run(xCheck('示例', '2026-12-26T10:03:00Z', true));
  assert.match(run().reason, /定时/);
  f.buttons.push({ innerText: 'Will send on Sat, Dec 26, 2026 at 6:03 PM' });
  assert.match(run().reason, /按钮/);
  f.button.innerText = 'Schedule';
  assert.match(f.run(xCheck('示例', '2026-12-26T10:04:00Z', true)).reason, /定时/);
  assert.equal(f.button.clicks, 0);
  assert.equal(run().ok, true);
  assert.equal(f.button.clicks, 1);
});

test('定时列表或主页未加载时拒绝查重，只有本人帖子的永久链接可以回填', async () => {
  const location = new URL('https://x.com/home');
  let scheduledText = '', articles = [];
  const dialog = { get innerText() { return scheduledText; },
    querySelector: s => s.startsWith('[role=tab]') ? { innerText: 'Scheduled' } : null };
  const document = {
    querySelector: s => s.startsWith('a[') ? { href: 'https://x.com/me' } : s === '[role=dialog]' ? dialog : null,
    querySelectorAll: s => s === 'main article' ? articles : [],
  };
  const find = () => findX(1, '唯一标题\n正文', {
    evaluate: async (_, js) => vm.runInNewContext(js, { location, document }), sleep: async () => {},
  });
  await assert.rejects(find(), /定时列表/);
  scheduledText = 'Scheduled\nWill send on Sat, Dec 26, 2026 at 6:03 PM\n唯一标题';
  assert.equal((await find()).status, '定时');
  scheduledText = 'Scheduled\nHold that thought';
  await assert.rejects(find(), /个人主页/);
  const article = (pathname, innerText) => ({
    querySelector: () => ({ innerText }),
    querySelectorAll: () => [{ pathname, origin: location.origin, querySelector: () => null }],
  });
  articles = [article('/someone/status/1', '唯一标题'), article('/me/status/2/photo/1', '唯一标题'), article('/me/status/3', '其他')];
  assert.equal(await find(), null);
  articles.push(article('/me/status/4', '唯一标题\n正文'));
  assert.equal((await find()).url, 'https://x.com/me/status/4');
});

test('新版主页按悬停时间读取发布时间，弹窗歧义时不编造时间', async () => {
  const { xPostTime } = await import('../src/x-lookup.mjs');
  const link = { origin: 'https://x.com', pathname: '/me/status/4', hasAttribute: s => s === 'data-popup-open' };
  const tips = [{ innerText: '11:51 PM · Dec 16, 2026' }];
  const document = { querySelectorAll: s => s.startsWith('main article') ? [link] : tips };
  const cdp = {
    hover: async (_, js) => assert.equal(vm.runInNewContext(js, { document }), link),
    waitFor: async (_, js) => vm.runInNewContext(js, { document }),
  };
  const read = () => xPostTime(1, 'https://x.com/me/status/4', cdp);
  assert.equal(await read(), new Date(2026, 11, 16, 23, 51).getTime());
  tips.push(tips[0]);
  assert.equal(await read(), '');
});

test('新版日历跨月后回读日期和非整点时间，时间被改动时不确认', async () => {
  const f = fixture();
  let opened = false, confirmed = 0, wrong = false;
  const cell = { ariaSelected: 'false' };
  const day = { ariaLabel: 'Sunday, December 27, 2026', closest: () => cell, click() { cell.ariaSelected = 'true'; } };
  const input = { value: '' };
  const next = { click() { day.ariaLabel = 'Friday, January 22, 2027'; } };
  const confirm = { innerText: 'Schedule', click() { confirmed++; opened = false; } };
  const calendar = {
    innerText: 'GMT+8',
    querySelector: s => s.includes('Next month') ? next : ({ '[role=gridcell] button': day, 'input[type=time]': input })[s],
    querySelectorAll: s => s === 'button' ? [confirm] : [day],
  };
  const open = { click() { opened = true; } };
  const query = f.dialog.querySelector;
  f.dialog.querySelector = s => s.includes('Schedule post') ? open : query(s);
  const cdp = {
    evaluate: async (_, js) => {
      f.legacy['[role=dialog]:has(input[type=time])'] = opened ? calendar : null;
      return f.run(js);
    },
    waitFor: async (id, js) => cdp.evaluate(id, js),
    insertText: async (_, text) => { f.box.value = text; },
    setFiles: async () => {},
    setValue: async (_, js, v) => { f.run(js).value = wrong ? '18:00' : v; },
    sleep: async () => {},
  };
  const adapter = compatibleX({ ready: 'false' }, cdp);
  const ctx = { tabId: 1, p: { text: '测试' }, schedule: { y: 2027, m: 1, d: 22, hm: '18:03' }, log() {} };
  await adapter.fill(ctx);
  assert.equal(input.value, '18:03');
  assert.equal(confirmed, 1);
  f.box.value = '';
  wrong = true;
  await assert.rejects(adapter.fill(ctx), /时间未确认/);
  assert.equal(confirmed, 1);
  assert.equal(f.button.clicks, 0);
});
