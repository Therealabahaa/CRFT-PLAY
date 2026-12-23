'use strict';

// Preloaded only in the disposable test server. No outbound service calls.
global.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.telegram.org/') || !String(url).endsWith('/sendMessage'))
    throw new Error('Offline test server');
  const body = JSON.parse(options.body);
  if (!body.text || body.chat_id !== '111') throw new Error('Unexpected test recipient or message');
  return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
