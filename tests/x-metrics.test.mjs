// X 推文流量采集：覆盖视频推文多 [role="group"]、简/繁/英界面与新旧两套 DOM。
// 2026-12-22 实测 x.com（zh-cn）视频推文详情页：
// 第一个 [role="group"][aria-label] 是播放器「视频」，第二个才是互动栏「9 次观看」/
// 「400 条回复、4165 转帖、16584 次点赞、2017 次收藏、1945221 次观看」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-x-metrics-'));
process.env.MAITIAN_CONFIG = path.join(dir, 'config.json');
fs.writeFileSync(process.env.MAITIAN_CONFIG, '{}');
const { readXPostSnapshot, parseXPostMetrics } = await import('../src/metrics.mjs');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function el(tag, attrs = {}, { text = '', children = [] } = {}) {
  const node = {
    tagName: tag.toUpperCase(),
    attrs: { ...attrs },
    innerText: text,
    textContent: text,
    children,
    parentElement: null,
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).some((part) => {
        if (part === 'article' || part === 'button' || part === 'time' || part === 'a') return this.tagName === part.toUpperCase();
        const m = part.match(/^([a-z]*)((?:\[[^\]]+\])+)$/i);
        if (!m) return false;
        if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
        const checks = [...m[2].matchAll(/\[([^\]=$]+)(?:([\$])?="([^"]*)")?\]/g)];
        return checks.every(([, name, op, val]) => {
          const got = this.getAttribute(name);
          if (got == null) return false;
          if (val === undefined) return true;
          return op === '$' ? got.endsWith(val) : got === val;
        });
      });
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    closest(sel) {
      for (let cur = this; cur; cur = cur.parentElement) {
        if (cur.matches(sel)) return cur;
      }
      return null;
    },
  };
  for (const c of children) c.parentElement = node;
  return node;
}

const runInPage = (doc, statusId) => vm.runInNewContext(
  `(${readXPostSnapshot.toString()})(document, ${JSON.stringify(statusId)})`,
  { document: doc },
);

test('视频推文（zh-cn 新版 DOM）：跳过「视频」分组，读到互动栏准确播放量', () => {
  const article = el('article', {}, {
    children: [
      el('div', { role: 'group', 'aria-label': '视频' }),
      el('a', { href: '/demo/status/2135209862422478932' }, { text: '19:04 · 2026年12月21日' }),
      el('a', { href: '/demo/status/2135209862422478932' }, { text: '9\n浏览' }),
      el('div', { role: 'group', 'aria-label': '9 次观看' }, {
        children: [
          el('div', { 'data-engagement-action': 'reply' }, { children: [el('button', { 'aria-label': '0 条回复。回复' })] }),
          el('div', { 'data-engagement-action': 'retweet' }, { children: [el('button', { 'aria-label': '0 次转帖。转帖' })] }),
          el('div', { 'data-engagement-action': 'like' }, { children: [el('button', { 'aria-label': '0 次点赞。点赞' })] }),
          el('div', { 'data-engagement-action': 'bookmark' }, { children: [el('button', { 'aria-label': '0 次加入书签。加入书签' })] }),
        ],
      }),
    ],
  });
  const doc = el('body', {}, { children: [article] });
  const snap = runInPage(doc, '2135209862422478932');
  assert.deepEqual(parseXPostMetrics(snap), {
    views: 9,
    likes: 0,
    comments: 0,
    favorites: 0,
    shares: 0,
  });
});

test('高互动视频推文（zh-cn 新版 DOM）：优先取互动栏 aria-label 精确整数而非「194.5万」', () => {
  const article = el('article', {}, {
    children: [
      el('div', { role: 'group', 'aria-label': '视频' }),
      el('a', { href: '/demo/status/2130675685920592023' }, { text: '194.5万\n浏览' }),
      el('div', { role: 'group', 'aria-label': '400 条回复、4165 转帖、16584 次点赞、2017 次收藏、1945221 次观看' }, {
        children: [
          el('div', { 'data-engagement-action': 'reply' }, { children: [el('button', { 'aria-label': '400 条回复。回复' }, { text: '400' })] }),
          el('div', { 'data-engagement-action': 'retweet' }, { children: [el('button', { 'aria-label': '4165 次转帖。转帖' }, { text: '4165' })] }),
          el('div', { 'data-engagement-action': 'like' }, { children: [el('button', { 'aria-label': '16584 次点赞。点赞' }, { text: '1.6万' })] }),
          el('div', { 'data-engagement-action': 'bookmark' }, { children: [el('button', { 'aria-label': '2017 次加入书签。加入书签' }, { text: '2017' })] }),
        ],
      }),
    ],
  });
  const doc = el('body', {}, { children: [article] });
  assert.deepEqual(parseXPostMetrics(runInPage(doc, '2130675685920592023')), {
    views: 1945221,
    likes: 16584,
    comments: 400,
    favorites: 2017,
    shares: 4165,
  });
});

test('经典登录态 DOM（英文 / 互动栏不含 views，播放量在 analytics 链接里）', () => {
  const parentTweet = el('article', {}, {
    children: [
      el('a', { href: '/Someone/status/111111' }, { text: 'parent' }),
      el('div', { role: 'group', 'aria-label': '99 replies, 88 reposts, 77 likes, 66 bookmarks, 5555 views' }, {
        children: [el('button', { 'data-testid': 'reply', 'aria-label': '99 Replies. Reply' })],
      }),
    ],
  });
  const targetTweet = el('article', {}, {
    children: [
      el('div', { role: 'group', 'aria-label': 'Embedded video' }),
      el('a', { href: '/demo/status/222222/analytics', 'aria-label': '1,234 views. View post analytics' }, { text: '1,234 Views' }),
      el('div', { role: 'group', 'aria-label': '2 replies, 1 repost, 5 likes, 3 bookmarks' }, {
        children: [
          el('button', { 'data-testid': 'reply', 'aria-label': '2 Replies. Reply' }),
          el('button', { 'data-testid': 'retweet', 'aria-label': '1 Repost. Repost' }),
          el('button', { 'data-testid': 'like', 'aria-label': '5 Likes. Like' }),
          el('button', { 'data-testid': 'bookmark', 'aria-label': '3 Bookmarks. Bookmark' }),
        ],
      }),
    ],
  });
  const doc = el('body', {}, { children: [parentTweet, targetTweet] });
  assert.deepEqual(parseXPostMetrics(runInPage(doc, '222222')), {
    views: 1234,
    likes: 5,
    comments: 2,
    favorites: 3,
    shares: 1,
  });
});

test('繁体界面与缩写单位（K / M / 万 / 萬）都能解析', () => {
  assert.deepEqual(parseXPostMetrics({
    groupLabel: '12 則回覆、3 次轉貼、45 次喜歡、6 個書籤、1.2 萬次觀看',
  }), {
    views: 12000,
    likes: 45,
    comments: 12,
    favorites: 6,
    shares: 3,
  });
  assert.deepEqual(parseXPostMetrics({
    groupLabel: '1.5K views',
  }), {
    views: 1500,
    likes: 0,
    comments: 0,
    favorites: 0,
    shares: 0,
  });
  assert.deepEqual(parseXPostMetrics({
    groupLabel: '',
    viewsText: '194.5万\n浏览',
  }), {
    views: 1945000,
    likes: 0,
    comments: 0,
    favorites: 0,
    shares: 0,
  });
});

test('只读到播放器「视频」等无效分组时返回 null，不写全 0 假数据', () => {
  const article = el('article', {}, {
    children: [el('div', { role: 'group', 'aria-label': '视频' })],
  });
  const doc = el('body', {}, { children: [article] });
  assert.equal(runInPage(doc, '999'), null);
  assert.equal(parseXPostMetrics({ groupLabel: '视频' }), null);
  assert.equal(parseXPostMetrics(null), null);
});
