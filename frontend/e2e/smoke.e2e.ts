import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test'

const URL = process.env.E2E_URL ?? 'http://127.0.0.1:9000'
const TOKEN = process.env.E2E_TOKEN
const NS = 'e2e-smoke'
// A container that serves port 80 and writes a line every second, so that port forwarding, logs and metrics have something to show.
const shell = 'nginx; for n in $(seq 1 60); do echo "boot $n ERROR-$((n % 3)) hello"; done; i=0; while true; do i=$((i+1)); echo "tick $i ERROR-$((i % 3)) hello"; sleep 1; done'

test.skip(!TOKEN, 'set E2E_URL and E2E_TOKEN to run the smoke tests')
test.describe.configure({ mode: 'serial' })

let api: APIRequestContext
let podName = ''

const k8s = (path: string) => `/api/k8s${path}`

async function signIn(page: Page) {
  const res = await page.request.post('/api/auth/login', { data: { token: TOKEN }, headers: { Origin: URL } })
  expect(res.ok()).toBeTruthy()
}

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: URL, extraHTTPHeaders: { Origin: URL } })
  expect((await api.post('/api/auth/login', { data: { token: TOKEN } })).ok()).toBeTruthy()
  await api.post(k8s('/api/v1/namespaces'), { data: { metadata: { name: NS } } })
  const res = await api.post(k8s(`/apis/apps/v1/namespaces/${NS}/deployments`), {
    data: {
      metadata: { name: 'smoke' },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: 'smoke' } },
        template: {
          metadata: { labels: { app: 'smoke' } },
          spec: { containers: [{ name: 'main', image: 'nginx:alpine', imagePullPolicy: 'IfNotPresent', command: ['sh', '-c', shell], ports: [{ containerPort: 80 }] }] },
        },
      },
    },
  })
  expect(res.status(), await res.text()).toBeLessThan(300)
  await expect.poll(async () => {
    const pods = await (await api.get(k8s(`/api/v1/namespaces/${NS}/pods?labelSelector=app%3Dsmoke`))).json()
    const running = pods.items.find((p: any) => p.status?.phase === 'Running')
    podName = running?.metadata.name ?? ''
    return podName
  }, { timeout: 90_000, message: 'the test pod never ran' }).not.toBe('')
})

test.afterAll(async () => {
  await api.delete(k8s(`/api/v1/namespaces/${NS}`))
  await api.dispose()
})

test('token sign-in shows the overview, and a bad token is refused', async ({ page }) => {
  await page.goto('/')
  const token = page.getByPlaceholder('eyJhbGciOiJSUzI1NiIs…')
  if (!(await token.isVisible())) await page.getByRole('tab', { name: 'Token' }).click()
  await token.fill('not-a-token')
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await token.fill(TOKEN!)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
})

test('the pod list filters by name and a new pod appears without a reload (watch)', async ({ page }) => {
  await signIn(page)
  await page.goto('/r/pods')
  const filter = page.getByPlaceholder('Filter by name…')
  await filter.fill('smoke-')
  await expect(page.getByRole('link', { name: podName })).toBeVisible()

  await api.post(k8s(`/api/v1/namespaces/${NS}/pods`), {
    data: { metadata: { name: 'smoke-watch' }, spec: { containers: [{ name: 'c', image: 'nginx:alpine', imagePullPolicy: 'IfNotPresent' }] } },
  })
  // the list is not polled for 5 s any more: the watch delivers it at once
  await expect(page.getByRole('link', { name: 'smoke-watch' })).toBeVisible({ timeout: 4_000 })
  await api.delete(k8s(`/api/v1/namespaces/${NS}/pods/smoke-watch`), { data: { gracePeriodSeconds: 0 } })
  await expect(page.getByRole('link', { name: 'smoke-watch' })).toBeHidden({ timeout: 20_000 })
})

test('YAML of a deployment opens in the editor', async ({ page }) => {
  await signIn(page)
  await page.goto(`/r/deployments/${NS}/smoke?tab=yaml`)
  await expect(page.locator('.cm-content')).toContainText('kind: Deployment')
  await expect(page.locator('.cm-content')).toContainText('name: smoke')
})

test('the arrows change the pod count', async ({ page }) => {
  await signIn(page)
  await page.goto(`/r/deployments/${NS}/smoke`)
  const count = page.locator('.scaler-count b')
  await expect(count).toHaveText('1')
  await page.getByRole('button', { name: 'Increase the pod count' }).click()
  await page.getByRole('button', { name: 'Increase the pod count' }).click()
  await expect(count).toHaveText('3')
  await expect.poll(async () => (await (await api.get(k8s(`/apis/apps/v1/namespaces/${NS}/deployments/smoke/scale`))).json()).spec.replicas).toBe(3)
  await page.getByRole('button', { name: 'Decrease the pod count' }).click()
  await expect(count).toHaveText('2')
  await expect.poll(async () => (await (await api.get(k8s(`/apis/apps/v1/namespaces/${NS}/deployments/smoke/scale`))).json()).spec.replicas).toBe(2)
  // back to one pod, so that the next tests have a quiet cluster
  await page.getByRole('button', { name: 'Decrease the pod count' }).click()
  await expect(count).toHaveText('1')
  await expect.poll(async () => (await (await api.get(k8s(`/apis/apps/v1/namespaces/${NS}/deployments/smoke/scale`))).json()).spec.replicas).toBe(1)
})

test('the metrics tab of a deployment is there', async ({ page }) => {
  await signIn(page)
  await page.goto(`/r/deployments/${NS}/smoke`)
  await page.getByRole('tab', { name: 'Metrics' }).click()
  await expect(page.getByRole('heading', { name: 'Utilization' })).toBeVisible()
  // with Prometheus the rows are drawn; without it the page says what is missing
  await expect(page.locator('.util-row').first().or(page.getByText('Graphs need Prometheus'))).toBeVisible()
})

test('logs: lines arrive, the search highlights and moves between matches', async ({ page }) => {
  await signIn(page)
  await page.goto(`/r/pods/${NS}/${podName}?tab=logs`)
  await expect(page.locator('.log-line').nth(3)).toBeVisible()

  const search = page.getByRole('searchbox', { name: 'Search the log' })
  await search.fill('error-1')
  await expect(page.locator('.logs mark').first()).toHaveText(/ERROR-1/i)
  await expect.poll(() => page.locator('.logs mark').count()).toBeGreaterThan(1)
  await expect(page.locator('.log-hits')).toContainText(/matches|of/)

  await search.press('Enter')
  const first = await page.locator('.logs mark.current').first().evaluate((m) => m.closest('.log-line')!.getAttribute('data-n'))
  await search.press('Enter')
  const second = await page.locator('.logs mark.current').first().evaluate((m) => m.closest('.log-line')!.getAttribute('data-n'))
  expect(second).not.toBe(first)
  // the stream is held back while the user reads: it can be resumed
  await expect(page.getByRole('button', { name: /Resume stream|Jump to end/ })).toBeVisible()

  await page.getByRole('button', { name: 'Match case' }).click()
  await expect(page.locator('.logs mark')).toHaveCount(0)
  await search.press('Escape')
  await expect(page.locator('.logs mark')).toHaveCount(0)
})

test('logs: moving between matches scrolls the log, never the page', async ({ page }) => {
  await signIn(page)
  // a low window: the page (main.content) itself can scroll
  await page.setViewportSize({ width: 1280, height: 560 })
  await page.goto(`/r/pods/${NS}/${podName}?tab=logs`)
  await expect(page.locator('.log-line').nth(30)).toBeVisible()
  const search = page.getByRole('searchbox', { name: 'Search the log' })
  await search.fill('hello')
  await page.getByRole('button', { name: 'Match case' }).click()
  await expect.poll(() => page.locator('.logs mark').count()).toBeGreaterThan(5)
  await page.evaluate(() => document.querySelector('main.content')!.scrollTop = 60)
  const before = await page.evaluate(() => document.querySelector('main.content')!.scrollTop)
  expect(before).toBeGreaterThan(0)
  for (let i = 0; i < 6; i++) {
    await page.getByRole('button', { name: 'Next match' }).click()
    expect(await page.evaluate(() => document.querySelector('main.content')!.scrollTop)).toBe(before)
  }
  await page.getByRole('button', { name: 'Previous match' }).click()
  expect(await page.evaluate(() => document.querySelector('main.content')!.scrollTop)).toBe(before)
  // and the current match is in view inside the log
  const box = await page.locator('pre.logs').boundingBox()
  const mark = await page.locator('.logs mark.current').boundingBox()
  expect(mark!.y).toBeGreaterThanOrEqual(box!.y)
  expect(mark!.y + mark!.height).toBeLessThanOrEqual(box!.y + box!.height)
})

test('port forwarding reaches the pod', async ({ page }) => {
  await signIn(page)
  const mode = await (await api.get('/api/portforward')).json()
  test.skip(!mode.enabled, 'the console runs without -port-forward')
  await page.goto(`/r/pods/${NS}/${podName}?tab=portforward`)
  await page.getByRole('button', { name: 'Forward' }).click()
  const address = page.getByRole('link', { name: /^127\.0\.0\.1:\d+$/ })
  await expect(address).toBeVisible()
  const text = await address.innerText()
  // the console and the test run on the same host here; in a container the port is in the container
  if (new globalThis.URL(URL).hostname === '127.0.0.1' || new globalThis.URL(URL).hostname === 'localhost') {
    await expect.poll(async () => (await fetch(`http://${text}/`).catch(() => null))?.status).toBe(200)
  }
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(address).toBeHidden()
})

test('a terminal tab and the events tab open', async ({ page }) => {
  await signIn(page)
  await page.goto(`/r/pods/${NS}/${podName}?tab=events`)
  await expect(page.getByRole('tab', { name: 'Events', selected: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Terminal' }).click()
  await expect(page.locator('.xterm')).toBeVisible()
})
