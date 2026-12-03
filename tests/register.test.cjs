const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ref } = require('vue');
const { createPinia, setActivePinia } = require('pinia');
const { bindings, loadTS, promptSpy } = require('./helpers.cjs');

function accountStore(login = async () => ({ code: 'test' }), apiOverrides = {}) {
  setActivePinia(createPinia());
  const Taro = {
    login,
    switchTab() {},
    navigateTo() {},
    getStorageSync() {},
    setStorageSync() {},
  };
  const api = { GetAccountInfo: async () => ({ id: 7 }), LoginByCode: async () => {}, ...apiOverrides };
  const { useAccountStore } = loadTS('src/stores/account.ts', {
    '@tarojs/taro': Taro, '@/api': api, '../assets/captcha': () => {},
    './subscription': { useSubscriptionStore: () => ({ getSeverSubscribe: async () => {} }) },
  }, { TARO_ENV: 'weapp' });
  return useAccountStore();
}

test('registration stays successful when auto login fails after account creation', async () => {
  let loginCalls = 0;
  let registerCalls = 0;
  const store = accountStore(async () => {
    loginCalls++;
    if (loginCalls === 2) throw new Error('微信未授权');
    return { code: 'test' };
  }, {
    GetAccountInfo: async () => { throw "no login"; },
    Register: async () => { registerCalls++; },
  });
  const originalError = console.error;
  console.error = () => {};
  try {
    const result = await store.register('captcha', 'code', '13800000000', '123456');
    assert.equal(registerCalls, 1);
    assert.deepEqual(result, { loggedIn: false });
  } finally {
    console.error = originalError;
  }
});

test('register page tells the user registration succeeded when auto login fails', async () => {
  const prompt = promptSpy();
  const methods = bindings('src/pages/register/register.vue', ['register'], {
    account: { register: async () => ({ loggedIn: false }) },
    prompt, captcha: { captchaID: 'test' }, phone: ref('13800000000'), phoneCode: ref('123456'),
    phoneExists: ref(false), Taro: { navigateBack() {} }, setTimeout: () => 0,
  });
  await methods.register('test');
  assert.equal(prompt.messages.at(-1)[0], 'success');
  assert.match(prompt.messages.at(-1)[1], /注册成功/);
});
