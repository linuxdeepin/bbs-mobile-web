const { test } = require('node:test');
const assert = require('node:assert/strict');
const { effectScope, ref, watchEffect, nextTick } = require('vue');
const { bindings, deferred, loadTS } = require('./helpers.cjs');
const { usePagedList } = loadTS('src/utils/pagination.ts');

const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick(); };

for (const [page, name, api, trigger, loading, response, item] of [
  ['index', 'threadIndexResponse', 'IndexThread', 'threadIndexRefresh', 'isLoading',
    value => ({ ThreadIndex: [{ views_cnt: value }], total_count: 20 }), data => data.ThreadIndex[0]],
  ['module-detail', 'forumInfo', 'ForumById', 'forumInfoRefresh', 'loading',
    value => ({ data: { thread: [{ views_cnt: value }], user_list: [] } }), data => data.data.thread[0]],
  ['favorite', 'myFavoriteData', 'GetMyFavorite', 'favoriteRefresh', 'loading',
    value => ({ data: [{ id: value }], total_count: 20 }), data => data.data[0]],
]) {
  test(page + ' keeps the current page when an earlier request finishes late', async t => {
    const requests = [], pagination = ref({ page: 1, limit: 10 }), busy = ref(false);
    const scope = effectScope();
    t.after(() => scope.stop());
    const result = scope.run(() => bindings('src/pages/' + page + '/' + page + '.vue', [name], {
      usePagedList, pagination, [trigger]: ref(0), [loading]: busy, forumId: ref(17),
      [api]: () => { const d = deferred(); requests.push(d); return d.promise; },
    })[name]);
    pagination.value.page = 2;
    await flush();
    requests[1].resolve({ data: response(2) });
    await flush();
    requests[0].resolve({ data: response(1) });
    await flush();
    assert.deepEqual(item(result.value), item(response(2)));
    assert.equal(busy.value, false);
    if (page !== 'favorite') {
      let displayed;
      scope.run(() => watchEffect(() => { displayed = item(result.value).views_cnt; }));
      item(result.value).views_cnt++;
      await flush();
      assert.equal(displayed, 3);
    }
  });
}

test('a failed page can be retried and an obsolete failure cannot erase the retry', async t => {
  const scope = effectScope();
  t.after(() => scope.stop());
  const page = ref(1), refresh = ref(0), loading = ref(false), requests = [];
  const list = scope.run(() => usePagedList(() => {
    refresh.value;
    const request = deferred();
    requests.push({ page: page.value, ...request });
    return request.promise;
  }, loading));
  requests[0].resolve(['第一页']);
  await flush();
  page.value = 2;
  await flush();
  requests[1].reject(new Error('failed page'));
  await flush();
  assert.equal(list.value, undefined);
  assert.equal(loading.value, false);
  refresh.value++;
  await flush();
  refresh.value++;
  await flush();
  requests[3].resolve(['第二页']);
  await flush();
  requests[2].reject(new Error('obsolete failure'));
  await flush();
  assert.deepEqual(list.value, ['第二页']);
});
