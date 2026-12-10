import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const localHosts = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1'])

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiUrl = env.VITE_API_URL?.trim()

  if (!apiUrl) {
    throw new Error('VITE_API_URL is required and must point to the Cloudflare Worker.')
  }

  let parsedApiUrl: URL
  try {
    parsedApiUrl = new URL(apiUrl.replace(/\/+$/, '').replace(/\/api$/i, ''))
  } catch {
    throw new Error('VITE_API_URL must be a valid absolute Cloudflare Worker URL.')
  }

  if (parsedApiUrl.pathname !== '/' || parsedApiUrl.search || parsedApiUrl.hash) {
    throw new Error('VITE_API_URL must be the Worker origin without a path, query, or fragment.')
  }

  const hostname = parsedApiUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (mode === 'production' && (localHosts.has(hostname) || parsedApiUrl.protocol !== 'https:')) {
    throw new Error('Production builds require an HTTPS Cloudflare Worker URL; localhost is not allowed.')
  }
  if (mode === 'production' && (hostname === 'pages.dev' || hostname.endsWith('.pages.dev'))) {
    throw new Error('VITE_API_URL must point to a Worker API, not the Cloudflare Pages site.')
  }

  return {
    plugins: [react()],
  }
})
