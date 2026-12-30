// 流量采集：只读自己创作者后台的数据，每天一次。按作品 ID 匹配（标题在平台上可能改过）。
import { evaluate, withTab, sleep } from './driver.mjs';
import { DOUYIN_CARD } from './account-douyin.mjs';
import { SITE } from './site.mjs';

const J = JSON.stringify;
// "1.2万" "578.3 萬" "6,017" "5.3K" → 数字
export function num(s) {
  if (s == null) return null; s = String(s).replace(/,/g, '').trim();
  const m = s.match(/^([\d.]+)\s*(万|萬|亿|億|K|M|w)?/i); if (!m) return null;
  const k = { '万': 1e4, '萬': 1e4, 'w': 1e4, '亿': 1e8, '億': 1e8, 'k': 1e3, 'm': 1e6 }[(m[2] || '').toLowerCase()] || 1;
  return Math.round(parseFloat(m[1]) * k);
}
const idOf = (url, re) => ((url || '').match(re) || [])[1] || '';

// Threads 网页的文案跟界面语言走。繁体界面的赞是「讚」（台湾）或「讚好」（香港），转发是「轉發」。
// 繁体界面的评论按钮和「取消赞」要登录后才看得到，还没有验证，先不加。
export const TH_ACTIONS = {
  likes: ['赞', '取消赞', '讚', '讚好', 'Like', 'Unlike'],
  comments: ['回复', 'Reply'],
  reposts: ['转发', '轉發', 'Repost'],
  shares: ['分享', 'Share'],
};
// 主页上的粉丝数：「578.3 万位粉丝」「578.3 萬位粉絲」「5.7M followers」
export const TH_FOLLOWERS = /([\d,.]+\s*[万萬KM]?)\s*(?:位粉丝|粉丝|位粉絲|followers)/i;
// 在串文页里跑：按标签找到四个按钮，读旁边的数字（数字为 0 时不显示）
export const thActionsJs = `(()=>{const L=${J(TH_ACTIONS)};const o={};let hit=0;
      for(const [k,ls] of Object.entries(L)){const s=[...document.querySelectorAll('svg')].find(s=>ls.includes(s.getAttribute('aria-label')||(s.querySelector('title')||{}).textContent||''));const b=s&&s.closest('[role=button],button');if(!b){o[k]=null;continue}hit++;o[k]=b.innerText.trim()||'0'}
      return hit?o:null})()`;

// 作品管理页没有 short-video / photoId 链接，卡片文字里也没有「播放」「点赞」。
// 作品在 .video-item 的 videoInfo.workId；封面 clientCacheKey 是同一个 id。
// 播放、赞、评是 playCount / likeCount / commentCount。页面上从左到右的裸数字是播放、评论、点赞，不能按顺序猜。
const kuaishouCount = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
export function readKuaishouVideoCards(document) {
  const idFromSrc = (src) => {
    const m = String(src || '').match(/[?&]clientCacheKey=([^&#]+)/);
    if (!m) return '';
    let raw = m[1];
    try { raw = decodeURIComponent(raw); } catch { raw = m[1]; }
    raw = raw.replace(/_cccev2\.jpg$/, '');
    return /^3x[a-z0-9]+$/i.test(raw) ? raw : '';
  };
  const count = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
  return [...document.querySelectorAll('.video-item')].map((el) => {
    const vue = el.__vue__;
    const info = (vue && (vue.videoInfo || (vue.$props && vue.$props.videoInfo))) || null;
    const img = el.querySelector('img.video-item__cover__img');
    const workId = (info && info.workId) || idFromSrc(img && (img.getAttribute('src') || img.src)) || '';
    return {
      workId: String(workId || ''),
      playCount: info ? count(info.playCount) : null,
      likeCount: info ? count(info.likeCount) : null,
      commentCount: info ? count(info.commentCount) : null,
    };
  });
}
export function kuaishouMetricsFromCards(cards, id) {
  if (!id || !Array.isArray(cards)) return null;
  const card = cards.find((c) => c && c.workId === id);
  if (!card) return null;
  return { views: card.playCount ?? null, likes: card.likeCount ?? null, comments: card.commentCount ?? null };
}
// 转发不在管理页卡片上。作品数据详情点开「互动效果」后，workOverview.trendList 里 enName 为 SHARE_CNT 的 sumCount 才是分享量。
export const kuaishouShareJs = `(async () => {
  const count = () => { for (const n of document.querySelectorAll('*')) { const vue = n.__vue__; const list = vue && vue._props && vue._props.workOverview && vue._props.workOverview.trendList; if (!list || !list.find) continue; const item = list.find((t) => t && t.enName === 'SHARE_CNT'); if (item && typeof item.sumCount === 'number' && Number.isFinite(item.sumCount)) return Math.round(item.sumCount); } return null; };
  for (let i = 0; i < 20; i++) { const tab = [...document.querySelectorAll('.tab')].find((n) => ((n.textContent || '').trim()) === '互动效果'); if (tab) tab.click(); const n = count(); if (n != null) return n; await new Promise((r) => setTimeout(r, 300)); }
  return null; })()`;

// 作品分析页「数据总览」。2026-12-03 在 analytics/work/pin 上看到：.StatisticCard 沿
// __reactFiber 向上，props.title 是标签，props.number 是总量，props.subNumber 是今日。
// 喜欢总量、分享总量不是赞同和转发。关注者转化不是这期作品的播放和互动。
export function zhihuPinId(url) {
  return (String(url || '').match(/\/pin\/(\d+)/) || [])[1] || '';
}
export function readZhihuStatisticCards(document) {
  const count = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
  return [...document.querySelectorAll('.StatisticCard')].map((el) => {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber'));
    let fiber = key ? el[key] : null;
    let props = null;
    for (let i = 0; i < 12 && fiber; i++, fiber = fiber.return) {
      const pr = fiber.memoizedProps;
      if (pr && typeof pr.title === 'string' && 'number' in pr) {
        props = pr;
        break;
      }
    }
    const title = props ? props.title : '';
    return { title, number: props ? count(props.number) : null };
  });
}
const ZHIHU_FIELDS = {
  播放总量: 'views',
  赞同总数: 'likes',
  评论总量: 'comments',
  收藏总量: 'favorites',
  转发总数: 'shares',
};
const ZHIHU_EXTRA = { 喜欢总量: '喜欢总量', 分享总量: '分享总量' };
export function zhihuMetricsFromCards(cards) {
  if (!Array.isArray(cards)) return null;
  const by = new Map();
  for (const card of cards) {
    if (!card || typeof card.title !== 'string' || !card.title || by.has(card.title)) continue;
    by.set(card.title, card.number ?? null);
  }
  const known = [...Object.keys(ZHIHU_FIELDS), ...Object.keys(ZHIHU_EXTRA)];
  if (!known.some((label) => by.has(label))) return null;
  const out = { views: null, likes: null, comments: null, favorites: null, shares: null };
  for (const [label, key] of Object.entries(ZHIHU_FIELDS)) out[key] = by.has(label) ? by.get(label) : null;
  const extra = {};
  for (const [label, key] of Object.entries(ZHIHU_EXTRA)) {
    if (by.has(label)) extra[key] = by.get(label);
  }
  if (Object.keys(extra).length) out.extra = extra;
  return out;
}

// X 推文详情页：
// 1. 视频推文里第一个 [role="group"][aria-label] 往往是播放器（如「视频」/「Embedded video」），不是互动栏。
// 2. 2026-12 实测 x.com 在简体中文界面下，互动栏的 aria-label 是「9 次观看」或
//    「400 条回复、4165 转帖、16584 次点赞、2017 次收藏、1945221 次观看」，
//    新版前端用 [data-engagement-action] 替代了旧版 [data-testid]，浏览量同时挂在同 status 链接上（「9\n浏览」）。
// 3. 兼容简/繁/英界面以及新旧两套 DOM（[data-engagement-action] 与 [data-testid] + a[href$="/analytics"]）。
export function readXPostSnapshot(document, statusId = '') {
  const articles = [...document.querySelectorAll('article')];
  if (!articles.length) return null;
  const suffix = statusId ? `/status/${statusId}` : '';
  const cleanHref = (el) => (el.getAttribute('href') || '').split(/[?#]/)[0];
  const article = (suffix && articles.find((a) => [...a.querySelectorAll('a[href]')].some((el) => {
    const h = cleanHref(el);
    return h.endsWith(suffix) || h.endsWith(`${suffix}/analytics`);
  }))) || articles[0];
  if (!article) return null;

  const ACTION_SEL = '[data-engagement-action], [data-testid="reply"], [data-testid="retweet"], [data-testid="unretweet"], [data-testid="like"], [data-testid="unlike"], [data-testid="bookmark"], [data-testid="removeBookmark"]';
  const METRIC_RE = /(?:views?|likes?|repl(?:y|ies)|bookmarks?|reposts?|retweets?|观看|查看|浏览|觀看|瀏覽|点赞|喜欢|讚|回复|回覆|收藏|书签|書籤|转帖|转推|转发|轉貼|轉推|轉發)/i;
  const groups = [...article.querySelectorAll('[role="group"][aria-label]')];
  const metricGroup = groups.find((g) => g.querySelector(ACTION_SEL))
    || groups.find((g) => METRIC_RE.test(g.getAttribute('aria-label') || ''));
  const groupLabel = metricGroup ? (metricGroup.getAttribute('aria-label') || '') : '';

  const readBtn = (sel) => {
    const scope = metricGroup || article;
    const el = scope.querySelector(sel);
    if (!el) return '';
    const btn = (el.matches && el.matches('button,[role="button"]')) ? el : (el.querySelector('button,[role="button"]') || el);
    return btn.getAttribute('aria-label') || (btn.innerText || btn.textContent || '').trim();
  };
  const actions = {
    comments: readBtn('[data-engagement-action="reply"], [data-testid="reply"]'),
    shares: readBtn('[data-engagement-action="retweet"], [data-testid="retweet"], [data-testid="unretweet"]'),
    likes: readBtn('[data-engagement-action="like"], [data-testid="like"], [data-testid="unlike"]'),
    favorites: readBtn('[data-engagement-action="bookmark"], [data-testid="bookmark"], [data-testid="removeBookmark"]'),
  };

  let viewsText = '';
  const analytics = (suffix && article.querySelector(`a[href$="${suffix}/analytics"]`))
    || article.querySelector('a[href$="/analytics"]');
  if (analytics) {
    viewsText = analytics.getAttribute('aria-label') || (analytics.innerText || analytics.textContent || '').trim();
  }
  if (!viewsText && suffix) {
    const viewLink = [...article.querySelectorAll('a[href]')].find((el) => {
      if (!cleanHref(el).endsWith(suffix)) return false;
      const t = (el.innerText || el.textContent || '').trim();
      return /(?:views?|浏览|查看|观看|瀏覽|觀看)/i.test(t);
    });
    if (viewLink) viewsText = (viewLink.innerText || viewLink.textContent || '').trim();
  }
  if (!viewsText) {
    const timeEl = article.querySelector('time');
    const timeLink = timeEl && timeEl.closest && timeEl.closest('a');
    let cur = timeLink && timeLink.parentElement;
    for (let i = 0; i < 3 && cur && cur !== article; i++, cur = cur.parentElement) {
      if (cur.querySelector && cur.querySelector('[data-testid="tweetText"]')) break;
      const t = (cur.innerText || cur.textContent || '').trim();
      if (t.length <= 120 && /(?:views?|浏览|查看|观看|瀏覽|觀看)/i.test(t)) {
        viewsText = t;
        break;
      }
    }
  }

  if (!groupLabel && !viewsText && !Object.values(actions).some(Boolean)) return null;
  return { groupLabel, viewsText, actions };
}

const X_NUM = '(\\d[\\d,.]*(?:\\s*[万萬亿億KM])?)';
const X_PATTERNS = {
  views: new RegExp(`${X_NUM}\\s*(?:views?|(?:次)?(?:观看|查看|浏览|觀看|瀏覽))`, 'i'),
  likes: new RegExp(`${X_NUM}\\s*(?:likes?|(?:次)?(?:点赞|喜欢|赞|喜歡|按讚|讚))`, 'i'),
  comments: new RegExp(`${X_NUM}\\s*(?:repl(?:y|ies)|(?:条|條|則|次)?(?:回复|回覆))`, 'i'),
  favorites: new RegExp(`${X_NUM}\\s*(?:bookmarks?|(?:次|个|個)?(?:加入书签|加入書籤|书签|書籤|收藏))`, 'i'),
  shares: new RegExp(`${X_NUM}\\s*(?:reposts?|retweets?|(?:次)?(?:转帖|转推|转发|轉貼|轉推|轉發))`, 'i'),
};
const X_BARE_NUM = /^\d[\d,.]*(?:\s*[万萬亿億KM])?$/i;

export function parseXPostMetrics(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const groupLabel = typeof snapshot.groupLabel === 'string' ? snapshot.groupLabel : '';
  const viewsText = typeof snapshot.viewsText === 'string' ? snapshot.viewsText : '';
  const actions = snapshot.actions && typeof snapshot.actions === 'object' ? snapshot.actions : {};
  const pick = (text, key) => {
    if (!text) return null;
    const m = String(text).match(X_PATTERNS[key]);
    return m ? num(m[1]) : null;
  };
  const pickAction = (text, key) => {
    if (!text) return null;
    const v = pick(text, key);
    if (v != null) return v;
    const s = String(text).trim();
    return X_BARE_NUM.test(s) ? num(s) : null;
  };
  const out = {
    views: pick(groupLabel, 'views') ?? pick(viewsText, 'views'),
    likes: pick(groupLabel, 'likes') ?? pickAction(actions.likes, 'likes'),
    comments: pick(groupLabel, 'comments') ?? pickAction(actions.comments, 'comments'),
    favorites: pick(groupLabel, 'favorites') ?? pickAction(actions.favorites, 'favorites'),
    shares: pick(groupLabel, 'shares') ?? pickAction(actions.shares, 'shares'),
  };
  if (!Object.values(out).some((v) => v != null)) return null;
  for (const k of ['likes', 'comments', 'favorites', 'shares']) {
    if (out[k] == null) out[k] = 0;
  }
  return out;
}

export const collectors = {
  async bilibili({ url, p }) {
    const bvid = idOf(url, /video\/(BV\w+)/);
    const st = await withTab('https://member.bilibili.com/platform/upload-manager/article', (t) => evaluate(t, `fetch('/x/web/archives?status=is_pubing%2Cpubed%2Cnot_pubed&pn=1&ps=50&coop=1',{credentials:'include'}).then(r=>r.json()).then(x=>{const a=(x.data&&x.data.arc_audits||[]).find(a=>a.Archive.bvid===${J(bvid)}||a.Archive.title===${J(p.title)});return a?a.stat:null})`));
    return st && { views: st.view, likes: st.like, comments: st.reply, favorites: st.favorite, shares: st.share, extra: { 投币: st.coin, 弹幕: st.danmaku } };
  },
  async xhs({ url, p }) {
    const id = idOf(url, /explore\/(\w+)/);
    const n = await withTab('https://creator.xiaohongshu.com/new/note-manager', (t) => evaluate(t, `(()=>{const c=[...document.querySelectorAll('.note-card')].find(c=>{let i='';try{i=JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId}catch(e){};return (${J(id)}&&i===${J(id)})||((c.querySelector('.note-card__title')||{}).innerText||'').trim()===${J(p.title)}});return c?[...c.querySelectorAll('.note-card__stat')].map(e=>e.innerText.trim()):null})()`), { wait: 12000 });
    // 图标没有文字标签，按页面顺序：浏览、评论、点赞、收藏、分享
    return n && n.length >= 5 && { views: num(n[0]), comments: num(n[1]), likes: num(n[2]), favorites: num(n[3]), shares: num(n[4]) };
  },
  async douyin({ url, p }) {
    const id = idOf(url, /video\/(\d+)/);
    const st = await withTab('https://creator.douyin.com/creator-micro/content/manage', async (t) => { for (let i = 0; i < 15 && !(await evaluate(t, `document.querySelectorAll(${JSON.stringify(DOUYIN_CARD)}).length`).catch(() => 0)); i++) await sleep(2000); await sleep(1500); return evaluate(t, `(()=>{for(const c of document.querySelectorAll(${JSON.stringify(DOUYIN_CARD)})){const k=Object.keys(c).find(k=>k.startsWith('__reactFiber'));let f=c[k];for(let i=0;i<25&&f;i++,f=f.return){const pr=f.memoizedProps;if(!pr)continue;const v=Object.values(pr).find(v=>v&&typeof v==='object'&&v.aweme_id&&v.desc!==undefined);if(v){if((${J(id)}&&v.aweme_id===${J(id)})||v.item_title===${J(p.title)})return v.statistics||null;break;}}}return null})()`); }, { wait: 6000 });
    return st && { views: st.play_count, likes: st.digg_count, comments: st.comment_count, favorites: st.collect_count, shares: st.share_count };
  },
  async kuaishou({ url }) {
    const id = idOf(url, /short-video\/([\w-]+)/);
    if (!id) return null;
    const cards = await withTab('https://cp.kuaishou.com/article/manage/video', async (t) => {
      const expr = `(${readKuaishouVideoCards.toString()})(document)`;
      let found = null;
      for (let i = 0; i < 8 && !(found && found.length); i++) {
        found = await evaluate(t, expr);
        if (found && found.length) break;
        await sleep(1000);
      }
      return found;
    }, { wait: 2000 });
    const base = kuaishouMetricsFromCards(cards, id);
    if (!base) return null;
    let shares = null;
    try {
      shares = await withTab(`https://cp.kuaishou.com/statistics/article/detail/${encodeURIComponent(id)}`, (t) => evaluate(t, kuaishouShareJs), { wait: 2000 });
    } catch { shares = null; }
    return { ...base, shares: kuaishouCount(shares) };
  },
  async zhihu({ url }) {
    const id = zhihuPinId(url);
    if (!id) return null;
    const expr = `(${readZhihuStatisticCards.toString()})(document)`;
    const page = `https://www.zhihu.com/creator/analytics/work/pin/${id}`;
    const cards = await withTab(page, async (t) => {
      let found = null;
      for (let i = 0; i < 8; i++) {
        found = await evaluate(t, expr);
        if (found && found.some((c) => c && c.title === '播放总量')) return found;
        await sleep(1000);
      }
      return found;
    }, { wait: 2000 });
    return zhihuMetricsFromCards(cards);
  },
  async channels({ p }) {
    // publish.json 里视频号写的是 desc（不是 body），取不到 body 时按 desc / 短标题退回，否则会抛 TypeError 一直读不到数
    const src = String((p && (p.body || p.desc || p.shortTitle || p.title)) || '');
    const first = src.split('\n')[0].trim().slice(0, 30);
    if (!first) return null;   // 三个字段都空时别用空串去匹配，否则 startsWith('') 会撞上第一条作品（别人家的数）
    const n = await withTab('https://channels.weixin.qq.com/platform/post/list', (t) => evaluate(t, `(()=>{const R=document.querySelector('wujie-app')&&document.querySelector('wujie-app').shadowRoot;if(!R)return null;const c=[...R.querySelectorAll('.post-feed-item')].find(c=>c.innerText.trim().startsWith(${J(first)}));if(!c)return null;const o={};for(const d of c.querySelectorAll('.data-item')){const k=/eyes/.test(d.innerHTML)?'views':/outlined-like/.test(d.innerHTML)?'likes':/comment/.test(d.innerHTML)?'comments':/icon-share/.test(d.innerHTML)?'shares':/thumb/.test(d.innerHTML)?'recommend':'';if(k)o[k]=d.innerText.trim()}return o})()`), { wait: 14000 });
    return n && { views: num(n.views), likes: num(n.likes), comments: num(n.comments), shares: num(n.shares), extra: { 推荐: num(n.recommend) } };
  },
  async youtube({ url, p }) {
    const id = idOf(url, /youtu\.be\/([\w-]+)/);
    const c = await withTab('https://studio.youtube.com/', async (t) => {
      await evaluate(t, `(location.href = location.href.replace(/(\\/channel\\/[^/]+).*/, '$1/videos/upload'), 1)`); await sleep(10000);
      return evaluate(t, `(()=>{const r=[...document.querySelectorAll('ytcp-video-row')].find(r=>{const a=r.querySelector('a[href*="/video/"]');return (${J(id)}&&a&&a.href.includes(${J(id)}))||((r.querySelector('#video-title')||{}).innerText||'').trim()===${J(p.title)}});if(!r)return null;const g=(k)=>((r.querySelector('.tablecell-'+k)||{}).innerText||'').trim();return {views:g('views'),comments:g('comments'),likes:g('likes')}})()`);
    }, { wait: 9000 });
    return c && { views: num(c.views), comments: num(c.comments), likes: num(c.likes) };
  },
  // X：视频帖 + 它引用的长文帖子一起算（长文链接记在任务备注里「长文 https://x.com/…/status/…」）
  async x({ url, detail }) {
    const one = async (u) => {
      const id = idOf(u, /status\/(\d+)/);
      if (!id) return null;
      const expr = `(${readXPostSnapshot.toString()})(document, ${J(id)})`;
      const snap = await withTab(u, async (t) => {
        let fallback = null;
        for (let i = 0; i < 8; i++) {
          const r = await evaluate(t, expr).catch(() => null);
          const m = parseXPostMetrics(r);
          if (m && m.views != null) return r;
          if (m) fallback = r;
          await sleep(1500);
        }
        return fallback;
      }, { wait: 3000 });
      return parseXPostMetrics(snap);
    };
    const v = await one(url);
    const art = ((detail || '').match(/长文\s*(https:\/\/x\.com\/[^\s（）()]+?\/status\/\d+)/) || [])[1];
    if (!art || art === url) return v;
    await sleep(2000);
    const a = await one(art);
    if (!v && !a) return null;
    const sum = (k) => (v?.[k] == null && a?.[k] == null) ? null : (v?.[k] ?? 0) + (a?.[k] ?? 0);
    return { views: sum('views'), likes: sum('likes'), comments: sum('comments'), favorites: sum('favorites'), shares: sum('shares'),
      extra: { 视频帖播放: v?.views ?? null, 长文播放: a?.views ?? null } };
  },
  async instagram({ url }) {   // 在自己登录的页面里读这条 Reels 的作品信息（播放、赞、评论、转发）
    const sc = idOf(url, /\/reel\/([\w-]+)/); if (!sc) return null;
    const m = await withTab(url, (t) => evaluate(t, `(async()=>{const A='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';let pk=0n;for(const c of ${J(sc)})pk=pk*64n+BigInt(A.indexOf(c));
      const r=await fetch('/api/v1/media/'+pk+'/info/',{credentials:'include',headers:{'X-IG-App-ID':'936619743392459'}});if(!r.ok)return null;const it=((await r.json()).items||[])[0];
      return it?{views:it.play_count??it.ig_play_count,likes:it.like_count,comments:it.comment_count,shares:it.reshare_count}:null})()`), { wait: 6000 });
    return m && { views: m.views ?? null, likes: m.likes ?? null, comments: m.comments ?? null, shares: m.shares ?? null };
  },
  async threads({ url }) {   // 串文页底部的赞、回复、转发、分享（数字为 0 时不显示）；网页上看不到播放数，留空
    if (!/\/post\//.test(url || '')) return null;
    const m = await withTab(url, (t) => evaluate(t, thActionsJs), { wait: 8000 });
    if (!m) return null;
    return { views: null, likes: num(m.likes), comments: num(m.comments), shares: num(m.reposts), extra: { 分享: num(m.shares) } };
  },
  async zsz({ url, p }) {
    const id = idOf(url, /courseId=(\w+)/);
    if (!SITE || SITE.salesOnly) return null;
    const c = await withTab(SITE.admin, (t) => evaluate(t, `fetch(${J(SITE.coursesApi)},{credentials:'include'}).then(r=>r.json()).then(x=>{const c=(x.courses||[]).find(c=>c._id===${J(id)}||c.title===${J(p.title)});return c?{views:c.viewCount||0}:null})`));
    return c && { views: c.views };
  },
};
