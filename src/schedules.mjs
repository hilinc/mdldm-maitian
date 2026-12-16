const MIN = 60000, DAY = 1440 * MIN, SHANGHAI = 480 * MIN;
const SAMPLE_LEAD = 30 * MIN, SAMPLE_WINDOW = 72 * 60 * MIN;
const jobs = ['sales', 'daemon'];
const waiting = new Set();

function hasKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function normalizeRule(rule) {
  if (rule?.mode === 'interval' && hasKeys(rule, ['mode', 'minutes']) &&
      Number.isInteger(rule.minutes) && rule.minutes >= 1 && rule.minutes <= 1440) {
    return { mode: 'interval', minutes: rule.minutes };
  }
  if (rule?.mode === 'daily' && hasKeys(rule, ['mode', 'times']) && Array.isArray(rule.times) &&
      rule.times.length > 0 && rule.times.length <= 1440 &&
      rule.times.every(time => typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) &&
      new Set(rule.times).size === rule.times.length) {
    return { mode: 'daily', times: [...rule.times].sort() };
  }
  throw new Error('请输入 1–1440 的整数分钟，或不重复的 24 小时时刻（HH:MM）');
}

export function normalizeSchedules(value) {
  if (value === undefined) return { sales: { mode: 'interval', minutes: 60 }, daemon: { mode: 'interval', minutes: 60 } };
  if (!hasKeys(value, jobs)) throw new Error('需同时设置小鹅通同步和守护检查');
  return { sales: normalizeRule(value.sales), daemon: normalizeRule(value.daemon) };
}

function shanghaiMidnight(time) {
  return Math.floor((time + SHANGHAI) / DAY) * DAY - SHANGHAI;
}

export function nextSlot(rule, after) {
  if (rule.mode === 'interval') return after + rule.minutes * MIN;
  const midnight = shanghaiMidnight(after);
  const timeOffset = time => (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) * MIN;
  for (const time of rule.times) {
    const slot = midnight + timeOffset(time);
    if (slot > after) return slot;
  }
  return midnight + DAY + timeOffset(rule.times[0]);
}

// The last daily cutoff can fall yesterday for a user who only checks in the morning.
export function latestDailyDay(hour, now = Date.now()) {
  const date = new Date(now + SHANGHAI - hour * 60 * MIN);
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()].join('/');
}

export function eveningCheckDue(publish, now, nextSweep) {
  const hoursLeft = (publish - now) / (60 * MIN);
  if (!(hoursLeft >= 6 && hoursLeft <= 30)) return false;
  const evening = shanghaiMidnight(publish) - 4 * 60 * MIN;
  return now >= evening || nextSweep >= publish - 6 * 60 * MIN;
}

// If the daily sweep narrowly precedes the five-minute grace period, its next
// sweep can be over 24h later. Give that episode one eligible link lookup.
export function linkCheckDue(schedule, created, previous, now) {
  const anchor = schedule || created, eligible = schedule ? schedule + 5 * MIN : created;
  return now >= eligible && now < created + 14 * DAY && (now < anchor + DAY || !(previous >= eligible));
}

export function parsePublishedAt(raw) {
  if (!raw) return NaN;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  const x = String(raw).trim().replace(' ', 'T');
  if (!x) return NaN;
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(x)) return Date.parse(x);
  if (/^\d{4}-\d{2}-\d{2}$/.test(x)) return Date.parse(x + 'T00:00:00+08:00');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(x)) return Date.parse(x + ':00+08:00');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(x)) return Date.parse(x + '+08:00');
  return Date.parse(x);
}

// Start the 72h sampling window from any already-published platform so an
// earlier release is not blocked by a later episode schedule.
export function sampleDue(ep, tasks, now = Date.now()) {
  const published = (tasks || []).filter(t => t && t.state === 'published');
  if (!published.length) return false;
  const fallback = parsePublishedAt(ep?.schedule || ep?.created_at);
  const anchors = [];
  for (const t of published) {
    const pub = parsePublishedAt(t.published_at);
    if (Number.isFinite(pub)) { anchors.push(pub); continue; }
    const upd = parsePublishedAt(t.updated_at);
    if (Number.isFinite(upd) && (!Number.isFinite(fallback) || upd < fallback)) anchors.push(upd);
    else if (Number.isFinite(fallback)) anchors.push(fallback);
  }
  return anchors.some(pub => now > pub + SAMPLE_LEAD && now < pub + SAMPLE_WINDOW);
}

export function notifyScheduleChange() {
  for (const wake of waiting) wake();
}

export function waitUntil(target) {
  return new Promise(resolve => {
    let timer;
    function wake() { clearTimeout(timer); waiting.delete(wake); resolve(); }
    waiting.add(wake);
    if (Number.isFinite(target)) timer = setTimeout(wake, Math.max(0, target - Date.now()));
  });
}
