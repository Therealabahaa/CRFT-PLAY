'use strict';
// PlayStation's sign-in as a lounge's PC sees it (loaded before it with --require): always the same account, and nothing leaves this computer
const real = globalThis.fetch;
globalThis.fetch = async (url, options) =>
  /playstation|sony/i.test(String(url))
    ? Response.json(
        options?.method === 'POST'
          ? { access_token: 'pretend' }
          : { user_id: '4242424242424242', online_id: 'arena' }
      )
    : real(url, options);
