const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const { ref, watchEffect, effectScope, nextTick } = require('vue');
const { bindings, find, evaluate, deferred, loadTS } = require('./helpers.cjs');
const { usePagedList } = loadTS('src/utils/pagination.ts');

const page = 'src/pages/thread/thread.vue';
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick(); };

test('reply pages and polling ignore stale responses across refresh, navigation and hiding', async t => {
  const scope = effectScope();
  t.after(() => scope.stop());
  const requests = [], timers = new Set();
  const state = {
    usePagedList, watchEffect, pagination: ref({ page: 1, limit: 10 }), threadID: ref(1),
    postRefresh: ref(0), postLoading: ref(false), hidden: ref(false), threadClosed: ref(false),
    intervalRefreshPost: ref(false), interval: ref(),
    ThreadPostList: (id, options) => { const d = deferred(); requests.push({ ...d, ...options }); return d.promise; },
    setInterval: callback => { timers.add(callback); return callback; },
    clearInterval: callback => timers.delete(callback),
  };
  const { threadPosts } = scope.run(() => bindings(page, ['threadPosts'], state));
  const watcher = find(page, node => ts.isCallExpression(node) && node.expression.getText() === 'watchEffect');
  scope.run(() => evaluate('let polling = false;\n' + watcher.getText(), { ...state, threadPosts }));
  const data = (pageNumber, count) => ({ data: [{ pageNumber, is_up: false }], total_count: count });
  const settle = async (index, pageNumber, count) => {
    requests[index].resolve({ data: data(pageNumber, count) });
    await flush();
  };
  const poll = () => { assert.equal(timers.size, 1); return [...timers][0](); };

  state.pagination.value.page = 2;
  await flush();
  await settle(1, 2, 15);
  await settle(0, 1, 15);
  assert.equal(threadPosts.value.data[0].pageNumber, 2);
  let liked;
  scope.run(() => watchEffect(() => { liked = threadPosts.value.data[0].is_up; }));
  threadPosts.value.data[0].is_up = true;
  await flush();
  assert.equal(liked, true);

  poll();
  await settle(2, 2, 16);
  assert.equal(threadPosts.value.total_count, 16);
  poll();
  state.hidden.value = true;
  await flush();
  assert.equal(timers.size, 0);
  state.hidden.value = false;
  await flush();
  poll();
  assert.equal(requests.length, 4);
  await settle(3, 2, 17);
  assert.equal(threadPosts.value.total_count, 16);

  poll();
  state.postRefresh.value++;
  await flush();
  assert.equal(timers.size, 0);
  await settle(5, 2, 18);
  await settle(4, 2, 17);
  assert.equal(threadPosts.value.total_count, 18);
  poll();
  state.pagination.value.page = 1;
  await flush();
  await settle(7, 1, 18);
  await settle(6, 2, 19);
  assert.equal(threadPosts.value.data[0].pageNumber, 1);
  assert.equal(timers.size, 0);
});

test('reply tags reuse pending and cached lookups and retry individual failures', async t => {
  const { watch } = require('vue');
  const scope = effectScope();
  t.after(() => scope.stop());
  const threadPosts = ref(), replyUserTags = ref([]), requests = [];
  const watcher = find(page, node => ts.isCallExpression(node) && node.expression.getText() === 'watch' &&
    node.arguments[0].getText() === 'threadPosts' && node.getText().includes('GetUserTag'));
  scope.run(() => evaluate(watcher.getText(), {
    watch, threadPosts, replyUserTags, pendingTagUsers: new Set(), console: { warn() {} },
    GetUserTag: id => { const d = deferred(); requests.push({ id, ...d }); return d.promise; },
  }));
  const posts = () => ({ data: [{ user: { id: 7 } }, { user: { id: 8 } }, { user: { id: 7 } }] });
  threadPosts.value = posts();
  await flush();
  threadPosts.value = posts();
  await flush();
  assert.deepEqual(requests.map(r => r.id), [7, 8]);
  requests[0].resolve({ data: [{ lang: 'zh_CN', name: '标签' }] });
  requests[1].reject(new Error('unavailable'));
  await flush();
  threadPosts.value = posts();
  await flush();
  assert.deepEqual(requests.map(r => r.id), [7, 8, 8]);
  assert.equal(replyUserTags.value[0].tags[0].name, '标签');
});

test('a successful page retry does not try to scroll back to the initial reply', async t => {
  const { watch } = require('vue');
  const scope = effectScope();
  t.after(() => scope.stop());
  const threadPosts = ref(), pagination = ref({ page: 1 });
  const timers = [], selectors = [], scrolls = [];
  const Taro = {
    nextTick: fn => fn(),
    createSelectorQuery: () => ({
      select(selector) { selectors.push(selector); return this; },
      boundingClientRect() { return this; },
      exec(fn) { fn([null]); },
    }),
    pageScrollTo: options => scrolls.push(options),
  };
  const watcher = find(page, node => ts.isCallExpression(node) && node.expression.getText() === 'watch' &&
    node.arguments[0].getText() === 'threadPosts' && node.getText().includes('pageScrollTo'));
  scope.run(() => evaluate('let firstReplyPage = true;\n' + watcher.getText(), {
    Taro, threadPosts, watch, pagination, postId: ref(42), hidden: ref(false),
    setTimeout: fn => timers.push(fn), intervalRefreshPost: ref(false),
    sendPostScroll: ref(false), scrollToPostDivider: ref(true),
  }));
  threadPosts.value = { data: [{ id: 42 }] };
  await flush();
  timers.shift()();
  assert.deepEqual(selectors, ['.post-id-42']);
  assert.equal(scrolls.length, 0);
  pagination.value.page = 2;
  threadPosts.value = undefined;
  await flush();
  threadPosts.value = { data: [{ id: 72 }] };
  await flush();
  assert.equal(timers.length, 0);
  assert.equal(scrolls.length, 1);
  assert.equal(scrolls[0].selector, '.post-divider');
});
