const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const { ref, reactive, nextTick } = require('vue');
const { until } = require('@vueuse/core');
const { bindings, deferred, find, evaluate, loadTS, promptSpy } = require('./helpers.cjs');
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
  let redirects = 0, refreshes = 0, settingsReads = 0;
  const account = reactive({ loaded: false, is_login: false, gotoLogin() { redirects++; } });
  const hook = find('src/pages/message/message.vue', node => ts.isCallExpression(node) && node.expression.getText() === 'useDidShow');
  const onShow = evaluate(`(${hook.arguments[0].getText()})`, {
    account, until, subscribe: { getSetting() { settingsReads++; } }, refreshData() { refreshes++; },
  });
  const loading = onShow();
  await flush();
  assert.equal(refreshes, 0);
  assert.equal(redirects, 0);
  account.loaded = true;
  await loading;
  assert.equal(refreshes, 0);
  assert.equal(settingsReads, 0);
  assert.equal(redirects, 1);
  account.is_login = true;
  await onShow();
  assert.equal(refreshes, 1);
  assert.equal(settingsReads, 1);
});

test('message refresh ignores responses for a previous tab or page', async () => {
  const canLoad = ref(true);
  const isLoading = ref(false);
  const message = ref();
  const requestState = { id: 0 };
  const msgCount = ref({
    at_msg_count: 0,
    letter_msg_count: 0,
    post_msg_count: 0,
    sys_msg_count: 0,
    thread_msg_count: 0,
  });
  const first = deferred();
  const second = deferred();
  let countCalls = 0;
  const { refreshData } = bindings('src/pages/message/message.vue', ['refreshData'], {
    canLoad, isLoading, message, requestState, msgCount,
    pagination: ref({ page: 1, limit: 20 }),
    tabs: ref(1),
    MessageCount: () => { countCalls++; return countCalls === 1 ? first.promise : second.promise; },
    Message: async () => ({ data: { data: [], total_count: countCalls } }),
    Taro: { setTabBarBadge() {}, removeTabBarBadge() {} },
    prompt: promptSpy(),
  });
  const firstRefresh = refreshData();
  await flush();
  const secondRefresh = refreshData();
  await flush();
  second.resolve({ data: { data: { ...msgCount.value, thread_msg_count: 1 } } });
  await secondRefresh;
  assert.equal(message.value.total_count, 2);
  first.resolve({ data: { data: { ...msgCount.value, thread_msg_count: 2 } } });
  await firstRefresh;
  assert.equal(message.value.total_count, 2);
});

test('message refresh reports request failures', async () => {
  const prompt = promptSpy();
  const { refreshData } = bindings('src/pages/message/message.vue', ['refreshData'], {
    canLoad: ref(true),
    isLoading: ref(false),
    message: ref(),
    requestState: { id: 0 },
    msgCount: ref({
      at_msg_count: 0,
      letter_msg_count: 0,
      post_msg_count: 0,
      sys_msg_count: 0,
      thread_msg_count: 0,
    }),
    pagination: ref({ page: 1, limit: 20 }),
    tabs: ref(1),
    MessageCount: async () => { throw new Error('count failed'); },
    Message: async () => ({ data: { data: [], total_count: 0 } }),
    Taro: { setTabBarBadge() {}, removeTabBarBadge() {} },
    prompt,
  });
  const originalError = console.error;
  console.error = () => {};
  try {
    await refreshData();
    assert.equal(prompt.messages.at(-1)[0], 'fail');
    assert.match(prompt.messages.at(-1)[1], /消息加载失败/);
  } finally {
    console.error = originalError;
  }
});
