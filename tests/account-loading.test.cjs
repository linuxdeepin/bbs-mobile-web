const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const { computed, ref, reactive, nextTick } = require('vue');
const { computedAsync, until } = require('@vueuse/core');
const { find, evaluate, loadTS } = require('./helpers.cjs');
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick(); };

test('the initial account lookup is bounded by a timeout', async () => {
  let options;
  const { GetAccountInfo } = loadTS('src/api/account.ts', {
    './http': {
      http: {
        get: async (_url, requestOptions) => {
          options = requestOptions;
          return { data: { id: 7 } };
        },
      },
    },
  });
  await GetAccountInfo();
  assert.equal(options.timeout, 10000);
});

test('a cold-start composer waits for account loading before deciding to redirect', async () => {
  let redirects = 0, badgeLoads = 0;
  const account = reactive({ loaded: false, is_login: false, gotoLogin() { redirects++; } });
  const hook = find('src/pages/posting/posting.vue', node => ts.isCallExpression(node) && node.expression.getText() === 'useLoad');
  const onLoad = evaluate(`(${hook.arguments[0].getText()})`, {
    account, until, setMessageCount() { badgeLoads++; },
  });
  const loading = onLoad();
  await flush();
  assert.equal(redirects, 0);
  account.is_login = true;
  account.loaded = true;
  await loading;
  assert.equal(redirects, 0);
  assert.equal(badgeLoads, 1);
});

test('a cold-start composer redirects once loading finishes without login', async () => {
  let redirects = 0, badgeLoads = 0;
  const account = reactive({ loaded: false, is_login: false, gotoLogin() { redirects++; } });
  const hook = find('src/pages/posting/posting.vue', node => ts.isCallExpression(node) && node.expression.getText() === 'useLoad');
  const onLoad = evaluate(`(${hook.arguments[0].getText()})`, {
    account, until, setMessageCount() { badgeLoads++; },
  });
  const loading = onLoad();
  await flush();
  assert.equal(redirects, 0);
  account.loaded = true;
  await loading;
  assert.equal(redirects, 1);
  assert.equal(badgeLoads, 0);
});

test('message page does not request data before the account check finishes', async () => {
  let redirects = 0, refreshes = 0;
  const account = reactive({ loaded: false, is_login: false, gotoLogin() { redirects++; } });
  const hook = find('src/pages/message/message.vue', node => ts.isCallExpression(node) && node.expression.getText() === 'useDidShow');
  const onShow = evaluate(`(${hook.arguments[0].getText()})`, {
    account, until, refreshData() { refreshes++; },
  });
  const loading = onShow();
  await flush();
  assert.equal(refreshes, 0);
  assert.equal(redirects, 0);
  account.loaded = true;
  await loading;
  assert.equal(refreshes, 0);
  assert.equal(redirects, 1);
  account.is_login = true;
  await onShow();
  assert.equal(refreshes, 1);
});

test('message loader stays idle until the account check finishes', async () => {
  const account = reactive({ loaded: false, is_login: false });
  const canLoad = computed(() => account.loaded && account.is_login);
  const calls = [];
  const loader = find('src/pages/message/message.vue', node => ts.isCallExpression(node) && node.expression.getText() === 'computedAsync');
  const message = computedAsync(
    evaluate(`(${loader.arguments[0].getText()})`, {
      canLoad,
      Message: async params => { calls.push(params); return { data: [] }; },
      pagination: ref({ page: 1, limit: 20 }),
      tabs: ref(1),
    }),
    undefined,
    { evaluating: ref(true) },
  );
  await flush();
  assert.equal(calls.length, 0);
  account.loaded = true;
  account.is_login = true;
  await flush();
  await flush();
  assert.equal(calls.length, 1);
  assert.deepEqual(message.value, []);
});
