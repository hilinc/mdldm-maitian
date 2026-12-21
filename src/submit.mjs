import { NAMES, STATE_CN, getEpisode, getTask, setTask, log } from './db.mjs';
import { notify } from './feishu.mjs';
import { xExisting, ytRows, igExisting, threadsExisting } from './checks.mjs';
import { holdPublishLock } from './publish-lock.mjs';
import { xFilled } from './x-compat.mjs';
import * as drv from './driver.mjs';

// hub submit <id> <平台>：中控卡住时，把专用 Chrome 里已经填好的发帖页单独提交一次（只限 X / YouTube / Instagram / Threads）
// 先查重，页面必须恰好一个，然后走和自动流程一样的 after()：存档截图 → 核对 → 点一次 → 记状态
const SUBMIT_PAGES = {
  instagram: [/instagram\.com/, `!!document.querySelector('[role=dialog] [contenteditable=true]')`],
  threads: [/threads\.(com|net)/, `!![...document.querySelectorAll('div[role=dialog]')].find(d=>d.querySelector('[contenteditable=true]')&&d.querySelector('video'))`],
  youtube: [/studio\.youtube\.com/, `!!document.querySelector('ytcp-uploads-dialog')`],
  x: [/^https:\/\/x\.com\/compose\/post(?:[?#]|$)/, xFilled],
};
const refuse = (m) => Object.assign(new Error(m), { quiet: true });   // 拒绝提交是正常保护，不发飞书
// 查重抛错，或 YouTube 列表根本没读到：停在待你点发布，不当成「没有重复」继续上传。
async function holdUnchecked(ep, id, why, verb = '没有上传') {
  const retry = verb === '没有上传' ? '用 hub run --force 重跑' : '再跑一次 hub submit';
  const detail = `查重失败，${verb}：${String(why || '没有结果').replace(/\s+/g, ' ').slice(0, 180)}。确认线上没有重复后，${retry}`;
  setTask(ep.id, id, 'awaiting_user', detail);
  console.log(`${NAMES[id] || id} ${detail}`);
  await notify(`⚠️ ${ep.name}\n${NAMES[id] || id} ${detail}`);
}
export async function lookupExisting(ep, id, fn, { verb = '没有上传', fail } = {}) {
  try {
    const value = await fn();
    const why = fail && fail(value);
    if (why) { await holdUnchecked(ep, id, why, verb); return { ok: false }; }
    return { ok: true, value };
  } catch (e) {
    await holdUnchecked(ep, id, (e && e.message) || e, verb);
    return { ok: false };
  }
}
export async function submitOne(args, { loadProject, after, board }) {
  const ep = getEpisode(args[1]), id = args[2];
  if (!ep) throw refuse('没有这一期，先 hub status 看 id');
  if (!SUBMIT_PAGES[id]) throw refuse(`hub submit 只支持 ${Object.keys(SUBMIT_PAGES).join(' / ')}；国内平台由你自己点发布`);
  const pj = loadProject(ep.dir), p = pj.platforms[id];
  if (!p || p.skip) throw refuse(`publish.json 里没有 ${id}，或已设 skip`);
  const t = getTask(ep.id, id);
  if (t && ['scheduled', 'published'].includes(t.state)) throw refuse(`${NAMES[id]} 已经是「${STATE_CN[t.state]}」，不再提交`);
  await drv.ensure();
  const held = holdPublishLock(ep.id);
  try {
  if (id === 'instagram') { const r = await lookupExisting(ep, id, () => igExisting(p.caption, pj.schedule), { verb: '没有提交' }); if (!r.ok) throw refuse(`${NAMES[id]} 查重失败，没有提交`); if (r.value) throw refuse('Instagram 上已经有这一期（定时内容或主页），不再提交'); }
  if (id === 'x') { const r = await lookupExisting(ep, id, () => xExisting(p.text), { verb: '没有提交' }); if (!r.ok) throw refuse(`${NAMES[id]} 查重失败，没有提交`); if (r.value) throw refuse('X 上已经有这条，不再提交'); }
  if (id === 'threads') { const r = await lookupExisting(ep, id, () => threadsExisting(p.text), { verb: '没有提交' }); if (!r.ok) throw refuse(`${NAMES[id]} 查重失败，没有提交`); if (r.value) throw refuse('Threads 主页上已经有这条，不再提交'); }
  if (id === 'youtube') {
    const r = await lookupExisting(ep, id, () => ytRows(p.title), { verb: '没有提交', fail: (rows) => rows == null ? 'YouTube Studio 列表没读到' : '' });
    if (!r.ok) throw refuse(`${NAMES[id]} 查重失败，没有提交`);
    if (r.value.length > 1 || r.value.some(row => !/草稿|待处理|上传|处理中/.test(row))) throw refuse(`YouTube Studio 里已有：${r.value.join('；')}，不再提交`);
  }
  const [re, ready] = SUBMIT_PAGES[id], cands = [];
  for (const tab of await drv.adoptTabs(re)) if (await drv.evaluate(tab, ready).catch(() => false)) cands.push(tab);
  if (cands.length !== 1) throw refuse(`专用 Chrome 里填好的 ${NAMES[id]} 发帖页有 ${cands.length} 个，要恰好 1 个才提交`);
  log(ep.id, id, 'manual-submit', `tab ${cands[0]}`);
  await after(ep, pj, id, { state: 'filled', tabId: cands[0] });
  const now = getTask(ep.id, id);
  console.log(`${NAMES[id]}：${STATE_CN[now.state] || now.state}${now.detail ? `（${now.detail}）` : ''}`);
  if (['scheduled', 'published'].includes(now.state)) await notify(`✅ ${ep.name}\n${NAMES[id]}（hub submit）：${STATE_CN[now.state]}${now.detail ? `，${now.detail}` : ''}`);
  await board({ site: false }).catch(() => {});
  } finally { held.release(); }
}
