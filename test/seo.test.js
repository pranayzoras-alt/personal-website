// node build.js && node --test test/seo.test.js
// Exercise the generated routing table over loopback, not Vercel's edge network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { pages, escapeHtml } = require('../js/app.js');
const { routes } = require('../.vercel/output/config.json');
const root = path.resolve(__dirname, '../.vercel/output/static');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const site = JSON.parse(source.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]).url;

function serve(req, res) {
  const pathname = req.url.split('?')[0];
  for (const rule of routes) {
    let file = pathname;
    if (rule.handle !== 'filesystem') {
      const pattern = new RegExp(rule.src, rule.caseSensitive ? '' : 'i');
      if (!pattern.test(pathname)) continue;
      if (rule.headers?.Location) {
        res.writeHead(rule.status, {Location: pathname.replace(pattern, rule.headers.Location)});
        return res.end();
      }
      file = rule.dest;
    }
    const target = path.resolve(root, '.' + decodeURIComponent(file));
    if (!target.startsWith(root + path.sep) || !fs.statSync(target, {throwIfNoEntry:false})?.isFile()) continue;
    const types = {'.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css',
      '.xml':'application/xml', '.jpg':'image/jpeg'};
    res.writeHead(rule.status || 200, {'Content-Type':types[path.extname(target)] || 'application/octet-stream'});
    return res.end(fs.readFileSync(target));
  }
  res.writeHead(500).end();
}

module.exports = serve;
if (require.main === module) test('static documents, link targets, sitemap and HTTP routes', async t => {
  const server = http.createServer(serve);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const get = async (route, status = 200) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + route, {redirect:'manual'});
    assert.equal(response.status, status, route);
    return response;
  };
  const xml = await (await get('/sitemap.xml')).text();
  const urls = Array.from(xml.matchAll(/<loc>(.*?)<\/loc>/g), m => m[1]);
  const expected = [...pages.values()].filter(p => p.listed).map(p => new URL(p.path, site).href);
  assert.deepEqual(urls, expected);
  assert.equal(new Set(urls).size, urls.length);
  assert(!xml.includes('<lastmod>'));
  const internal = new Set();
  let chapters = 0;
  for (const page of pages.values()) {
    const html = await (await get(page.path)).text();
    const canonical = new URL(page.path, site).href;
    assert.deepEqual(html.match(/<link rel="canonical".*?>/g), [`<link rel="canonical" href="${canonical}">`]);
    assert(html.includes('<title>' + escapeHtml(page.title) + '</title>'));
    assert(html.includes('<main id="app" data-page="' + page.path + '">' + page.html() + '</main>'), page.path);
    assert.equal(html.match(/<meta name="robots" content="noindex, follow">/g)?.length, 1);
    assert.equal(html.match(/name="google-site-verification"/g)?.length, 1);
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
    assert.equal(ld['@context'], 'https://schema.org');
    assert.equal(ld['@type'], 'Organization');
    assert.equal(ld.url, site);
    if (page.book && page.listed) {
      const count = page.book.chapters.length;
      assert.equal(html.match(/class="chapter-summary"/g).length, count);
      chapters += count;
      const old = '/' + page.book.slug;
      assert.equal((await get(old, 308)).headers.get('location'), page.path);
      assert.equal((await get(old + '/chapter-' + count, 308)).headers.get('location'), page.path + '#chapter-' + count);
      await get(page.path + '/chapter-' + (count + 1), 404);
    }
    for (const [,link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const target = new URL(link, site);
      if (target.origin !== new URL(site).origin) continue;
      internal.add(target.pathname);
      if (target.hash) {
        assert.equal(target.pathname, page.path);
        assert(html.includes('id="' + target.hash.slice(1) + '"'), link);
      }
    }
  }
  for (const url of internal) await get(url);
  for (const route of ['/unknown-test-page','/bad/nested/path','/category/Missing','/the-secret-summary/nothing','/404.html']) {
    const html = await (await get(route, 404)).text();
    assert(html.includes('We couldn’t find that page.') && html.includes('noindex, follow'));
    assert(!html.includes('rel="canonical"'));
  }
  assert.equal(await (await get('/google1152b38519d74575.html')).text(), fs.readFileSync('google1152b38519d74575.html','utf8'));
  t.diagnostic(`${pages.size} pages, ${chapters} chapters, ${urls.length} sitemap entries, ${internal.size} internal paths`);
});
