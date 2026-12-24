import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { loadEnv } from 'vite'

const pages = JSON.parse(await readFile(new URL('../src/lib/publicPages.json', import.meta.url), 'utf8'))
const pageHtml = await readFile('dist/index.html', 'utf8')
const env = loadEnv('production', process.cwd())
const template = env.VITE_RUNTIME_PUBLIC_CONFIG === '1'
  ? pageHtml.replace('</head>', '  <script src="/runtime-config.js"></script>\n  </head>')
  : pageHtml
const configuredUrl = env.VITE_PUBLIC_SITE_URL?.trim()
const siteUrl = configuredUrl ? new URL(configuredUrl) : null
if (siteUrl && (siteUrl.protocol !== 'https:' || siteUrl.pathname !== '/' ||
    siteUrl.search || siteUrl.hash || siteUrl.username || siteUrl.password)) {
  throw new Error('VITE_PUBLIC_SITE_URL must be the public HTTPS origin.')
}

if (process.env.VERCEL_ENV === 'production') {
  const apiBase = env.VITE_API_BASE_URL
  const apiUrl = URL.canParse(apiBase) ? new URL(apiBase) : null
  const sameOriginApi = apiBase === '/api' && process.env.NEXUS_SERVE_API_SAME_ORIGIN === '1'
  if (!sameOriginApi && (!apiUrl || apiUrl.protocol !== 'https:' || apiUrl.username || apiUrl.password ||
      apiUrl.search || apiUrl.hash || /^(localhost|127\.|\[::1\]$)/i.test(apiUrl.hostname))) {
    throw new Error('VITE_API_BASE_URL must point to the hosted HTTPS backend for a Vercel production deploy.')
  }
  if (!siteUrl || /^(localhost|127\.|\[::1\]$)/i.test(siteUrl.hostname)) {
    throw new Error('VITE_PUBLIC_SITE_URL must point to the stable Vercel production domain.')
  }
  if (!env.VITE_SUPABASE_URL || !(env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY) ||
      !env.VITE_TURNSTILE_SITE_KEY) {
    throw new Error('Set the public Supabase connection values and Turnstile site key before deploying.')
  }
}

function escape(value) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

for (const [path, page] of Object.entries(pages)) {
  const tags = [
    `<title>${escape(page.title)}</title>`,
    `<meta name="description" content="${escape(page.description)}" />`,
    `<meta name="robots" content="${page.index && siteUrl ? 'index, follow' : 'noindex, follow'}" />`,
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="Nexus AI" />',
    `<meta property="og:title" content="${escape(page.title)}" />`,
    `<meta property="og:description" content="${escape(page.description)}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
  ]
  if (siteUrl && page.index) {
    const canonical = escape(new URL(path, siteUrl).href)
    tags.push(
      `<link rel="canonical" href="${canonical}" />`,
      `<meta property="og:url" content="${canonical}" />`,
      `<meta property="og:image" content="${escape(new URL('/nexus-social.png', siteUrl).href)}" />`,
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      '<meta property="og:image:alt" content="Nexus AI data workspace" />',
    )
  }
  const html = template
    .replace(/\s*<meta name="description"[^>]*>/, '')
    .replace(/<title>[^<]*<\/title>/, tags.join('\n    '))
  const target = path === '/404' ? 'dist/404.html' : join('dist', path.slice(1), 'index.html')
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, html)
}

if (siteUrl) {
  const urls = Object.entries(pages)
    .filter(([, page]) => page.index)
    .map(([path]) => `  <url><loc>${escape(new URL(path, siteUrl).href)}</loc></url>`)
  await writeFile('dist/sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`)
  await writeFile('dist/robots.txt', `User-agent: *\nDisallow: /account\nSitemap: ${new URL('/sitemap.xml', siteUrl).href}\n`)
}
