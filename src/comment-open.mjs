// 评论直达：在专用 Chrome 里打开那个平台的创作者后台评论管理，定位并高亮这条评论；
// 急需回复的再点开它的回复框。只打开、不填字、不发送——发不发、怎么回，都是人在页面上自己决定。
// 定位脚本在麦田发布助手（插件）的 lib/comment-nav.js 里，麦田和插件共用一份。
// 要快：麦田网页进程里直接跑（不另起进程），每个平台复用上一次开的那个后台页面，页面一有 body 就开始找，没有固定等待。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { db, getTasks, getEpisode, NAMES } from './db.mjs';
import { pluginDir, pluginInfo } from './plugin.mjs';
import { channelsKey, draftsFor, makeDrafts, markDeleted, markReplied } from './comments.mjs';
import { COMMENT_KEY } from './comment-key.mjs';
export { COMMENT_KEY };

// 准备好打开一条评论需要的信息（不碰浏览器，便于测试）
export function commentTarget(key) {
  const m = COMMENT_KEY.exec(String(key || '')); if (!m) throw new Error('评论编号格式不对');
  const [, platform, id] = m;
  const r = db.prepare('SELECT * FROM comments WHERE platform=? AND id=?').get(platform, id);
  if (!r) throw new Error('麦田里没有这条评论，先重新采一次评论');
  const ep = getEpisode(r.episode_id);
  const task = getTasks(r.episode_id).find(t => t.platform === platform) || {};
  let key2 = '';
  if (platform === 'channels' && ep) { try { key2 = channelsKey(JSON.parse(fs.readFileSync(path.join(ep.dir, 'publish.json'), 'utf8')).platforms.channels); } catch {} }
  return { platform, id, parentId: r.parent_id, user: r.user, text: r.text, episode: r.episode_id, workUrl: task.url || '', channelsKey: key2 };
}

// 插件更新后不用重启麦田：按文件修改时间重新加载
async function loadNav() {
  const file = path.join(pluginDir(), 'lib', 'comment-nav.js');
  if (!fs.existsSync(file)) { const p = pluginInfo(); throw new Error(`麦田发布助手 ${p.version || ''} 还没有评论直达，等插件更新`); }
  return import(pathToFileURL(file).href + '?v=' + fs.statSync(file).mtimeMs);
}

const tabs = new Map();   // 平台 → 上次评论直达开的标签页（同一进程里复用）
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const origin = (u) => { try { return new URL(u).origin + new URL(u).pathname; } catch { return ''; } };

export async function openComment(key, { reply = false, draft = null, log = () => {}, watch = true } = {}) {
  const T0 = Date.now(), ms = () => Date.now() - T0;
  const t = commentTarget(key);
  const nav = await loadNav();
  // draft：用户在麦田里选的那条（'' = 空着打开）；没选就用第一条推荐
  const drafts = reply ? draftsFor(t.platform, t.id) : [];
  const chosen = !reply ? '' : typeof draft === 'string' ? draft.slice(0, 300) : (drafts[0] || {}).text || '';
  const plan = nav.commentNavPlan(t.platform, { commentId: t.id, parentId: t.parentId, workUrl: t.workUrl, channelsKey: t.channelsKey, text: t.text, draft: chosen, drafts, reply, color: reply ? '#ff9f0a' : '#ff3b4f' });
  const drv = await import('./driver.mjs');
  await drv.ensure();
  // 复用：抖音、视频号已经停在评论管理页就不刷新，直接换作品；其他平台在原页面里跳到新地址
  let tab = tabs.get(t.platform), href = null;
  if (tab != null) href = await drv.evaluate(tab, 'location.href', 2000).catch(() => null);
  let fresh = true;
  if (href && plan.reuse && origin(href) === origin(plan.url)) { fresh = false; await drv.focusTab(tab); }
  else if (href) { await drv.evaluate(tab, `window.__maitianOld = 1; location.href = ${JSON.stringify(plan.url)}; 1`, 2000).catch(() => {}); await drv.focusTab(tab); }
  else { tab = await drv.openTab(plan.url); tabs.set(t.platform, tab); }
  const shown = ms();
  // 新页面一有 body 就开始执行（旧页面上的标记 __maitianOld 消失才算换好了）
  if (fresh) for (let i = 0; i < 300; i++) { const ok = await drv.evaluate(tab, "!window.__maitianOld && location.href.startsWith('http') && !!document.body", 1000).catch(() => false); if (ok) break; await sleep(50); }
  let r;
  for (let k = 0; k < 4; k++) {
    try { r = await drv.evaluate(tab, plan.script, 60000); break; }
    catch (e) { if (!/context|navigat|Target closed/i.test(String(e.message)) || k === 3) { r = { error: String(e.message || e).slice(0, 160) }; break; } await sleep(150); }
  }
  r = r || {};
  if (r.error) { const m = `${NAMES[t.platform]}：${r.error}`; log(m); return { ...r, platform: t.platform, message: m, shownMs: shown, ms: ms() }; }
  status.set(key, { state: 'open', at: Date.now() });
  if (watch) watchTab(drv, nav, tab, key, t);
  // 没提前拟好推荐回复：现拟，拟好时输入框还空着就放进去
  let drafting = false;
  if (plan.reply && r.replyOpened && !r.filled && !drafts.length && draft === null) { drafting = true; makeDrafts(t.platform, t.id).then(d => d[0] && drv.evaluate(tab, nav.commentNavFill(t.id, d[0].text), 3000)).catch(() => {}); }
  const msg = r.noReply ? '小红书后台不能回复，去 App 里回'
    : r.filled ? '推荐回复已填好' : drafting ? '正在拟推荐回复…' : r.replyOpened ? '回复框已打开' : '已定位';
  const m = `${NAMES[t.platform]}：${msg}`; log(m);
  return { ...r, platform: t.platform, message: m, shownMs: shown, ms: ms() };
}

// 打开之后盯着这个页面：人在上面删掉或回复了，就写回麦田（看板里那条消失 / 变成已回复）
const status = new Map();   // 评论编号 → { state: open | deleted | replied | closed, at }
export const commentStatus = (keys) => Object.fromEntries(keys.map(k => [k, status.get(k) || null]));
function watchTab(drv, nav, tab, key, t) {
  const until = Date.now() + 30 * 60e3;
  const tick = async () => {
    if (Date.now() > until) return status.set(key, { state: 'closed', at: Date.now() });
    const v = await drv.evaluate(tab, nav.commentNavState(t.id), 3000).catch(() => undefined);
    if (v === undefined || v === null) return status.set(key, { state: 'closed', at: Date.now() });   // 页面关了、跳走了、换成别的评论
    if (v.state === 'deleted') { markDeleted(t.platform, t.id); return status.set(key, { state: 'deleted', at: Date.now() }); }
    if (v.state === 'replied') { markReplied(t.platform, t.id, v.replyText); return status.set(key, { state: 'replied', at: Date.now() }); }
    if (v.state !== 'open') return status.set(key, { state: 'closed', at: Date.now() });
    setTimeout(tick, 1000);
  };
  setTimeout(tick, 1000);
}
