const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ref } = require('vue');
const { bindings, loadTS, promptSpy, deferred } = require('./helpers.cjs');

test('H5 image uploads use a relative URL and browser credentials without reading mini program storage', async () => {
  const calls = [];
  const document = {};
  Object.defineProperty(document, '$$cookie', { get() { throw new Error('must not read mini cookies'); } });
  const { uploadImage } = loadTS('src/utils/upload.ts', {
    '@tarojs/runtime': { document }, '@tarojs/taro': {
      getStorageSync() { throw new Error('must not read storage'); },
      uploadFile: async options => { calls.push(options); return { statusCode: 200, data: '{"code":0,"data":["/a.png"]}' }; },
    },
  });
  assert.equal(await uploadImage('blob:test'), '/a.png');
  assert.equal(calls[0].url, '/api/v1/thread/file');
  assert.equal(calls[0].header.Cookie, undefined);
});

test('mini image uploads use the live HTTP-plugin cookie jar, and reject missing sessions', async () => {
  const calls = [];
  const document = { $$cookie: 'bbs=session; other=value' };
  const { uploadImage } = loadTS('src/utils/upload.ts', {
    '@tarojs/runtime': { document }, '@tarojs/taro': {
      uploadFile: async options => { calls.push(options); return { statusCode: 200, data: '{"data":["/a.png"]}' }; },
    },
  }, { TARO_ENV: 'weapp' });
  await uploadImage('/tmp/a.png');
  assert.equal(calls[0].header.Cookie, 'bbs=session; other=value');
  assert.equal(calls[0].url, 'https://bbs.example.test/api/v1/thread/file');
  for (const cookie of ['', 'theme=light', 'notbbs=x', 'bbs=; theme=light', 'bbs=""', 'other=bbs=abc']) {
    document.$$cookie = cookie;
    await assert.rejects(uploadImage('/tmp/b.png'), /登录已失效/);
  }
  assert.equal(calls.length, 1);
});

test('upload HTTP failures, invalid JSON and business failures do not become successful image messages', async () => {
  for (const response of [
    { statusCode: 403, data: '' }, { statusCode: 200, data: 'invalid' },
    { statusCode: 200, data: '{"code":1,"msg":"禁止上传"}' }, { statusCode: 200, data: '{"data":[]}' },
    { statusCode: 200, data: 'null' }, { statusCode: 200, data: 'false' },
    { statusCode: 200, data: '[]' },
  ]) {
    const { uploadImage } = loadTS('src/utils/upload.ts', {
      '@tarojs/runtime': { document: {} }, '@tarojs/taro': { uploadFile: async () => response },
    });
    await assert.rejects(uploadImage('blob:test'), error => !/Cannot read|TypeError/.test(error.message));
  }
});


test('image picker reserves remaining slots and validates every selected image', async () => {
  const images = ref(['a', 'b', 'c']);
  const prompt = promptSpy();
  let count;
  const { chooseImage } = bindings('src/pages/thread/send-post.vue', ['chooseImage'], {
    pickingImage: ref(false), chooseImgList: images, prompt, isChooseImage: ref(false), MAX_IMAGE_SIZE: 2 * 1024 * 1024,
    Taro: { chooseImage: async options => {
      count = options.count;
      return { tempFilePaths: ['d', 'e'], tempFiles: [{ size: 1 }, { size: 3 * 1024 * 1024 }] };
    } },
  });
  await chooseImage();
  assert.equal(count, 2);
  assert.deepEqual(images.value, ['a', 'b', 'c']);
  assert.match(prompt.messages.at(-1)[1], /每张图片不能超过/);
});

test('a platform without the plugin cookie jar can use its native upload session', async () => {
  const { uploadImage } = loadTS('src/utils/upload.ts', {
    '@tarojs/runtime': {}, '@tarojs/taro': { uploadFile: async options => {
      assert.equal(options.header.Cookie, undefined);
      assert.equal(options.url, 'https://bbs.example.test/api/v1/thread/file');
      return { statusCode: 200, data: '{"data":["/a.png"]}' };
    } },
  }, { TARO_ENV: 'alipay' });
  assert.equal(await uploadImage('a.png'), '/a.png');
});

test('a second tap does not open another picker before the first one finishes', async () => {
  const pending = deferred(), counts = [], images = ref(['a']);
  const { chooseImage } = bindings('src/pages/thread/send-post.vue', ['chooseImage'], {
    pickingImage: ref(false), chooseImgList: images, isChooseImage: ref(false), prompt: promptSpy(),
    MAX_IMAGE_SIZE: 2097152, Taro: { chooseImage: ({ count }) => { counts.push(count); return pending.promise; } },
  });
  const first = chooseImage();
  await chooseImage();
  assert.deepEqual(counts, [4]);
  pending.resolve({ tempFiles: [{ size: 32 }], tempFilePaths: ['b'] });
  await first;
  await chooseImage();
  assert.deepEqual(counts, [4, 3]);
  assert.deepEqual(Array.from(images.value), ['a', 'b']);
});

for (const [page, method] of [
  ['posting/posting', 'submitPosting'], ['thread/send-post', 'submitPost'], ['dialog/dialog', 'sendImg'],
]) {
  test(page + ' stops before sending when its image upload fails', async () => {
    let sent = 0, uploads = 0, pending;
    const prompt = promptSpy();
    const send = () => { sent++; throw new Error('unexpected send'); };
    const uploadImage = async () => { uploads++; throw new Error('upload failed'); };
    const form = { account: { is_login: true, user_info: { id: 1 } }, prompt, uploadImage,
      props: { info: { id: 1, forum_id: 2, user_id: 3 }, replyInfo: { isReply: false } },
      msg: ref('正文'), chooseImgList: ref(['a.png']), selectedForum: ref({ id: 2 }),
      selectedThemeType: ref({ id: 3 }), postingTitle: ref('帖子标题'), postingContent: ref('正文'),
      imgFileList: ref([{ url: 'a.png' }]), receiveUserId: ref(2), MAX_IMAGE_SIZE: 2097152,
      postCaptcha: { captchaID: 'id', tryVerify(fn) { pending = fn('code'); } },
      Taro: { chooseImage({ success }) {
        pending = success({ tempFilePaths: ['a.png'], tempFiles: [{ size: 32 }] });
      } },
      CreateThreadPost: send, PostingThread: send, SendLetter: send,
    };
    const handlers = bindings('src/pages/' + page + '.vue', [method], form);
    await handlers[method]('code');
    await pending;
    assert.equal(uploads, 1);
    assert.equal(sent, 0);
    assert.deepEqual(prompt.messages.at(-1), ['fail', 'upload failed']);
  });
}
