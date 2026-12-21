import { findX, profileLink, xPostTime } from './x-lookup.mjs';

// 新版 X 的首页也有输入框。只认独立发帖页里唯一的发帖弹窗。
function composer() {
  if (location.origin !== 'https://x.com' || location.pathname !== '/compose/post') return null;
  const dialogs = document.querySelectorAll('[role=dialog]');
  if (dialogs.length !== 1) return null;
  const d = dialogs[0], boxes = d.querySelectorAll('textarea');
  const file = d.querySelector('input[type=file]');
  if (boxes.length !== 1 || !file || !/video\/|\.mp4/i.test(file.accept)) return null;
  return { d, box: boxes[0], file };
}

const current = `(${composer})()`;
export const xReady = `!!${current}`;
export const xFilled = `!!(${current}?.box.value.trim() || document.querySelector('[data-testid=tweetTextarea_0]')?.innerText.trim())`;

const scheduleButton = `${current}?.d.querySelector('button[aria-label="Schedule post"],button[aria-label="预排期帖子"],button[aria-label="排定貼文時間"]')`;
const calendar = `document.querySelector('[role=dialog]:has(input[type=time])')`;

// 根据北京时间生成日期和时间。弹窗内的日期与时间都要回读，避免点错相邻月份的同一天。
async function setSchedule(t, s, cdp) {
  const { evaluate, waitFor, setValue } = cdp;
  if (!await evaluate(t, `(()=>{const b=${scheduleButton}; if (!b || b.disabled) return false; b.click(); return true})()`))
    throw Error('X 找不到可用的定时按钮');
  if (!await waitFor(t, `!!${calendar}`, 8000)) throw Error('X 定时日历没有打开');
  const date = new Date(Date.UTC(s.y, s.m - 1, s.d));
  const labels = ['en-US', 'zh-CN', 'zh-TW'].map(locale => date.toLocaleDateString(locale, { dateStyle: 'full', timeZone: 'UTC' }));
  const target = `[...${calendar}.querySelectorAll('[role=gridcell] button')].find(b => ${JSON.stringify(labels)}.includes(b.ariaLabel))`;
  const next = `${calendar}.querySelector('button[aria-label="Next month"],button[aria-label="下个月"],button[aria-label="下個月"]')`;
  const first = `${calendar}.querySelector('[role=gridcell] button')?.ariaLabel`;
  if (!await evaluate(t, `/GMT\\+0?8\\b/.test(${calendar}.innerText)`)) throw Error('X 定时页面时区不是 GMT+8，已停止');
  for (let i = 0; !await evaluate(t, `!!${target}`); i++) {
    const before = await evaluate(t, first);
    if (i >= 18 || !before || !await evaluate(t, `(()=>{const b=${next}; if (!b || b.disabled) return false; b.click(); return true})()`)
      || !await waitFor(t, `!!${first} && ${first} !== ${JSON.stringify(before)}`, 2000)) throw Error('X 定时日历找不到目标月份');
  }
  const selected = `${target}?.closest('[role=gridcell]')?.ariaSelected === 'true'`;
  await evaluate(t, `${target}.click()`);
  if (!await waitFor(t, selected, 3000)) throw Error('X 定时日期未选中');
  const input = `${calendar}.querySelector('input[type=time]')`;
  await setValue(t, input, s.hm);
  await cdp.sleep(400);
  const saved = await evaluate(t, `(()=>{const d=${calendar};
    if (!d || !(${selected}) || ${input}.value !== ${JSON.stringify(s.hm)}) return false;
    const buttons=[...d.querySelectorAll('button')].filter(b=>/^(Schedule|预排期|定时|排程)$/.test(b.innerText.trim()));
    if (buttons.length !== 1 || buttons[0].disabled || d.querySelector('textarea')) return false;
    buttons[0].click(); return true})()`);
  if (!saved || !await waitFor(t, xReady, 4000)) throw Error('X 日历时间未确认，已停止');
}

function checkComposer(c, text, stamp, click) {
  if (!c) return { reason: 'X 发帖框不见了或存在多个弹窗' };
  const { d, box } = c;
  if (box.value.trim() !== text.trim()) return { reason: 'X 发帖文案与工程不一致' };
  const buttons = [...d.querySelectorAll('button')];
  const times = buttons.map(b => b.innerText.trim()).filter(s => /^(Will send on|预定于|将于|排定於)/.test(s));
  if (times.length > 1 || (times[0] || null) !== stamp) return { reason: 'X 定时与计划不一致，未提交' };
  const action = stamp ? /^(Schedule|预排期|定时|排程)$/ : /^(Post|发帖|發佈貼文)$/;
  const matches = buttons.filter(b => action.test(b.innerText.trim()));
  if (matches.length !== 1) return { reason: 'X 无法唯一确定提交按钮' };
  const b = matches[0];
  if (b.disabled || b.getAttribute('aria-disabled') === 'true' || /Uploading|Processing video|正在上传|视频处理中/i.test(d.innerText))
    return { pending: true };
  if (!d.querySelector('video[src], video source[src]')) return { reason: 'X 未确认视频附件，请人工核实' };
  if (click) b.click();
  return { ok: true };
}

export function xCheck(text, iso, click = false) {
  let stamp = null;
  if (iso) {
    const date = new Date(iso), timeZone = 'Asia/Shanghai';
    const day = date.toLocaleDateString('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    const hm = date.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true });
    stamp = `Will send on ${day} at ${hm}`;
  }
  return `(${checkComposer})(${current},${JSON.stringify(text)},${JSON.stringify(stamp)},${click})`;
}

// 仅包裹旧商店版的内存对象，保留插件自己的预检、填写流程和后续自动升级。
export function compatibleX(original, cdp) {
  return {
    ...original,
    ready: `(${original.ready}) || ${xReady}`,
    links: original.links && {
      ...original.links,
      ready: `(${original.links.ready}) || !!${profileLink}`,
      async collect(t, p, project) {
        if (await cdp.evaluate(t, original.links.ready)) return original.links.collect(t, p, project);
        const found = await findX(t, p.text, cdp);
        if (found?.url && !found.time) found.time = await xPostTime(t, found.url, cdp);
        return found;
      },
    },
    async fill(ctx) {
      const { tabId: t, p, video, schedule } = ctx;
      if (await cdp.evaluate(t, original.ready)) return original.fill(ctx);
      const focused = await cdp.evaluate(t, `(()=>{const c=${current}; if(!c || c.box.value) return false;
        c.box.focus(); return document.activeElement===c.box})()`);
      if (!focused) throw Error('X 发帖框非空或无法聚焦，未填写');
      await cdp.insertText(t, p.text);
      if (!await cdp.evaluate(t, `${current}?.box.value === ${JSON.stringify(p.text)}`)) throw Error('X 文案回读不一致，未上传');
      await cdp.setFiles(t, `${current}.file`, [video]);
      ctx.log('X 视频开始上传');
      await cdp.sleep(3000);
      if (schedule) await setSchedule(t, schedule, cdp);
    },
  };
}
