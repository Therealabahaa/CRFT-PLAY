'use strict';
// Test helper: a FAKE Telegram. Loaded with `node --require tests/fake-telegram.js server.js`, it replaces every call to api.telegram.org,
// so the bot can be tested without touching a real bot or chat. Control on 127.0.0.1:FAKE_TG_PORT:
//   POST /push  — an update (a message or a button press) for the bot to receive
//   GET  /calls?since=n — everything the bot sent since call n
const http = require('node:http');
const realFetch = global.fetch;
const queue = [], calls = [], waiters = [];
let updateId = 1000, msgId = 500;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!u.startsWith('https://api.telegram.org/')) return realFetch(url, opts);
  const method = u.split('/').pop();
  let body = {}; try { body = JSON.parse(opts.body || '{}'); } catch { body = { file: true }; }
  calls.push({ method, body });
  const ok = result => new Response(JSON.stringify({ ok: true, result }), { headers: { 'Content-Type': 'application/json' } });
  if (method === 'getUpdates') {
    if (body.offset === -1) return ok([]);
    if (!queue.length) await new Promise(r => { waiters.push(r); setTimeout(r, 1000); });
    return ok(queue.splice(0));
  }
  if (method === 'getMe') return ok({ id: 1, is_bot: true, username: 'test_bot' });
  if (method === 'getChatMember') return ok({ status: body.user_id === 111 ? 'creator' : 'member' });
  if (method === 'sendMessage' || method === 'sendDocument') return ok({ message_id: ++msgId });
  return ok(true);
};
http.createServer((req, res) => {
  let s = '';
  req.on('data', d => { s += d; }).on('end', () => {
    if (req.method === 'POST') { const up = JSON.parse(s); up.update_id = ++updateId; queue.push(up); waiters.splice(0).forEach(r => r()); res.end('{}'); return; }
    const since = Number(new URL(req.url, 'http://x').searchParams.get('since') || 0);
    res.end(JSON.stringify({ n: calls.length, calls: calls.slice(since) }));
  });
}).listen(Number(process.env.FAKE_TG_PORT || 3997), '127.0.0.1');
