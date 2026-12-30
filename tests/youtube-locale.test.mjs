// YouTube Studio 中英文界面兼容（Issue #115）：列表状态归一化、英文日期与 12h/24h 定时回读、提交按钮校验。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-yt-locale-'));
process.env.MAITIAN_CONFIG = path.join(dir, 'config.json');
fs.writeFileSync(process.env.MAITIAN_CONFIG, '{}');
const { parseYtRow, parseYtDate, parseYtTime, ytScheduleMatches, ytDoneButtonReady } = await import('../src/checks.mjs');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('parseYtRow：中文 Studio 列表照旧提取状态、日期与链接，不误把「不公开」当「公开」', () => {
  assert.equal(
    parseYtRow({
      text: '第 48 期 公开 2026年12月21日 已发布',
      vis: '公开',
      date: '2026年12月21日\n已发布',
      href: 'https://studio.youtube.com/video/abc123XYZ/edit',
    }, '第 48 期'),
    '公开 2026年12月21日 https://youtu.be/abc123XYZ',
  );
  assert.equal(
    parseYtRow({
      text: '内部测试 不公开 2026年12月21日 已上传',
      vis: '不公开',
      date: '2026年12月21日\n已上传',
      href: 'https://studio.youtube.com/video/unlisted1/edit',
    }, '内部测试'),
    '不公开 2026年12月21日 https://youtu.be/unlisted1',
  );
  assert.equal(
    parseYtRow({
      text: '第 49 期 已安排 2026年12月27日 定时',
      vis: '已安排',
      date: '2026年12月27日\n定时',
      href: 'https://studio.youtube.com/video/sched1/edit',
    }, '第 49 期'),
    '已安排/定时 2026年12月27日 https://youtu.be/sched1',
  );
});

test('parseYtRow：英文 Studio 列表统一归一化为中文标准状态并解析英文日期', () => {
  assert.equal(
    parseYtRow({
      text: 'Build a Public API Draft Dec 21, 2026',
      vis: 'Draft',
      date: 'Dec 21, 2026',
      href: 'https://studio.youtube.com/video/draft1/edit',
    }, 'Build a Public API'),
    '草稿 2026年12月21日 https://youtu.be/draft1',
  );
  assert.equal(
    parseYtRow({
      text: 'Ep 50 Scheduled Dec 27, 2026 Scheduled',
      vis: 'Scheduled',
      date: 'Dec 27, 2026\nScheduled',
      href: 'https://studio.youtube.com/video/schedEn/edit',
    }, 'Ep 50'),
    '已安排 2026年12月27日 https://youtu.be/schedEn',
  );
  assert.equal(
    parseYtRow({
      text: 'Ep 51 Public 21 Dec 2026 Published',
      vis: 'Public',
      date: '21 Dec 2026\nPublished',
      href: 'https://studio.youtube.com/video/pubUk/edit',
    }, 'Ep 51'),
    '公开 2026年12月21日 https://youtu.be/pubUk',
  );
  assert.equal(
    parseYtRow({
      text: 'Ep 52 Unlisted Private',
      vis: 'Unlisted',
      date: 'Sept 5, 2026',
      href: 'https://studio.youtube.com/video/unlistedEn/edit',
    }, 'Ep 52'),
    '不公开 2026年9月5日 https://youtu.be/unlistedEn',
  );
  assert.equal(
    parseYtRow({
      text: 'Ep 53 Private Processing',
      vis: 'Private',
      date: '',
      href: 'https://studio.youtube.com/video/procEn/edit',
    }, 'Ep 53'),
    '私享/待处理 https://youtu.be/procEn',
  );
  assert.equal(
    parseYtRow({
      text: 'Ep 54 Premiere Dec 28, 2026',
      vis: '',
      date: '',
      href: 'https://studio.youtube.com/video/premEn/edit',
    }, 'Ep 54'),
    '首播 2026年12月28日 https://youtu.be/premEn',
  );
  assert.equal(
    parseYtRow({ text: 'Ep 55', vis: '', date: '', href: '' }, 'Ep 55'),
    '状态未知',
  );
});

test('parseYtDate & parseYtTime：支持中文、英美/英式日期以及 12h/24h（含 U+202F 窄空格）', () => {
  assert.deepEqual(parseYtDate('2026年12月27日'), { y: 2026, m: 12, d: 27 });
  assert.deepEqual(parseYtDate('Dec 27, 2026'), { y: 2026, m: 12, d: 27 });
  assert.deepEqual(parseYtDate('27 Dec 2026'), { y: 2026, m: 12, d: 27 });
  assert.deepEqual(parseYtDate('September 5, 2026'), { y: 2026, m: 9, d: 5 });
  assert.equal(parseYtDate('Feb 30, 2026'), null);

  assert.deepEqual(parseYtTime('18:00'), { h: 18, min: 0 });
  assert.deepEqual(parseYtTime('6:00 PM'), { h: 18, min: 0 });
  assert.deepEqual(parseYtTime('6:00\u202fPM'), { h: 18, min: 0 });
  assert.deepEqual(parseYtTime('12:00 AM'), { h: 0, min: 0 });
  assert.deepEqual(parseYtTime('12:30 PM'), { h: 12, min: 30 });
  assert.equal(parseYtTime('25:00'), null);
});

test('ytScheduleMatches：中英文定时回读统一按北京时间精确到分钟比对', () => {
  const iso = '2026-12-27T18:00:00+08:00';
  assert.equal(ytScheduleMatches('2026年12月27日', '18:00', iso), true);
  assert.equal(ytScheduleMatches('Dec 27, 2026', '6:00 PM', iso), true);
  assert.equal(ytScheduleMatches('Dec 27, 2026', '6:00\u202fPM', iso), true);
  assert.equal(ytScheduleMatches('27 Dec 2026', '18:00', iso), true);
  assert.equal(ytScheduleMatches('Dec 27, 2026', '6:00 AM', iso), false);
  assert.equal(ytScheduleMatches('Dec 28, 2026', '6:00 PM', iso), false);
  assert.equal(ytScheduleMatches('', '', iso), false);
});

test('ytDoneButtonReady：同时支持中英文提交按钮并拦截禁用/保存状态', () => {
  assert.equal(ytDoneButtonReady('预定', false, '2026-12-27T18:00:00+08:00'), true);
  assert.equal(ytDoneButtonReady('Schedule', false, '2026-12-27T18:00:00+08:00'), true);
  assert.equal(ytDoneButtonReady('Schedule', true, '2026-12-27T18:00:00+08:00'), false);
  assert.equal(ytDoneButtonReady('Publish', false, '2026-12-27T18:00:00+08:00'), false);

  assert.equal(ytDoneButtonReady('发布', false, null), true);
  assert.equal(ytDoneButtonReady('Publish', false, null), true);
  assert.equal(ytDoneButtonReady('Save', false, null), false);
  assert.equal(ytDoneButtonReady('保存', false, null), false);
  assert.equal(ytDoneButtonReady('Publish', true, null), false);
});
