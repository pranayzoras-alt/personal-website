// Run with Node.js 20+ from the project root. No packages or browser required.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pages, missing, categoryLinks, escapeHtml } = require('./js/app.js');

const output = path.join(__dirname, '.vercel', 'output');
const root = path.join(output, 'static');
const template = fs.readFileSync('index.html', 'utf8')
  .replace(/<script>if\(location\.protocol.*?<\/script>/, '<base href="/">')
  .replace('<div class="drop-menu" id="category-menu"></div>',
    () => `<div class="drop-menu" id="category-menu">${categoryLinks()}</div>`);

// Organization.url in index.html is the sole primary-domain setting.
const organization = JSON.parse(template.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
const site = new URL(organization.url);
assert.equal(site.protocol, 'https:');
assert.equal(organization.url, site.origin + '/', 'Use an HTTPS origin with a trailing slash');
assert(template.includes('<base href="/">'));
const absolute = pathname => new URL(pathname, site).href;
const routes = [];
const locations = new Set();

function write(file, content) {
  const target = path.join(root, file);
  assert(target.startsWith(root + path.sep));
  fs.mkdirSync(path.dirname(target), {recursive:true});
  fs.writeFileSync(target, content);
}

function documentFor(page) {
  const canonical = page.path ? `<link rel="canonical" href="${escapeHtml(absolute(page.path))}">` : '';
  const html = template
    .replace(/<title>.*?<\/title>/, () => `<title>${escapeHtml(page.title)}</title>`)
    .replace('<!-- canonical -->', () => canonical)
    .replace('<main id="app"></main>', () => `<main id="app" data-page="${page.path || '404'}">${page.html()}</main>`);
  assert.equal((html.match(/rel="canonical"/g) || []).length, page.path ? 1 : 0);
  assert(html.includes('<main id="app" data-page='));
  return html;
}

function route(pattern, action) {
  routes.push({src: '^' + pattern + '$', caseSensitive: true, ...action});
}

function redirect(pattern, location) {
  route(pattern, {status:308, headers:{Location:location}});
}

// Map only registered URLs. No rewrite from arbitrary paths to the homepage.
for (const page of pages.values()) {
  const url = page.path;
  assert(url === '/' || /^\/(?:[A-Za-z0-9_-]|%20)+(?:\/(?:[A-Za-z0-9_-]|%20)+)*$/.test(url), url);
  const file = (url === '/' ? 'index' : url.slice(1).replaceAll('%20', ' ')) + '.html';
  const pattern = url.replaceAll('%20', '(?:%20| )');
  const html = documentFor(page);
  write(file, html);
  if (page.listed) locations.add(absolute(url));
  if (url !== '/') redirect(pattern + '/', url);
  redirect((url === '/' ? '/index' : pattern) + '\\.html', url);
  route(pattern, {dest:'/' + encodeURI(file)});

  if (page.book) {
    const slug = page.book.slug;
    assert(/^[a-z0-9-]+$/.test(slug));
    redirect('/' + slug + '/?', url);
    // Preserve pre-migration section bookmarks, but never match an invented chapter.
    const sections = Array.from(html.matchAll(/data-section="([a-z0-9-]+)"/g), m => m[1]);
    if (sections.length) {
      const prefix = '/' + slug + '(?:-summary)?/';
      redirect(prefix + 'about-book/?', url);
      redirect(prefix + '(' + sections.join('|') + ')/?', url + '#$1');
    }
  }
}

write('404.html', documentFor(missing));
route('/404(?:\\.html)?/?', {status:404, dest:'/404.html'});
routes.push({handle:'filesystem'});
route('/.*', {status:404, dest:'/404.html'});

for (const file of ['js/app.js', 'css/styles.css', 'images/logo.jpg',
  'google1152b38519d74575.html', 'backups/GoThroughBooks-website.zip']) {
  write(file, fs.readFileSync(file));
}
const sitemap = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...Array.from(locations, url => {
    assert(url.length < 2048 && url.startsWith(site.href) && !/[?#]/.test(url));
    return `  <url><loc>${escapeHtml(url)}</loc></url>`;
  }),
  '</urlset>', ''
].join('\n');
assert(locations.size > 0 && locations.size <= 50000 && Buffer.byteLength(sitemap) <= 52428800);
write('sitemap.xml', sitemap);
fs.writeFileSync('sitemap.xml', sitemap);
fs.writeFileSync(path.join(output, 'config.json'), JSON.stringify({version:3, routes}, null, 2));
console.log(`Built ${pages.size} pages plus 404.html, ${locations.size} sitemap URLs.`);
