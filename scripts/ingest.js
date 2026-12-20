'use strict';
// Issue に貼られた対応表を読み、data/<TID>/<話数>.json に足す（GitHub Actions から呼ぶ）。
// Issue の本文は event のファイルから読む（シェルに文字列として渡さない）。
const fs = require('fs');
const path = require('path');

const MARK = '<!-- prime-jk-sync-mapping v1 -->';

/** 本文から対応表を取り出して確かめる。正しくなければ { error } */
function parseSubmission(body, now = Date.now() / 1000) {
  body = String(body || '');
  if (!body.includes(MARK)) return { error: 'Prime JK Sync の「共有する」から作った Issue ではありません' };
  if (body.length > 20000) return { error: '本文が長すぎます' };
  const m = body.match(/```json\s*\n([\s\S]*?)\n```/);
  if (!m) return { error: '対応表（```json の欄）が見つかりません' };
  let d;
  try { d = JSON.parse(m[1]); } catch (_) { return { error: '対応表の JSON が読めません' }; }
  const num = (v, lo, hi) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi;
  if (!d || d.v !== 1) return { error: '対応表の版が違います' };
  if (!Number.isInteger(d.tid) || d.tid <= 0 || d.tid > 1e7) return { error: 'TID が正しくありません' };
  if (!num(d.count, 0, 10000) || Math.round(d.count * 10) !== d.count * 10) return { error: '話数が正しくありません' };
  if (!Number.isInteger(d.start) || d.start < 946652400 || d.start > now + 86400) return { error: '放送開始が正しくありません' };
  if (!num(d.vodLen, 60, 4 * 3600)) return { error: '配信版の長さが正しくありません' };
  if (!Array.isArray(d.segments) || d.segments.length < 1 || d.segments.length > 12) return { error: '区間の数が正しくありません（1〜12）' };
  const segs = [];
  let lastTo = -Infinity, lastVod = -Infinity;
  for (const s of d.segments) {
    if (!Array.isArray(s) || s.length !== 3) return { error: '区間の形が正しくありません' };
    const [a, b, v] = s;
    if (!num(a, -600, 6 * 3600) || !num(b, -600, 6 * 3600) || !num(v, 0, 4 * 3600) || b <= a) return { error: '区間の時刻が正しくありません' };
    if (a < lastTo - 0.05 || v < lastVod) return { error: '区間が時刻の順に並んでいません' };
    lastTo = b; lastVod = v;
    segs.push([round1(a), round1(b), round1(v)]);
  }
  const text = x => (typeof x === 'string' ? x.slice(0, 120).replace(/[\u0000-\u001f<>]/g, '') : '');
  return { tid: d.tid, count: d.count, start: d.start, vodLen: round1(d.vodLen), segments: segs, title: text(d.title), station: text(d.station) };
}
function round1(x) { return Math.round(x * 10) / 10; }

/** 2 つの対応表のずれ（配信版の時刻ごとに放送の時刻を比べた平均。秒） */
function distance(s1, s2, vodLen) {
  const toTv = (segs, t) => { for (const [a, b, v] of segs) if (t >= v && t < v + (b - a)) return a + (t - v); return null; };
  let sum = 0, n = 0;
  for (let t = 0; t < vodLen; t += 5) {
    const x = toTv(s1, t), y = toTv(s2, t);
    if (x == null && y == null) continue;
    sum += x == null || y == null ? 120 : Math.min(120, Math.abs(x - y)); n++;
  }
  return n ? sum / n : 0;
}

/**
 * 話のファイルに 1 件足す。同じ放送（放送開始が同じ）で配信版の長さが 5 秒以内のものを 1 組にまとめ、
 * 組の中でほかとのずれの合計がいちばん小さいもの（真ん中）を best にする（1 件だけおかしな対応表が来ても引っ張られない）
 */
function addSubmission(file, sub, meta) {
  const data = file && file.v === 1 ? file : { v: 1, tid: sub.tid, count: sub.count, title: '', groups: [] };
  if (sub.title) data.title = sub.title;
  let g = data.groups.find(x => x.start === sub.start && Math.abs(x.vodLen - sub.vodLen) <= 5);
  if (!g) { g = { start: sub.start, station: sub.station, vodLen: sub.vodLen, n: 0, best: null, entries: [] }; data.groups.push(g); }
  g.entries = g.entries.filter(e => !(meta.by && e.by === meta.by));   // 同じ人は新しい方だけ
  g.entries.push({ segments: sub.segments, vodLen: sub.vodLen, issue: meta.issue, by: meta.by, at: meta.at });
  g.entries = g.entries.slice(-50);
  let best = null, bv = Infinity;
  for (const e of g.entries) {
    const s = g.entries.reduce((acc, o) => acc + distance(e.segments, o.segments, Math.min(e.vodLen, o.vodLen)), 0);
    if (s < bv) { bv = s; best = e; }
  }
  g.best = best.segments; g.vodLen = best.vodLen; g.n = g.entries.length;
  if (sub.station) g.station = sub.station;
  data.groups.sort((a, b) => a.start - b.start);
  return data;
}

function filePath(root, sub) { return path.join(root, 'data', String(sub.tid), `${sub.count}.json`); }

function main() {
  const ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const issue = ev.issue;
  const out = (k, v) => fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}<<__END__\n${v}\n__END__\n`);
  const sub = parseSubmission(issue.body);
  if (sub.error) { out('ok', 'false'); out('message', `取り込めませんでした: ${sub.error}`); return; }
  const fp = filePath(process.cwd(), sub);
  let cur = null;
  try { cur = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (_) {}
  const data = addSubmission(cur, sub, { issue: issue.number, by: issue.user && issue.user.login, at: issue.created_at });
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, JSON.stringify(data, null, 1) + '\n');
  const g = data.groups.find(x => x.start === sub.start && Math.abs(x.vodLen - sub.vodLen) <= 5);
  out('ok', 'true');
  out('path', path.relative(process.cwd(), fp).replace(/\\/g, '/'));
  out('message', `取り込みました（${sub.title || 'TID ' + sub.tid} 第${sub.count}話。この放送の対応表は ${g.n} 件になりました）。ありがとうございます`);
}

module.exports = { MARK, parseSubmission, addSubmission, distance };
if (require.main === module) main();
