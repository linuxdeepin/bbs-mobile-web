const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ref } = require('vue');
const ts = require('typescript');
const { bindings, find, evaluate, loadTS, deferred, promptSpy } = require('./helpers.cjs');

function uploadFixture() {
  const pending = deferred(), files = [];
  const Taro = {
    getStorageSync: () => '{"taro.com":{"/":{"bbs":{"value":"test-session"}}}}',
    uploadFile(options) { files.push(options.filePath); return pending.promise; },
    navigateTo() {},
  };
  let verify;
  const postCaptcha = { captchaID: 'test', tryVerify(cb) { verify = cb; } };
  return { Taro, files, postCaptcha, verify: () => verify('code'),
    finishUpload: () => pending.resolve({ statusCode: 200, data: '{"data":["/old.png"]}' }) };
}

test('thread publication uses the content and attachments present at the click, including through async upload', async () => {
  const upload = uploadFixture(), requests = [];
  const postingContent = ref('first body'), imgFileList = ref([{ url: 'old.png' }]);
  const { submitPosting } = bindings('src/pages/posting/posting.vue', ['submitPosting'], {
    ...upload, selectedForum: ref({ id: 1 }), selectedThemeType: ref({ id: 2 }), postingTitle: ref('标题'),
    postingContent, imgFileList, account: { user_info: { id: 7 } }, prompt: promptSpy(), apiServer: '',
    createMessage: (text, images) => ({ text, images: Array.from(images) }),
    PostingThread: async request => { requests.push(request); return { data: { code: 0, data: { id: 10 } } }; },
  });
  await submitPosting();
  postingContent.value = 'edited during verification';
  const sending = upload.verify();
  postingContent.value = 'edited during upload';
  imgFileList.value.push({ url: 'later.png' });
  upload.finishUpload();
  await sending;
  assert.deepEqual(upload.files, ['old.png']);
  assert.deepEqual(requests[0].message, { text: 'first body', images: ['/old.png'] });
});

test('an image-only reply can finish after the editor has reopened without clearing a new draft', async () => {
  const upload = uploadFixture(), pending = deferred(), posted = deferred(), events = [];
  const msg = ref(''), chooseImgList = ref(['old.png']), editorVisible = ref(true), editorSession = ref(0);
  const props = { info: { id: 1, forum_id: 2, user_id: 3 }, replyInfo: { isReply: true, replyId: 10, replyUserId: 7 } };
  const { requestPost } = bindings('src/pages/thread/send-post.vue', ['snapshot', 'submitPost', 'requestPost'], {
    ...upload, props, msg, chooseImgList, editorVisible, editorSession, showEmojiList: ref(true),
    account: { is_login: true, user_info: { id: 3 } }, prompt: promptSpy(), apiServer: '',
    createMessage: (text, images) => ({ text, images: Array.from(images) }),
    CreateThreadPost: body => { posted.resolve(body); return pending.promise; }, emit: name => events.push(name),
  });
  requestPost();
  const sending = upload.verify();
  chooseImgList.value.push('next.png');
  props.replyInfo = { isReply: true, replyId: 12, replyUserId: 8 };
  upload.finishUpload();
  const body = await posted.promise;
  assert.deepEqual(upload.files, ['old.png']);
  assert.equal(body.quote_post_id, 10);
  assert.deepEqual(body.message, { text: '', images: ['/old.png'] });
  editorSession.value++;
  chooseImgList.value = ['next.png'];
  pending.resolve();
  await sending;
  assert.equal(editorVisible.value, true);
  assert.deepEqual(chooseImgList.value, ['next.png']);
  assert.deepEqual(events, ['sent']);
});

test('WeChat toolbar reads a focused native selection on touch and restores both ends', async () => {
  const file = 'src/widgets/markdown-editor.vue';
  const functions = ['readMiniSelection', 'captureSelection', 'applyTool'].map(name =>
    find(file, node => ts.isFunctionDeclaration(node) && node.name?.getText() === name).getText());
  const nativeSelection = deferred(), selectionStart = ref(-1), selectionEnd = ref(-1);
  const props = { modelValue: '甲乙丙丁', maxLength: 1000 };
  let focusedDuringTouch = true, reads = 0;
  const { insertMarkdown } = loadTS('src/utils/markdown-edit.ts');
  const { captureSelection, applyTool } = evaluate(
    'let touchedSelection; let start = 0, end = 0;\n' + functions.join('\n') + '\n;({ captureSelection, applyTool })',
    { props, selectionStart, selectionEnd, insertMarkdown, process: { env: { TARO_ENV: 'weapp' } },
      Taro: { getSelectedTextRange() { assert.ok(focusedDuringTouch); reads++; return nativeSelection.promise; } },
      focused: ref(true), preview: ref(false), nextTick: async () => {},
      emit: (_, value) => { props.modelValue = value; } },
  );
  captureSelection();
  focusedDuringTouch = false;
  const applied = applyTool({ before: '**', after: '**', placeholder: '文字' });
  nativeSelection.resolve({ start: 1, end: 3 });
  await applied;
  assert.equal(reads, 1);
  assert.equal(props.modelValue, '甲**乙丙**丁');
  assert.deepEqual([selectionStart.value, selectionEnd.value], [3, 5]);
});
