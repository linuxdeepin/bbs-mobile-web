const { test, expect } = require('@playwright/test');

const user = {
  id: 7, nickname: '测试用户', username: 'tester', avatar: '/assets/account.png',
  state: 0, allow_speak: true, group_name: '普通用户', group_id: 1,
  levels: { level_icon: '/assets/account.png' }, threads_cnt: 1, posts_cnt: 1,
};
const legacyBody = '<div data-editer_version="v2"><h2>正文表格</h2><p>表格前的内容</p>' +
  '<table><thead><tr><th>第一列</th><th>第二列</th><th>第三列</th><th>第四列</th><th>第五列</th></tr></thead>' +
  '<tbody><tr><td>单元格一</td><td>单元格二</td><td>单元格三</td><td>单元格四</td><td>最后一列</td></tr></tbody></table>' +
  '<p>表格后的内容</p><pre><code>const answer = 42;</code></pre></div>';
const thread = {
  id: 1, forum_id: 2, user_id: 7, subject: 'Markdown 回归测试', type: { name: '测试' }, user,
  post: { id: 1, user, message: legacyBody }, attrs: [], isclosed: 0, is_poll: 0,
  created_at: '2026-11-13T10:00:00Z', like_cnt: 0, favourite_cnt: 0,
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('forceLogoutFlag', JSON.stringify({ data: false }));
  });
  // No external request, login, captcha or write reaches the production service.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.host !== '127.0.0.1:4201') return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    let body;
    switch (url.pathname) {
      case '/api/v1/login/is_login': body = user; break;
      case '/api/v1/thread/info': body = { code: 0, data: thread }; break;
      case '/api/v1/user/info': body = user; break;
      case '/api/v2/public/user/tags': body = []; break;
      case '/api/v1/thread/user/list': body = { code: 0, data: [] }; break;
      case '/api/v1/post/top/list': body = { code: 0, data: [] }; break;
      case '/api/v1/thread/post/list': body = { code: 0, data: [], total_count: 0, total_limit: 10, total_offset: 0 }; break;
      case '/api/v1/user/msg/count': body = { code: 0, data: { at_msg_count: 0, letter_msg_count: 0, post_msg_count: 0, sys_msg_count: 0, thread_msg_count: 0 } }; break;
      case '/api/v1/forum': body = []; break;
      case '/api/v2/public/config/carousel': body = { value: '{"cards":[]}' }; break;
      case '/api/v2/public/config/weixin_share': body = { value: '{"title_max_length":40,"title_suffix":"论坛","default_img":""}' }; break;
      default: return route.fulfill({ status: 404, json: { msg: `Unmocked API: ${url.pathname}` } });
    }
    return route.fulfill({ json: body });
  });
});

test('legacy body tables retain rows and scroll inside a mobile viewport', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/pages/thread/thread?id=1');
  const content = page.locator('.thread-message');
  await expect(content.getByText('表格前的内容')).toBeVisible();
  await expect(content.getByText('表格后的内容')).toBeVisible();
  await expect(content.locator('table tr')).toHaveCount(2);
  await expect(content.locator('table td')).toHaveCount(5);
  await expect(content.locator('pre code')).toHaveText('const answer = 42;');
  const scroll = content.locator('.markdown-table-scroll');
  const measurements = await scroll.evaluate(element => {
    const viewport = [element, ...element.querySelectorAll('*')].find(candidate =>
      candidate.scrollWidth > candidate.clientWidth && ['auto', 'scroll'].includes(getComputedStyle(candidate).overflowX));
    if (!viewport) throw new Error('The wide table needs an actual horizontal scrolling viewport');
    const before = element.querySelector('td:last-child').getBoundingClientRect().left;
    viewport.scrollLeft = viewport.scrollWidth;
    return { outer: element.getBoundingClientRect().width, table: element.querySelector('table').getBoundingClientRect().width,
      page: document.documentElement.scrollWidth, screen: window.innerWidth,
      movement: before - element.querySelector('td:last-child').getBoundingClientRect().left };
  });
  expect(measurements.table).toBeGreaterThan(measurements.outer);
  expect(measurements.movement).toBeGreaterThan(0);
  expect(measurements.page).toBeLessThanOrEqual(measurements.screen + 1);
  expect(errors).toEqual([]);
});

test('entity-encoded announcements retain Chinese, emoji and escaped code in H5', async ({ page }) => {
  const message = '<div><p>&#x4eb2;&#x7231;&#x7684; deepin &#x793e;&#x533a;&#x4f19;&#x4f34;&#x4eec;&#xff1a;</p>' +
    '<h2>&#x1f680; deepin 25.3.0 &#x6b63;&#x5f0f;&#x7248;</h2>' +
    '<pre><code>sudo apt update &amp;&amp; sudo apt dist-upgrade\n&lt;script&gt;alert(1)&lt;/script&gt;</code></pre></div>';
  await page.route(/\/api\/v1\/thread\/info(?:\?|$)/, route => route.fulfill({
    json: { code: 0, data: { ...thread, post: { ...thread.post, message } } },
  }));
  await page.goto('/pages/thread/thread?id=1');
  const content = page.locator('.thread-message');
  await expect(content.getByText('亲爱的 deepin 社区伙伴们：', { exact: true })).toBeVisible();
  await expect(content.locator('h2')).toHaveText('🚀 deepin 25.3.0 正式版');
  await expect(content.locator('pre code')).toHaveText('sudo apt update && sudo apt dist-upgrade\n<script>alert(1)</script>');
  await expect(content.locator('script')).toHaveCount(0);
});

test('a localized forum link opens the reply on its mobile page', async ({ page }) => {
  const message = '<p><a href="https://bbs.deepin.org.cn/zh/post/291797?id=291797&amp;limit=20&amp;offset=0&amp;postId=1818612">查看原帖</a></p>';
  await page.route(/\/api\/v1\/thread\/info(?:\?|$)/, route => route.fulfill({
    json: { code: 0, data: { ...thread, post: { ...thread.post, message } } },
  }));
  await page.route(/\/api\/v1\/user\/post\/offset\?/, route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('id')).toBe('1818612');
    expect(params.get('page_size')).toBe('10');
    return route.fulfill({ json: { code: 0, offset: 2 } });
  });
  await page.goto('/pages/thread/thread?id=1');
  await page.locator('.thread-message').getByText('查看原帖').click();
  await expect(page).toHaveURL(/\/pages\/thread\/thread\?id=291797&postId=1818612&offset=2$/);
});
