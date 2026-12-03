const { test } = require('node:test');
const assert = require('node:assert/strict');
const { effectScope, reactive, ref, watch } = require('vue');
const ts = require('typescript');
const { loadTS, bindings, find, evaluate, deferred, promptSpy } = require('./helpers.cjs');
const { useSending } = loadTS('src/utils/sending.ts');

function setup(t) {
  const prompt = promptSpy(), scope = effectScope();
  t.after(() => scope.stop());
  const action = scope.run(() => useSending(() => prompt.showToast('fail', '发送失败')));
  // The WeChat plugin retains only the most recently registered callback.
  let callback;
  const postCaptcha = { tryVerify: async cb => { callback = cb; }, verify: code => callback(code) };
  return { ...action, scope, prompt, postCaptcha };
}

test('reply clicks allow a cancelled captcha to be retried and consume a verified callback once', async t => {
  const ctx = setup(t), request = deferred(), calls = [];
  const file = 'src/pages/thread/send-post.vue';
  const msg = ref('正文'), chooseImgList = ref([]), props = { info: { id: 1 }, replyInfo: { isReply: true, replyId: 2 } };
  const account = { is_login: true, user_info: { id: 7 } };
  const state = { ...ctx, account, props, msg, chooseImgList, showEmojiList: ref(false),
    Taro: { eventCenter: { trigger() {} } }, CreateThreadPost: body => { calls.push(body); return request.promise; } };
  const { requestPost } = bindings(file, ['submitPost', 'requestPost'], state);
  const observer = find(file, node => ts.isCallExpression(node) && node.expression.getText() === 'watch');
  state.props.replyInfo = reactive(props.replyInfo);
  ctx.scope.run(() => evaluate(observer.getText(), { ...state, watch }));
  await requestPost();
  props.replyInfo.replyId = 3;
  await ctx.postCaptcha.verify('wrong recipient');
  assert.equal(calls.length, 0);
  await requestPost();  // 用户关闭验证码后可以重试。
  await requestPost();
  const pending = ctx.postCaptcha.verify('valid');
  await ctx.postCaptcha.verify('duplicate');
  await requestPost();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].quote_post_id, 3);
  assert.equal(ctx.sending.value, true);
  request.reject(new Error('offline'));
  await pending;
  assert.equal(ctx.sending.value, false);
  assert.equal(msg.value, '正文');
  await ctx.postCaptcha.verify('late duplicate');
  assert.equal(calls.length, 1);
  await requestPost();
  ctx.scope.stop();
  await ctx.postCaptcha.verify('unmounted');
  assert.equal(calls.length, 1);
});

test('publishing holds the button through the network request and allows retry after rejection', async t => {
  const ctx = setup(t), request = deferred();
  let calls = 0;
  const postingContent = ref('正文');
  const { submitPosting } = bindings('src/pages/posting/posting.vue', ['submitPosting'], {
    ...ctx, postingTitle: ref('标题'), postingContent, imgFileList: ref([]),
    account: { user_info: { id: 7 } }, selectedForum: ref({ id: 2 }), selectedThemeType: ref({ id: 3 }),
    PostingThread: () => { calls++; return request.promise; },
  });
  await submitPosting();
  const pending = ctx.postCaptcha.verify('verified');
  await submitPosting();
  await ctx.postCaptcha.verify('duplicate');
  assert.equal(calls, 1);
  request.reject(new Error('offline'));
  await pending;
  assert.equal(ctx.sending.value, false);
  assert.equal(postingContent.value, '正文');
  await submitPosting();
  await ctx.postCaptcha.verify('verified again');
  assert.equal(calls, 2);
});

test('private messages share a button lock until text or image sending finishes', async t => {
  const ctx = setup(t), request = deferred(), picking = deferred();
  const message = ref('私信');
  let sent = 0, picked = 0;
  const { sendMessage, sendImg } = bindings('src/pages/dialog/dialog.vue', ['sendMessage', 'sendImg'], {
    ...ctx, message, receiveUserId: ref(8), SendLetter: () => { sent++; return request.promise; },
    Taro: { chooseImage: () => { picked++; return picking.promise; } },
  });
  const text = sendMessage();
  await sendMessage(); await sendImg();
  assert.deepEqual([sent, picked], [1, 0]);
  request.reject(new Error('offline'));
  await text;
  assert.equal(message.value, '私信');
  assert.equal(ctx.sending.value, false);
  const image = sendImg();
  await sendMessage(); await sendImg();
  assert.deepEqual([sent, picked], [1, 1]);
  picking.reject({ errMsg: 'chooseImage:fail cancel' });
  await image;
  assert.equal(ctx.sending.value, false);
  assert.equal(ctx.prompt.messages.length, 1);
});

test('an upload keeps its original recipient when another reply is selected', async t => {
  const ctx = setup(t), upload = deferred(), calls = [];
  const replyInfo = ref({ isReply: true, replyId: 1, replyUserId: 2 });
  const props = { info: { id: 9 }, get replyInfo() { return replyInfo.value; } };
  const { sendPost } = bindings('src/pages/thread/thread.vue', ['sendPost'], {
    replyInfo, threadPosts: ref(), cancelReply: () => { replyInfo.value = { isReply: false }; },
  });
  const { requestPost } = bindings('src/pages/thread/send-post.vue', ['submitPost', 'requestPost'], {
    ...ctx, account: { is_login: true }, props, msg: ref('附件'), chooseImgList: ref(['a.png']),
    apiServer: '', Taro: { uploadFile: () => upload.promise,
      getStorageSync: () => JSON.stringify({ 'taro.com': { '/': { bbs: { value: 'session' } } } }) },
    CreateThreadPost: async body => calls.push(body), showEmojiList: ref(false), emit: (_, id) => sendPost(id),
  });
  await requestPost();
  const pending = ctx.postCaptcha.verify('verified');
  replyInfo.value = { isReply: true, replyId: 3, replyUserId: 4 };
  upload.resolve({ statusCode: 200, data: '{"data":["/a.png"]}' });
  await pending;
  assert.equal(calls[0].quote_post_id, 1);
  assert.equal(calls[0].quote_user_id, 2);
  assert.equal(replyInfo.value.replyId, 3);
});

function captchaStore(platform, taro, sdk) {
  const { createPinia, setActivePinia } = require('pinia');
  setActivePinia(createPinia());
  const { useAccountStore } = loadTS('src/stores/account.ts', {
    '@tarojs/taro': { getStorageSync() {}, ...taro },
    '@/api': { GetAccountInfo: async () => ({ id: 7 }) },
    './subscription': { useSubscriptionStore: () => ({}) },
    '../assets/captcha': sdk,
  }, { TARO_ENV: platform });
  return useAccountStore().useSmartCaptcha();
}

test('two H5 clicks share one dialog; close and terminal errors unlock the next attempt', async t => {
  const ctx = setup(t), dialogs = [], tokens = [];
  const captcha = captchaStore('h5', {}, (options, ready, fail) => { dialogs.push({ options, ready, fail }); });
  const saved = global.document;
  global.document = { body: {} };
  t.after(() => { if (saved === undefined) delete global.document; else global.document = saved; });
  const click = () => ctx.verifyAndSend(captcha.tryVerify, async code => { tokens.push(code); });

  await Promise.all([click(), click()]);
  assert.equal(dialogs.length, 1);
  assert.equal(ctx.verifying.value, true);
  dialogs[0].options.onVerify(new Error('wrong answer'));
  await click();
  assert.equal(dialogs.length, 1);
  dialogs[0].options.onVerify(null, { validate: 'first' });
  assert.deepEqual(tokens, ['first']);
  await Promise.resolve();
  await click();
  dialogs[1].options.onClose();
  assert.equal(ctx.verifying.value, false);
  await click();
  dialogs[1].options.onVerify(null, { validate: 'closed' });
  assert.equal(ctx.verifying.value, true);
  dialogs[2].fail(new Error('SDK unavailable'));
  assert.equal(ctx.verifying.value, false);
  await click();
  dialogs[3].ready({ verify() { throw new Error('cannot open'); } });
  assert.equal(ctx.verifying.value, false);
  assert.equal(ctx.prompt.messages.length, 2);
  assert.deepEqual(tokens, ['first']);
});

test('WeChat recoverable verify errors keep the dialog; close, reset failure and plugin error permit retry', async t => {
  const ctx = setup(t), tokens = [];
  let opens = 0, resetFails = false;
  const plugin = { verify() { opens++; }, reset() { if (resetFails) throw new Error('unmounted'); } };
  const captcha = captchaStore('weapp', { getCurrentInstance: () => ({ page: { selectComponent: () => plugin } }) }, () => {});
  const click = () => ctx.verifyAndSend(captcha.tryVerify, async code => { tokens.push(code); });
  await Promise.all([click(), click()]);
  captcha.verify({ detail: ['wrong answer', ''] });
  await click();
  assert.equal(opens, 1);
  captcha.verify({ detail: ['', 'valid'] });
  assert.deepEqual(tokens, ['valid']);
  await Promise.resolve();
  await click();
  captcha.close();
  assert.equal(ctx.verifying.value, false);
  await click();
  resetFails = true;
  captcha.verify({ detail: ['', 'invalidated'] });
  assert.equal(ctx.verifying.value, false);
  await click();
  captcha.error({ detail: 'configuration failed' });
  await click();
  assert.equal(opens, 5);
  assert.equal(ctx.prompt.messages.length, 2);
  assert.deepEqual(tokens, ['valid']);
});
