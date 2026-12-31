// Cake! Cake! Cake! ランキング API(Cloudflare Workers + Durable Objects の SQLite)
//   GET  /scores  → 上位100人 { scores:[{name,score}] }
//   POST /scores  → 登録 { name, errs:[面ごとの誤差%。途中から再開して遊んでいない面は null] }
// 点数はサーバーで計算する(ゲームと同じ式)。1人(名前)につき最高点を1件、上位100人だけ残す。
// 不正対策は簡易なものです(ブラウザから送る値は完全には信用できません)。
const STAGES = 8, LIMIT = 15, MAX_NAME = 8, MAX_LIST = 100, MIN_INTERVAL_MS = 15000;
const PTS = [[0, 1000], [5, 300], [10, 100], [LIMIT, 50]];   // ゲーム側の PTS と同じにする

const points = x => {
  const i = Math.max(1, PTS.findIndex(p => x <= p[0])), [a, p] = PTS[i - 1], [b, q] = PTS[i];
  return Math.round(p + (q - p) * (x - a) / (b - a));
};

// 名前: 全角英数を半角に寄せ、制御文字・見えない文字・< > を取り除いて 8 文字まで
const cleanName = v => [...String(v ?? '').normalize('NFKC')
  .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff<>]/g, '')
  .replace(/\s+/g, ' ').trim()].slice(0, MAX_NAME).join('').trim();

// 最後の面をクリアしていることが必要
function scoreOf(errs) {
  if (!Array.isArray(errs) || errs.length !== STAGES || errs[STAGES - 1] === null) return null;
  let sum = 0;
  for (const e of errs) {
    if (e === null) continue;
    if (typeof e !== 'number' || !(e >= 0 && e <= LIMIT)) return null;
    sum += points(Math.round(e * 10) / 10);
  }
  return sum;
}

const TOP_SQL = `SELECT name, score FROM scores ORDER BY score DESC, created_at ASC LIMIT ${MAX_LIST}`;

function reply(request, env, body, status = 200) {
  const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim()), origin = request.headers.get('Origin') || '';
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
  if (allowed.includes('*')) h['Access-Control-Allow-Origin'] = '*';
  else if (allowed.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: h });
}

async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function handle(request, env) {
  if (request.method === 'OPTIONS') return reply(request, env, null, 204);
  if (new URL(request.url).pathname !== '/scores') return reply(request, env, { error: 'not_found' }, 404);
  const top = async () => (await env.DB.prepare(TOP_SQL).all()).results;
  if (request.method === 'GET') return reply(request, env, { scores: await top() });
  if (request.method !== 'POST') return reply(request, env, { error: 'method_not_allowed' }, 405);

  const text = await request.text();
  if (text.length > 1000) return reply(request, env, { error: 'too_large' }, 413);
  let b;
  try { b = JSON.parse(text); } catch { return reply(request, env, { error: 'bad_request' }, 400); }
  const name = cleanName(b?.name), score = scoreOf(b?.errs);
  if (!name) return reply(request, env, { error: 'bad_name' }, 400);
  if (score === null) return reply(request, env, { error: 'bad_values' }, 400);

  const ip = await sha256((env.SALT || '') + (request.headers.get('CF-Connecting-IP') || 'unknown')), now = Date.now();
  const last = await env.DB.prepare('SELECT created_at FROM scores WHERE ip_hash = ? ORDER BY created_at DESC LIMIT 1').bind(ip).first();
  if (last && now - last.created_at < MIN_INTERVAL_MS) return reply(request, env, { error: 'too_fast' }, 429);

  const key = name.toLowerCase();
  const mine = await env.DB.prepare('SELECT score FROM scores WHERE name_key = ?').bind(key).first();
  if (!mine || score > mine.score) {
    await env.DB.batch([
      env.DB.prepare('INSERT OR REPLACE INTO scores (name_key, name, score, ip_hash, created_at) VALUES (?, ?, ?, ?, ?)').bind(key, name, score, ip, now),
      env.DB.prepare(`DELETE FROM scores WHERE name_key NOT IN (SELECT name_key FROM scores ORDER BY score DESC, created_at ASC LIMIT ${MAX_LIST})`),
    ]);
  }
  const best = mine ? Math.max(mine.score, score) : score, scores = await top();
  const kept = scores.some(r => r.name.toLowerCase() === key);   // 100位に届かなければ残らない
  const rank = kept ? scores.filter(r => r.score > best).length + 1 : 0;
  return reply(request, env, { ok: true, name, score, best, rank, scores });
}

// 保存先。1つの Durable Object にまとめて、その中の SQLite に残す(D1 の個数の上限を使わない)
const SCHEMA = `CREATE TABLE IF NOT EXISTS scores (
  name_key   TEXT    PRIMARY KEY,   
  name       TEXT    NOT NULL,
  score      INTEGER NOT NULL,
  ip_hash    TEXT    NOT NULL,      
  created_at INTEGER NOT NULL       
);
CREATE INDEX IF NOT EXISTS idx_scores_score ON scores (score DESC, created_at);
CREATE INDEX IF NOT EXISTS idx_scores_ip ON scores (ip_hash, created_at);`;   // name_key は名前を小文字にそろえたもの。IP そのものは保存しない

export class Ranking {
  constructor(ctx, env) {
    const sql = ctx.storage.sql;
    sql.exec(SCHEMA);
    const stmt = (q, args = []) => ({
      bind: (...a) => stmt(q, a),
      run: () => sql.exec(q, ...args).toArray(),
      all: async () => ({ results: sql.exec(q, ...args).toArray() }),
      first: async () => sql.exec(q, ...args).toArray()[0] ?? null,
    });
    const DB = { prepare: q => stmt(q), batch: async list => ctx.storage.transactionSync(() => list.forEach(s => s.run())) };
    this.env = { ...env, DB };
  }
  async fetch(request) {
    try { return await handle(request, this.env); }
    catch { return reply(request, this.env, { error: 'unavailable' }, 503); }
  }
}

export default {
  fetch: (request, env) => env.RANKING.get(env.RANKING.idFromName('global')).fetch(request),
};
