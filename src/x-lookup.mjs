export const profileLink = `document.querySelector('a[data-testid=AppTabBar_Profile_Link],nav a[aria-label="Profile"],nav a[aria-label="个人资料"],nav a[aria-label="個人資料"]')?.href`;
const scheduled = 'https://x.com/compose/post/unsent/scheduled';

function scheduledPage(first) {
  if (location.pathname !== '/compose/post/unsent/scheduled') return null;
  const d = document.querySelector('[role=dialog]');
  if (!d || d.querySelector('[role=progressbar]')) return null;
  const tab = d.querySelector('[role=tab][aria-selected=true]');
  const body = d.innerText;
  if (tab && !/^(Scheduled|已预排期|预排期|已排定|定时)$/.test(tab.innerText.trim())) return null;
  if (!tab && !/Scheduled|定时|预排期/.test(body)) return null;
  if (/Something went wrong|Try again|重试|出了点问题/i.test(body)) return null;
  if (body.includes(first)) return { status: '定时', url: '', time: body.match(/Will send on ([^\n]+)/)?.[1] || '' };
  // 未读到列表和明确的空状态时，不能放行上传。
  if (/Hold that thought|No scheduled posts|You (?:have no|haven.t scheduled|don.t have any)|还没有.*(?:帖子|推文)|暂无定时|尚無.*貼文/i.test(body)
      || /Will send on|将于.*发送|預定於/.test(body) || d.querySelector('article,[role=listitem]')) return { empty: true };
  return null;
}

function profilePage(path, first) {
  if (location.pathname !== path) return null;
  const articles = document.querySelectorAll('main article');
  let readable = false;
  for (const a of articles) {
    const content = a.querySelector('[data-testid=tweetText],div[dir][lang]');
    const link = [...a.querySelectorAll('a[href*="/status/"]')].find(e => {
      const [user, status, id, extra] = e.pathname.slice(1).split('/');
      return e.origin === location.origin && '/' + user === path && status === 'status' && /^\d+$/.test(id) && !extra;
    });
    if (!content || !link) continue;
    readable = true;
    if (content.innerText.trim().startsWith(first))
      return { status: '已发布', url: link.origin + link.pathname, time: link.querySelector('time')?.dateTime || '' };
  }
  if (readable || document.querySelector('main [data-testid=emptyState]')) return { empty: true };
  return null;
}

// 查重和取链复用同一套读取规则。只导航当前检查用的临时标签页。
export async function findX(t, text, { evaluate, sleep }) {
  const first = text.trim().split('\n')[0].trim();
  if (!first) throw Error('X 文案为空，不能查重');
  const me = await evaluate(t, profileLink);
  if (!me || !/^https:\/\/x\.com\/\w+$/.test(me)) throw Error('X 没读到个人主页入口');
  for (const [url, read, name] of [
    [scheduled, `(${scheduledPage})(${JSON.stringify(first)})`, '定时列表'],
    [me, `(${profilePage})(${JSON.stringify(new URL(me).pathname)},${JSON.stringify(first)})`, '个人主页'],
  ]) {
    await evaluate(t, `(location.href=${JSON.stringify(url)},1)`);
    await sleep(2000);
    let result;
    for (let i = 0; i < 12 && !result; i++) {
      await sleep(1000);
      result = await evaluate(t, read);
    }
    if (!result) throw Error(`X 未能核实${name}，请人工检查`);
    if (!result.empty) return result;
  }
  return null;
}

// 新版主页把发布时间放进了链接的悬停提示。按页面所在浏览器的时区解析。
export async function xPostTime(t, url, cdp) {
  const link = `[...document.querySelectorAll('main article a[href*="/status/"]')].find(a=>a.origin+a.pathname===${JSON.stringify(url)})`;
  await cdp.hover(t, link);
  const read = `(()=>{if (!${link}?.hasAttribute('data-popup-open')) return null;
    const tips = document.querySelectorAll('[data-base-ui-portal] [data-open][data-side][tabindex]');
    if (tips.length !== 1) return null;
    const m = tips[0].innerText.trim().match(/^(\\d{1,2}:\\d{2} [AP]M) · ([A-Za-z]+ \\d{1,2}, \\d{4})$/);
    if (!m) return null;
    const ms = Date.parse(m[2] + ' ' + m[1]);
    return Number.isFinite(ms) ? ms : null})()`;
  return await cdp.waitFor(t, read, 2500, 250) || '';
}
