// 评论分析：规则分类、关键词、链接解析和页面数据（不开浏览器、不调 AI）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-comments-'));
process.env.MAITIAN_CONFIG = path.join(dir, 'config.json');
process.env.MAITIAN_DB = path.join(dir, 'hub.db');
fs.writeFileSync(process.env.MAITIAN_CONFIG, JSON.stringify({ comments: { enabled: true, ai: false } }));
const { db, upsertEpisode, setTask } = await import('../src/db.mjs');
const K = await import('../src/comments.mjs');
test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('规则分类', () => {
  assert.equal(K.ruleTag('卡在第二步，打开麦田的网址是哪个'), '求资料');
  assert.equal(K.ruleTag('如果让bot当外语客服，需要单独训练吗？'), '提问');
  assert.equal(K.ruleTag('666'), '水评表情');
  const N = Date.UTC(2026, 11, 30, 4);
  assert.equal(K.ruleAlert({ tag: '广告引流', text: '加v领资料' }).kind, 'ad');
  assert.equal(K.ruleAlert({ tag: '负面', text: '博主就是个骗子' }).kind, 'abuse');
  assert.equal(K.ruleAlert({ tag: '负面', text: '功能全砍了，还出个啥' }).kind, 'urgent');
  assert.equal(K.ruleAlert({ tag: '负面', text: '功能全砍了', answered: true }), null);
  assert.equal(K.ruleAlert({ tag: '提问', text: '怎么进群', created_ts: N - 3 * 86400e3 }, N).why, '已经等了 3 天');
  assert.equal(K.ruleAlert({ tag: '提问', text: '怎么进群', created_ts: N - 3600e3 }, N), null);
  assert.equal(K.pickAlert({ tag: '提问', text: 'x', answered: true }, { kind: 'urgent', why: 'y' }), null);
  assert.equal(K.pickAlert({ tag: '夸奖', text: '好' }, { kind: 'abuse', why: '阴阳怪气' }).kind, 'abuse');
  assert.equal(Math.round(K.ageDays({ time_text: '4天前' }, N)), 4);
  assert.equal(Math.floor(K.ageDays({ time_text: '12-12' }, N)), 18);
  assert.equal(K.ruleTag('[笑哭R][笑哭R]'), '水评表情');
  assert.equal(K.ruleTag('要用的功能全砍了，还出个啥'), '负面');
  assert.equal(K.ruleTag('免费试用 https://example.com'), '广告引流');
  assert.equal(K.ruleTag('用老年特效了么😂'), '玩梗互动');
  assert.equal(K.ruleTag('太实用啦'), '夸奖');
});

test('情绪粗判', () => {
  assert.equal(K.ruleSentiment('太实用啦'), 'pos');
  assert.equal(K.ruleSentiment('要用的功能全砍了'), 'neg');
  assert.equal(K.ruleSentiment('网址是哪个？'), 'neu');
});

test('AI 输出容错：去掉代码块和结尾逗号', () => {
  assert.deepEqual(K.parseLoose('```json\n{"a":[1,2,],"b":"x"}\n```'), { a: [1, 2], b: 'x' });
});

test('链接解析', () => {
  assert.equal(K.xhsNoteId('https://www.xiaohongshu.com/explore/6b2e1615000000001100e36c?xsec_token=a'), '6b2e1615000000001100e36c');
  assert.equal(K.bvid('https://www.bilibili.com/video/BV1SwSMzmEvd/'), 'BV1SwSMzmEvd');
  assert.equal(K.xhsNoteId('https://example.com'), null);
  assert.equal(K.awemeId('https://www.douyin.com/video/7724615729240116531'), '7724615729240116531');
  assert.equal(K.awemeId('https://www.douyin.com/user/self'), null);
  assert.equal(K.channelsKey({ desc: '12 月我在杭州、深圳各办了一场线下分享会，都坐满了。\n第二行' }), '12月我在杭州、深圳各办了一场线下分享会，都坐满');
  assert.equal(K.channelsKey({}), '');
  assert.equal(K.ytId('https://youtu.be/q4WetosPCt4'), 'q4WetosPCt4');
  assert.equal(K.ytId('https://youtube.com/shorts/rYVB_grwhO0'), 'rYVB_grwhO0');
  assert.equal(K.ytId('https://www.youtube.com/watch?v=ctLP0vasq_o&t=3'), 'ctLP0vasq_o');
  assert.equal(K.ytAgo('4周前', 1e12), 1e12 - 4 * 604800e3);
  assert.equal(K.ytAgo('3 days ago (edited)', 1e12), 1e12 - 3 * 86400e3);
  assert.equal(K.ytAgo('刚刚'), null);
});

test('关键词：一条评论一个词只算一次，广告和链接不算', () => {
  const rows = [
    { platform: 'xhs', text: '麦田网址在哪，麦田怎么装' }, { platform: 'bilibili', text: '麦田能做视频号吗' },
    { platform: 'bilibili', text: '欢迎试用 npx @a/b https://x.com BV1SwSMzmEvd 加v' },
  ];
  const k = K.keywords(rows);
  const m = k.find(x => x.word === '麦田');
  assert.equal(m.n, 2); assert.deepEqual(m.platforms, { xhs: 1, bilibili: 1 });
  assert.ok(!k.some(x => /npx|bv1|https/i.test(x.word)));
});

test('页面数据：待回只算作者没回的主评论', () => {
  upsertEpisode({ id: 'ep1', episode: 1, name: '第一期', dir: dir });
  setTask('ep1', 'xhs', 'published', '', { url: 'https://www.xiaohongshu.com/explore/6b2e1615000000001100e36c' });
  K.saveComments('xhs', 'ep1', [
    { id: 'a', text: '这个怎么装？', likes: 3 },
    { id: 'b', text: '网址是哪个？' },
    { id: 'c', parentId: 'b', isAuthor: true, text: 'GitHub 搜 maitian' },
    { id: 'd', text: '666' },
  ]);
  const v = K.commentsView();
  assert.equal(v.comments.length, 3);
  assert.ok(v.comments.every(c => !('user' in c) && ['pos', 'neu', 'neg'].includes(c.s)));
  assert.deepEqual(v.comments.filter(c => !c.reply && !c.answered && ['提问', '求资料'].includes(c.tag)).map(c => c.key), ['xhs:a']);
  assert.equal(v.episodes[0].id, 'ep1');
  assert.ok(K.commentsDigest().includes('待你回 1 条'));
});
