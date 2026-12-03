const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPinia, setActivePinia } = require('pinia');
const { loadTS, promptSpy, deferred } = require('./helpers.cjs');

function fixture() {
  setActivePinia(createPinia());
  const prompt = promptSpy();
  const id = '39N73zpCZ5KZ3SF0NBvDi661mA5yt74X6XAqrsrOZVc';
  const calls = [];
  const taro = {
    requestSubscribeMessage: async () => { calls.push('authorize'); return { [id]: 'accept' }; },
    getSetting: async () => ({ subscriptionsSetting: { mainSwitch: true, itemSettings: { [id]: 'accept' } } }),
    setStorageSync: (key, value) => calls.push([key, value]),
  };
  const api = {
    MessageSubscription: async ids => calls.push(ids),
    MessageUnSubscription: async () => {},
    MessageSubscriptionList: async () => ({ data: [{ TemplateID: id, Status: 'accept', MessageSent: false }] }),
  };
  const { useSubscriptionStore } = loadTS('src/stores/subscription.ts', {
    '@tarojs/taro': taro, '@/api': api, '@/stores': { usePromptStore: () => prompt },
  }, { TARO_ENV: 'weapp' });
  return { store: useSubscriptionStore(), taro, api, prompt, calls, id };
}

test('a click requests permission immediately and registration succeeds before either refresh finishes', async () => {
  const { store, taro, api, prompt, calls, id } = fixture();
  const status = deferred(), settings = deferred();
  api.MessageSubscriptionList = () => status.promise;
  taro.getSetting = () => settings.promise;
  const sending = store.subscribeMessage();
  assert.deepEqual(calls, ['authorize']);
  await sending;
  assert.deepEqual(calls, ['authorize', [id], ['firstSubscribe', true]]);
  assert.equal(prompt.messages.at(-1)[0], 'success');
  status.reject(new Error('offline'));
  settings.reject(new Error('offline'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.serverSubscribed.Status, 'accept');
  assert.equal(prompt.messages.length, 1);
});

test('subscription requires explicit permission and never registers rejected or missing templates', async () => {
  for (const decision of ['reject', 'ban', undefined]) {
    const { store, taro, calls, id, prompt } = fixture();
    taro.requestSubscribeMessage = async () => ({ [id]: decision });
    await store.subscribeMessage();
    assert.deepEqual(calls, []);
    assert.equal(prompt.messages.at(-1)[0], 'text');
  }
  const { store, taro, id } = fixture();
  await store.getSeverSubscribe();
  assert.equal(store.isSubscribe, false);
  for (const [mainSwitch, state, expected] of [[true, undefined, false], [false, 'accept', false], [true, 'reject', false], [true, 'accept', true]]) {
    taro.getSetting = async () => ({ subscriptionsSetting: { mainSwitch, itemSettings: { [id]: state } } });
    await store.getSetting();
    assert.equal(store.isSubscribe, expected);
  }
});

test('cancelling keeps the confirmed state if an older refresh arrives late or the new refresh fails', async () => {
  const { store, api, id, prompt } = fixture();
  const old = deferred();
  api.MessageSubscriptionList = () => old.promise;
  const pending = store.getSeverSubscribe();
  api.MessageSubscriptionList = async () => { throw new Error('offline'); };
  await store.cancelSubscribe();
  old.resolve({ data: [{ TemplateID: id, Status: 'accept', MessageSent: false }] });
  await pending;
  assert.equal(store.serverSubscribed.Status, 'reject');
  assert.equal(prompt.messages.at(-1)[0], 'success');
});

test('auto-renewal reports accepted registration while a background status refresh is pending', async () => {
  const { store, api, calls, id } = fixture();
  await store.getSetting();
  api.MessageSubscriptionList = async () => ({ data: [{ TemplateID: id, Status: 'accept', MessageSent: true }] });
  await store.getSeverSubscribe();
  const status = deferred();
  api.MessageSubscriptionList = () => status.promise;
  await store.autoRenew();
  assert.deepEqual(calls, ['authorize', [id]]);
  assert.equal(store.autoSubscribeNotify.visible, true);
  status.reject(new Error('offline'));
});

test('a pending subscription query does not hold up a successful WeChat login', async () => {
  const { store, api, taro } = fixture();
  const status = deferred();
  let reads = 0;
  api.MessageSubscriptionList = () => { reads++; return status.promise; };
  const { useAccountStore } = loadTS('src/stores/account.ts', {
    '@tarojs/taro': { ...taro, login: async () => ({ code: 'test' }), getStorageSync: () => false },
    '@/api': { LoginByCode: async () => {}, GetAccountInfo: async () => ({ id: 7 }) },
    './subscription': { useSubscriptionStore: () => store }, '../assets/captcha': () => {},
  }, { TARO_ENV: 'weapp' });
  const account = useAccountStore();
  await account.login();
  assert.ok(reads);
  assert.equal(account.is_login, true);
  status.reject(new Error('offline'));
});

test('a new click can request permission after an earlier disabled setting', async () => {
  const { store, taro, calls, id } = fixture();
  taro.getSetting = async () => ({ subscriptionsSetting: { mainSwitch: false } });
  await store.getSetting();
  const sending = store.subscribeMessage();
  assert.deepEqual(calls, ['authorize']);
  await sending;
  assert.deepEqual(calls[1], [id]);
});

test('a new rejection overrides cached consent and an earlier settings request', async () => {
  const { store, taro, api, id } = fixture();
  await store.getSetting();
  await store.getSeverSubscribe();
  assert.equal(store.isSubscribe, true);
  const old = deferred();
  taro.getSetting = () => old.promise;
  const reading = store.getSetting();
  let authorizations = 0;
  taro.requestSubscribeMessage = async () => { authorizations++; return { [id]: 'ban' }; };
  await store.subscribeMessage();
  old.resolve({ subscriptionsSetting: { mainSwitch: true, itemSettings: { [id]: 'accept' } } });
  await reading;
  assert.equal(store.isSubscribe, false);
  api.MessageSubscriptionList = async () => ({ data: [{ TemplateID: id, Status: 'accept', MessageSent: true }] });
  await store.getSeverSubscribe();
  await store.autoRenew();
  assert.equal(authorizations, 1);
});

test('failed authorization, registration and cancellation report failure and permit a retry', async () => {
  for (const stage of ['authorization', 'registration', 'cancellation']) {
    const { store, taro, api, prompt } = fixture();
    const [target, method] = stage === 'authorization' ? [taro, 'requestSubscribeMessage'] :
      [api, stage === 'registration' ? 'MessageSubscription' : 'MessageUnSubscription'];
    const original = target[method];
    const action = stage === 'cancellation' ? store.cancelSubscribe : store.subscribeMessage;
    if (stage === 'cancellation') await store.getSeverSubscribe();
    target[method] = async () => { throw new Error(stage); };
    await action();
    assert.equal(prompt.messages.at(-1)[0], 'fail', stage);
    assert.equal(store.serverSubscribed.Status, stage === 'cancellation' ? 'accept' : 'reject');
    target[method] = original;
    await action();
    assert.equal(prompt.messages.at(-1)[0], 'success', stage);
  }
});

test('one-time permission enables cancellation but cannot authorize renewal', async () => {
  const { store, taro, api, id, calls } = fixture();
  taro.getSetting = async () => ({ subscriptionsSetting: { mainSwitch: true } });
  let entries = [{ TemplateID: id, Status: 'accept', MessageSent: false }];
  api.MessageSubscriptionList = async () => ({ data: entries });
  await store.getSeverSubscribe();
  await store.getSetting();
  assert.equal(store.isSubscribe, false);
  await store.subscribeMessage();
  assert.equal(store.isSubscribe, true);
  const previouslyCalled = calls.length;
  entries = [{ TemplateID: id, Status: 'accept', MessageSent: true }];
  await store.getSeverSubscribe();
  await store.autoRenew();
  assert.equal(calls.length, previouslyCalled);
  assert.equal(store.isSubscribe, false);
  entries = [{ TemplateID: id, Status: 'accept', MessageSent: false }];
  await store.subscribeMessage();
  assert.equal(store.isSubscribe, true);
  entries = [];
  await store.cancelSubscribe();
  assert.equal(store.isSubscribe, false);
});

test('switching accounts invalidates outstanding permission and one-time subscriptions, including relogin', async () => {
  const { store, taro, calls } = fixture();
  let id = 7;
  taro.getSetting = async () => ({ subscriptionsSetting: { mainSwitch: true } });
  const { useAccountStore } = loadTS('src/stores/account.ts', {
    '@tarojs/taro': taro,
    '@/api': { GetAccountInfo: async () => ({ id }), bbsLogout: async () => ({ data: {} }) },
    './subscription': { useSubscriptionStore: () => store }, '../assets/captcha': () => {},
  }, { TARO_ENV: 'weapp' });
  const account = useAccountStore();
  await account.refreshInfo();
  await store.subscribeMessage();
  assert.equal(store.isSubscribe, true);
  const oldSetting = deferred(), result = deferred();
  taro.getSetting = () => oldSetting.promise;
  const staleSettings = store.getSetting();
  taro.getSetting = async () => ({ subscriptionsSetting: { mainSwitch: true } });
  taro.requestSubscribeMessage = () => result.promise;
  const previous = store.subscribeMessage();
  id = 8;
  await account.refreshInfo();
  const registrations = calls.length;
  result.resolve({ [store.serverSubscribed.TemplateID]: 'accept' });
  await previous;
  assert.equal(calls.length, registrations);
  assert.equal(store.isSubscribe, false);
  taro.requestSubscribeMessage = async () => ({ [store.serverSubscribed.TemplateID]: 'accept' });
  await store.subscribeMessage();
  oldSetting.resolve({ subscriptionsSetting: { mainSwitch: false } });
  await staleSettings;
  assert.equal(store.isSubscribe, true);
  await account.logout();
  await account.refreshInfo();
  assert.equal(store.isSubscribe, false);
});

test('a later message-page settings read restores renewal after a failed post-registration refresh', async () => {
  const { store, taro, api, calls, id } = fixture();
  const getSetting = taro.getSetting;
  await store.getSetting();
  taro.getSetting = async () => { throw new Error('offline'); };
  await store.subscribeMessage();
  api.MessageSubscriptionList = async () => ({ data: [{ TemplateID: id, Status: 'accept', MessageSent: true }] });
  await store.getSeverSubscribe();
  const before = calls.length;
  await store.autoRenew();
  assert.equal(calls.length, before);
  taro.getSetting = getSetting;
  await store.getSetting();
  await store.autoRenew();
  assert.deepEqual(calls.slice(before), ['authorize', [id]]);
});
