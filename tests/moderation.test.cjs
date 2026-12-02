const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { ref, reactive, nextTick, effectScope } = require('vue');
const { computedAsync, until } = require('@vueuse/core');
const { createPinia, setActivePinia } = require('pinia');
const { root, bindings, loadTS, find, evaluate, promptSpy, deferred } = require('./helpers.cjs');
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick(); };

test('thread move errors retain selection and return false; only business success closes the dialog', async () => {
  for (const mode of ['network', 'business', 'success']) {
    const prompt = promptSpy();
    const selectedForum = ref({ id: 1, name: 'forum' }), selectedThemeType = ref({ id: 2, name: 'theme' });
    const { moderatorMoveDialogClosed } = bindings('src/pages/thread/thread-op.vue', ['moderatorMoveDialogClosed'], {
      selectedForum, selectedThemeType, threadInfo: ref({ id: 3 }), prompt, emit() {},
      ModeratorMoveThread: async () => {
        if (mode === 'network') throw new Error('network');
        return { data: { code: mode === 'success' ? 0 : 1 } };
      },
    });
    assert.equal(await moderatorMoveDialogClosed('ok'), mode === 'success');
    assert.equal(selectedForum.value.id, mode === 'success' ? 0 : 1);
    assert.equal(prompt.messages.at(-1)[0], mode === 'success' ? 'success' : 'warn');
  }
});

test('winnow success emits the event handled by the parent reply list', async () => {
  const events = [];
  const { moderatorWinnowDialogClosed } = bindings('src/pages/thread/post-op.vue', ['moderatorWinnowDialogClosed'], {
    threadInfo: ref({ forum_id: 1 }), winnowFormRef: ref({ validate: async () => ({ valid: true }) }),
    post: ref({ id: 2, post_user_id: 3 }), winnowForm: ref({ reason: 'test', notify: true }), postIsWinnow: ref(false),
    WinnowThreadPostByModerator: async () => ({ data: { code: 0 } }), prompt: promptSpy(),
    emit: event => events.push(event), Taro: { pageScrollTo() {} },
  });
  await moderatorWinnowDialogClosed('ok');
  const parent = fs.readFileSync(path.join(root, 'src/pages/thread/thread.vue'), 'utf8');
  assert.ok(events.includes('winnowPostsRefresh'));
  assert.match(parent, /@winnowPostsRefresh="winnowPostsRefresh\+\+"/);
});

test('an older forum response cannot replace the current theme choices', async () => {
  const requests = [], themeTypeList = ref([]), prompt = promptSpy();
  const node = find('src/pages/thread/thread-op.vue', n => ts.isCallExpression(n) && n.expression.getText() === 'watch' &&
    n.arguments[0]?.getText() === '() => selectedForum.value.id');
  const callback = evaluate(`(${node.arguments[1].getText()})`, {
    themeTypeList, prompt, GetTheme: () => { const request = deferred(); requests.push(request); return request.promise; },
  });
  let cleanup;
  const first = callback(1, 0, fn => { cleanup = fn; });
  cleanup();
  const second = callback(2, 1, () => {});
  requests[1].resolve({ data: [{ id: 2 }] });
  await second;
  requests[0].resolve({ data: [{ id: 1 }] });
  await first;
  assert.equal(themeTypeList.value[0].id, 2);
});
