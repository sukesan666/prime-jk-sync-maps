'use strict';
const test = require('node:test');
const assert = require('node:assert');
const g = require('../scripts/ingest.js');

const body = d => `${g.MARK}\n作品: らんま1/2\n\n\`\`\`json\n${JSON.stringify(d)}\n\`\`\`\n`;
const ok = { v: 1, tid: 7583, count: 13, start: 1759593300, vodLen: 1370, title: 'らんま1/2(2025)', station: '日本テレビ',
  segments: [[59, 210, 0], [351, 1002, 151], [1171, 1740, 802]] };

test('正しい対応表を読む', () => {
  const s = g.parseSubmission(body(ok), 1797700000);
  assert.equal(s.error, undefined);
  assert.equal(s.tid, 7583);
  assert.deepEqual(s.segments[1], [351, 1002, 151]);
});

test('おかしな対応表は取り込まない', () => {
  assert.match(g.parseSubmission('ただの Issue').error, /共有する/);
  assert.match(g.parseSubmission(body({ ...ok, tid: 'x' })).error, /TID/);
  assert.match(g.parseSubmission(body({ ...ok, segments: [[10, 5, 0]] })).error, /時刻/);
  assert.match(g.parseSubmission(body({ ...ok, segments: [[300, 400, 0], [100, 200, 100]] })).error, /順/);
  assert.match(g.parseSubmission(body({ ...ok, start: 1999999999 }), 1797700000).error, /放送開始/);
  assert.match(g.parseSubmission(`${g.MARK}\n\`\`\`json\n{bad\n\`\`\``).error, /読めません/);
});

test('同じ放送の対応表をまとめ、真ん中のものを使う', () => {
  const s = g.parseSubmission(body(ok), 1797700000);
  let d = g.addSubmission(null, s, { issue: 1, by: 'a', at: 't' });
  const near = { ...s, segments: [[61, 212, 0], [353, 1004, 151], [1173, 1742, 802]] };
  const bad = { ...s, segments: [[0, 1370, 0]] };
  d = g.addSubmission(d, near, { issue: 2, by: 'b', at: 't' });
  d = g.addSubmission(d, bad, { issue: 3, by: 'c', at: 't' });
  assert.equal(d.groups.length, 1);
  assert.equal(d.groups[0].n, 3);
  assert.notDeepEqual(d.groups[0].best, bad.segments);
  // 同じ人の 2 回目は置き換える
  d = g.addSubmission(d, near, { issue: 4, by: 'c', at: 't' });
  assert.equal(d.groups[0].n, 3);
  // 別の放送（放送開始が違う）は別の組
  d = g.addSubmission(d, { ...s, start: s.start + 86400 }, { issue: 5, by: 'a', at: 't' });
  assert.equal(d.groups.length, 2);
});
