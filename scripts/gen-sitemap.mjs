// 构建后从 dist 产物生成 sitemap：public/sitemap.xml 是手维护的静态入口清单，
// 长尾页（/category/*、/tag/*、/faq/*）会被漏掉（P1.2 实测缺 20 页）。
// 规则：遍历 dist/**/*.html，排除 404.html、robots=noindex 的页与站长验证文件；
//       index.html 归一为目录 URL（尾斜杠），x.html 归一为 /x。
// origin 取 vidrank-api/config/sites/solar-pm-salary/site.json#frontend_origin。
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const dist = 'dist';
const origin = 'https://solarpmlab.com';
const urls = [];

// 站长验证文件不是内容页：可抓取但不该进 sitemap
const VERIFY = /^(baidu_verify_|sogou_verify_|google[0-9a-z]+\.html$|BingSiteAuth)/i;

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      walk(p);
      continue;
    }
    if (!name.endsWith('.html') || name === '404.html' || VERIFY.test(name)) continue;
    const html = readFileSync(p, 'utf8');
    if (/<meta[^>]+name=["']robots["'][^>]*noindex/i.test(html)) continue;
    let rel = relative(dist, p).split(sep).join('/');
    rel = rel === 'index.html' ? '' : rel.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
    urls.push(rel === '' ? `${origin}/` : `${origin}/${rel}`);
  }
}

walk(dist);
urls.sort();
const body = urls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n');
writeFileSync(
  join(dist, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`,
);
console.log(`[sitemap] ${urls.length} urls`);
