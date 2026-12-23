import { afterEach, describe, expect, it, vi } from 'vitest'
import { Facteur, FacteurError, FacteurTimeout, addressFor } from './index.js'
import type { Problem } from './index.js'

type Responder = (request: Request) => Response | Promise<Response>

/** A `fetch` that records every request and answers with the responders in turn (the last repeats). */
function fakeFetch(...responders: Responder[]) {
    const requests: Request[] = []
    const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init)
        requests.push(request)
        const responder = responders[Math.min(requests.length - 1, responders.length - 1)]
        return responder(request)
    })
    return { fetch: fn as unknown as typeof fetch, requests, calls: fn }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

const problem = (code: Problem['code'], status: number, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify({ code, detail: 'English prose', status, title: 'x', type: `/errors/${code}` }), {
        status,
        headers: { 'content-type': 'application/problem+json', ...headers },
    })

const client = (fetch: typeof globalThis.fetch, extra: Record<string, unknown> = {}) =>
    new Facteur({ apiKey: 'fk_secret', baseUrl: 'https://api.test', fetch, ...extra })

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
})

describe('requests', () => {
    it('searches with a GET of /messages, the criteria as query parameters, the key in the Authorization header and never in the address', async () => {
        const fake = fakeFetch(() => json({ messages: [{ id: 'm1' }], nextCursor: null }))
        const page = await client(fake.fetch).messages.search({ inbox: 'ib1', subject: 'Welcome' })

        expect(page.messages?.[0]?.id).toBe('m1')
        const request = fake.requests[0]
        expect(request.method).toBe('GET')
        expect(new URL(request.url).pathname).toBe('/messages')
        expect(request.headers.get('authorization')).toBe('Bearer fk_secret')
        expect(request.url).not.toContain('fk_secret')
        expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual({ inbox: 'ib1', subject: 'Welcome' })
        expect(request.body).toBeNull()
    })

    it('writes booleans as true or false and numbers as digits, the only spellings the API accepts', async () => {
        const fake = fakeFetch(() => json({ messages: [] }))
        await client(fake.fetch).messages.search({ inbox: 'ib1', hasOtp: true, hasAttachment: false, limit: 10, type: 'sms' })

        expect(Object.fromEntries(new URL(fake.requests[0].url).searchParams)).toEqual({
            inbox: 'ib1',
            hasOtp: 'true',
            hasAttachment: 'false',
            limit: '10',
            type: 'sms',
        })
    })

    it('encodes the text of a criterion in the address, and sends nothing else', async () => {
        const fake = fakeFetch(() => json({ messages: [] }))
        await client(fake.fetch).messages.search({ subject: 'Code & 100% sûr', sentTo: 'a+b@x.test' })

        const url = new URL(fake.requests[0].url)
        expect(url.searchParams.get('subject')).toBe('Code & 100% sûr')
        expect(url.searchParams.get('sentTo')).toBe('a+b@x.test')
        expect(url.search).not.toContain(' ')
    })

    it('sends no request without a key', () => {
        vi.stubEnv('FACTEUR_API_KEY', '')
        const fake = fakeFetch(() => json({}))
        expect(() => new Facteur({ fetch: fake.fetch })).toThrow(TypeError)
        expect(fake.calls).not.toHaveBeenCalled()
    })

    it('reads the key and the address from the environment', async () => {
        vi.stubEnv('FACTEUR_API_KEY', 'fk_env')
        vi.stubEnv('FACTEUR_BASE_URL', 'https://elsewhere.test/')
        const fake = fakeFetch(() => json([]))
        await new Facteur({ fetch: fake.fetch }).inboxes.list()

        expect(fake.requests[0].url).toBe('https://elsewhere.test/inboxes')
        expect(fake.requests[0].headers.get('authorization')).toBe('Bearer fk_env')
    })

    it('patches an inbox as application/merge-patch+json', async () => {
        const fake = fakeFetch(() => json({ id: 'ib1' }))
        await client(fake.fetch).inboxes.update('ib1', { name: 'renamed' })

        expect(fake.requests[0].method).toBe('PATCH')
        expect(fake.requests[0].headers.get('content-type')).toBe('application/merge-patch+json')
    })

    it('downloads an attachment as bytes', async () => {
        const fake = fakeFetch(() => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/pdf' } }))
        const bytes = await client(fake.fetch).attachments.download('a1')

        expect(new URL(fake.requests[0].url).pathname).toBe('/attachments/a1')
        expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3])
    })
})

/**
 * The wait is the client's (A118): the API answers every search at once, and `waitFor` searches again every second.
 *
 * @spec CORE-10
 */
describe('waitFor', () => {
    /** A sleep that does not sleep and remembers how long it was asked to. */
    const recordedSleep = () => {
        const asked: number[] = []
        return { asked, sleep: async (ms: number) => void asked.push(ms) }
    }

    it('returns the newest message of the first search that finds one, and never sends a wait to the server', async () => {
        const fake = fakeFetch(() => json({ messages: [{ id: 'newest' }, { id: 'older' }] }))
        const message = await client(fake.fetch).messages.waitFor({ inbox: 'ib1', subject: 'Code' })

        expect(message.id).toBe('newest')
        expect(fake.calls).toHaveBeenCalledTimes(1)
        const sent = Object.fromEntries(new URL(fake.requests[0].url).searchParams)
        expect(Object.keys(sent).sort()).toEqual(['inbox', 'limit', 'since', 'subject'])
        // Each message carries its bodies, and the wait reads one.
        expect(sent.limit).toBe('1')
    })

    it('searches again every second until a message matches', async () => {
        const { asked, sleep } = recordedSleep()
        const fake = fakeFetch(
            () => json({ messages: [] }),
            () => json({ messages: [] }),
            () => json({ messages: [{ id: 'arrived' }] }),
        )
        const message = await client(fake.fetch, { sleep }).messages.waitFor({ inbox: 'ib1' })

        expect(message.id).toBe('arrived')
        expect(fake.calls).toHaveBeenCalledTimes(3)
        expect(asked).toEqual([1000, 1000])
    })

    it('reads only what arrived from one minute before the call, unless the caller says when', async () => {
        vi.useFakeTimers({ now: new Date('2026-11-15T10:00:00.000Z'), toFake: ['Date'] })
        const fake = fakeFetch(() => json({ messages: [{ id: 'm1' }] }))
        await client(fake.fetch).messages.waitFor({ inbox: 'ib1' })
        await client(fake.fetch).messages.waitFor({ inbox: 'ib1', since: '2026-11-15T09:00:00Z' })

        expect(new URL(fake.requests[0].url).searchParams.get('since')).toBe('2026-11-15T09:59:00.000Z')
        expect(new URL(fake.requests[1].url).searchParams.get('since')).toBe('2026-11-15T09:00:00Z')
    })

    it('slows down on the limit of the key instead of failing, and finds the message after it', async () => {
        const { asked, sleep } = recordedSleep()
        const fake = fakeFetch(
            () => problem('RATE_LIMITED', 429, { 'retry-after': '0' }),
            () => problem('RATE_LIMITED', 429, { 'retry-after': '0' }),
            () => problem('RATE_LIMITED', 429, { 'retry-after': '0' }),
            () => problem('RATE_LIMITED', 429, { 'retry-after': '0' }),
            () => json({ messages: [{ id: 'after-the-limit' }] }),
        )
        const message = await client(fake.fetch, { sleep }).messages.waitFor({ inbox: 'ib1' })

        expect(message.id).toBe('after-the-limit')
        expect(asked.at(-1)).toBe(1000)
    })

    it('waits no longer than its timeout, whatever the Retry-After, and is not cut by the limit of a request', async () => {
        const fake = fakeFetch(() => problem('RATE_LIMITED', 429, { 'retry-after': '60' }), () => json({ messages: [{ id: 'after-the-limit' }] }))
        const started = Date.now()
        const message = await client(fake.fetch, { timeoutMs: 50 }).messages.waitFor({ inbox: 'ib1', timeout: 300 })

        expect(message.id).toBe('after-the-limit')
        expect(Date.now() - started).toBeLessThan(5_000)
    })

    it('goes on after a network failure and a 502, 503 or 504, because a search changes nothing', async () => {
        const { sleep } = recordedSleep()
        const fake = fakeFetch(
            () => Promise.reject(new TypeError('fetch failed')),
            () => new Response('Bad gateway', { status: 502 }),
            () => new Response('no available server', { status: 503 }),
            () => new Response('Gateway timeout', { status: 504 }),
            () => json({ messages: [{ id: 'after-the-outage' }] }),
        )

        expect((await client(fake.fetch, { sleep }).messages.waitFor({ inbox: 'ib1' })).id).toBe('after-the-outage')
        expect(fake.calls).toHaveBeenCalledTimes(5)
    })

    it('raises the error of the last search when the outage outlives the wait', async () => {
        const down = fakeFetch(() => Promise.reject(new TypeError('fetch failed')))
        await expect(client(down.fetch).messages.waitFor({ inbox: 'ib1', timeout: 0 })).rejects.toThrow('fetch failed')

        const badGateway = fakeFetch(() => new Response('Bad gateway', { status: 502 }))
        await expect(client(badGateway.fetch).messages.waitFor({ inbox: 'ib1', timeout: 0 })).rejects.toMatchObject({ status: 502 })
    })

    it('rejects with a FacteurTimeout that lists what arrived instead, read from the inbox listing', async () => {
        const fake = fakeFetch(
            () => json({ messages: [] }),
            () => json({ messages: [{ id: 'm9', toAddress: 'other@x.test', subject: 'Hello', status: 'parsed' }] }),
        )
        const error = await client(fake.fetch)
            .messages.waitFor({ inbox: 'ib1', subject: 'Code', since: '2026-11-15T10:00:00Z', timeout: 0 })
            .catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(FacteurTimeout)
        const timeout = error as FacteurTimeout
        expect(timeout.code).toBe('MESSAGE_NOT_RECEIVED')
        expect(timeout.criteria).toEqual({ inbox: 'ib1', subject: 'Code', since: '2026-11-15T10:00:00Z' })
        expect(timeout.arrived.map((one) => one.id)).toEqual(['m9'])
        expect(timeout.message).toContain('other@x.test')
        expect(fake.requests[1].method).toBe('GET')
        expect(new URL(fake.requests[1].url).pathname).toBe('/inboxes/ib1/messages')
    })

    it('keeps the timeout when the diagnostic itself fails', async () => {
        const fake = fakeFetch(() => json({ messages: [] }), () => problem('INTERNAL_ERROR', 500))
        const error = await client(fake.fetch)
            .messages.waitFor({ inbox: 'ib1', subject: 'Code', timeout: 0 })
            .catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(FacteurTimeout)
        expect((error as FacteurTimeout).arrived).toEqual([])
    })

    it('raises at once a refusal that is not the limit of the key', async () => {
        const fake = fakeFetch(() => problem('CRITERIA_UNKNOWN', 400))
        await expect(client(fake.fetch).messages.waitFor({ inbox: 'ib1' })).rejects.toMatchObject({ code: 'CRITERIA_UNKNOWN' })
        expect(fake.calls).toHaveBeenCalledTimes(1)
    })
})

describe('retries', () => {
    it('waits for Retry-After on a 429, then asks again', async () => {
        vi.useFakeTimers()
        const fake = fakeFetch(() => problem('RATE_LIMITED', 429, { 'retry-after': '2' }), () => json([]))
        const pending = client(fake.fetch).inboxes.list()

        await vi.advanceTimersByTimeAsync(1999)
        expect(fake.calls).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(1)
        await expect(pending).resolves.toEqual([])
        expect(fake.calls).toHaveBeenCalledTimes(2)
    })

    it('does not count the pause of a Retry-After in the limit of a request', async () => {
        const fake = fakeFetch(
            () => problem('RATE_LIMITED', 429, { 'retry-after': '0.2' }),
            // As the real `fetch` does, an aborted request is not answered.
            (request) => (request.signal.aborted ? Promise.reject(request.signal.reason) : json([])),
        )
        await expect(client(fake.fetch, { timeoutMs: 50 }).inboxes.list()).resolves.toEqual([])
    })

    it('gives up a request without an answer after its limit', async () => {
        const fake = fakeFetch((request) => new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason))))
        await expect(client(fake.fetch, { timeoutMs: 20 }).inboxes.list()).rejects.toMatchObject({ name: 'TimeoutError' })
    })

    it('retries a 503 ATTACHMENT_STORE_UNAVAILABLE', async () => {
        const fake = fakeFetch(() => problem('ATTACHMENT_STORE_UNAVAILABLE', 503, { 'retry-after': '0' }), () => json({ id: 'm1' }))
        const message = await client(fake.fetch).messages.get('m1')

        expect(message.id).toBe('m1')
        expect(fake.calls).toHaveBeenCalledTimes(2)
    })

    it('does not retry a 503 that is not documented as retryable', async () => {
        const fake = fakeFetch(() => problem('SERVICE_UNAVAILABLE', 503))
        await expect(client(fake.fetch).messages.get('m1')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', status: 503 })
        expect(fake.calls).toHaveBeenCalledTimes(1)
    })

    it('names the route of a search when its refusal has no sentence of its own, and explains a value that is too long', async () => {
        const fake = fakeFetch(() => problem('INTERNAL_ERROR', 500), () => problem('CRITERIA_INVALID', 400))
        const unlisted = (await client(fake.fetch, { retries: 0 }).messages.search({ inbox: 'ib1' }).catch((caught: unknown) => caught)) as FacteurError
        expect(unlisted.message).toBe('/messages answered 500 (INTERNAL_ERROR).')

        const tooLong = (await client(fake.fetch).messages.search({ subject: 'a'.repeat(300) }).catch((caught: unknown) => caught)) as FacteurError
        expect(tooLong.code).toBe('CRITERIA_INVALID')
        expect(tooLong.message).toContain('too long')
    })

    it('does not retry CRITERIA_UNKNOWN', async () => {
        const fake = fakeFetch(() => problem('CRITERIA_UNKNOWN', 400))
        await expect(client(fake.fetch).messages.search({ inbox: 'ib1' })).rejects.toMatchObject({
            code: 'CRITERIA_UNKNOWN',
            status: 400,
        })
        expect(fake.calls).toHaveBeenCalledTimes(1)
    })
})

describe('refusals', () => {
    it('explains a refusal in the SDK words and keeps the code read from the problem body', async () => {
        const fake = fakeFetch(() => problem('API_KEY_PERMISSION_MISSING', 403))
        const error = await client(fake.fetch).inboxes.list().catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(FacteurError)
        const refusal = error as FacteurError
        expect(refusal.code).toBe('API_KEY_PERMISSION_MISSING')
        expect(refusal.status).toBe(403)
        expect(refusal.message).toContain('org:read')
        expect(refusal.message).not.toContain('English prose')
        expect(refusal.body).toMatchObject({ code: 'API_KEY_PERMISSION_MISSING' })
    })

    it('tells a key without org:read to name the workspace', async () => {
        const fake = fakeFetch(() => problem('API_KEY_PERMISSION_MISSING', 403))
        const error = await client(fake.fetch).inboxes.create({ name: 'signup' }).catch((caught: unknown) => caught)

        expect(error).toMatchObject({ code: 'WORKSPACE_NOT_RESOLVABLE', status: 403 })
        expect((error as FacteurError).message).toContain('Pass `workspace`')
        expect(fake.calls).toHaveBeenCalledTimes(1)
    })

    it('creates the inbox in the default workspace, looked up once', async () => {
        const fake = fakeFetch(
            () => json([{ slug: 'other', isDefault: false }, { slug: 'main', isDefault: true }]),
            () => json({ id: 'ib1' }),
            () => json({ id: 'ib2' }),
        )
        const facteur = client(fake.fetch)
        await facteur.inboxes.create({ name: 'one' })
        await facteur.inboxes.create({ name: 'two' })

        expect(fake.requests.map((request) => new URL(request.url).pathname)).toEqual([
            '/workspaces',
            '/workspaces/main/inboxes',
            '/workspaces/main/inboxes',
        ])
    })
})

describe('workspaces and extractors', () => {
    it('reads the workspaces with GETs of /workspaces, /workspaces/{slug} and /workspaces/{slug}/inboxes', async () => {
        const fake = fakeFetch(
            () => json([{ slug: 'main' }]),
            () => json({ slug: 'main', name: 'Main' }),
            () => json([{ id: 'ib1' }]),
        )
        const facteur = client(fake.fetch)

        expect(await facteur.workspaces.list()).toEqual([{ slug: 'main' }])
        expect(await facteur.workspaces.get('main')).toEqual({ slug: 'main', name: 'Main' })
        expect(await facteur.workspaces.inboxes('main')).toEqual([{ id: 'ib1' }])

        expect(fake.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
            'GET /workspaces',
            'GET /workspaces/main',
            'GET /workspaces/main/inboxes',
        ])
    })

    it('lists, creates and deletes the extractors of an inbox', async () => {
        const fake = fakeFetch(
            () => json([{ id: 'x1', key: 'code' }]),
            () => json({ id: 'x2', key: 'code' }, 201),
            () => new Response(null, { status: 204 }),
        )
        const facteur = client(fake.fetch)

        expect(await facteur.extractors.list('ib1')).toEqual([{ id: 'x1', key: 'code' }])
        expect(await facteur.extractors.create('ib1', { key: 'code', pattern: '(\\d{6})', scope: 'text' })).toEqual({ id: 'x2', key: 'code' })
        expect(await facteur.extractors.delete('ib1', 'x2')).toBeUndefined()

        expect(fake.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
            'GET /inboxes/ib1/extractors',
            'POST /inboxes/ib1/extractors',
            'DELETE /inboxes/ib1/extractors/x2',
        ])
        expect(await fake.requests[1].json()).toEqual({ key: 'code', pattern: '(\\d{6})', scope: 'text' })
    })

    it('tests a pattern on the trials route and asks for suggestions on the suggestions route', async () => {
        const fake = fakeFetch(
            () => json({ valid: true, matchedMessages: 1 }),
            () => json({ candidates: [] }),
        )
        const facteur = client(fake.fetch)

        expect(await facteur.extractors.test('ib1', { pattern: '(\\d+)', scope: 'text' })).toEqual({ valid: true, matchedMessages: 1 })
        await facteur.extractors.suggest('ib1', { source: 'Code 123456', selection: '123456', offset: 5 })

        expect(fake.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
            'POST /inboxes/ib1/extractors/trials',
            'POST /inboxes/ib1/extractors/suggestions',
        ])
        expect(await fake.requests[0].json()).toEqual({ pattern: '(\\d+)', scope: 'text' })
        expect(await fake.requests[1].json()).toMatchObject({ selection: '123456' })
    })

    it('raises a FacteurError on a refusal', async () => {
        const fake = fakeFetch(() => problem('API_KEY_PERMISSION_MISSING', 403))
        await expect(client(fake.fetch).workspaces.list()).rejects.toMatchObject({ code: 'API_KEY_PERMISSION_MISSING', status: 403 })
    })
})

describe('authenticators', () => {
    const at = (iso: string) => new Date(iso).getTime()
    /** A code read at 10:00:20: the window opened at 10:00:00 and closes at 10:00:30. */
    const window = { code: '111111', validFrom: '2026-12-08T10:00:00Z', expiresAt: '2026-12-08T10:00:30Z', nextCode: '222222', nextValidFrom: '2026-12-08T10:00:30Z' }

    it('lists, creates and deletes the authenticators of a workspace, and reads a code', async () => {
        const fake = fakeFetch(
            () => json([{ id: 'a1', label: 'Staging' }]),
            () => json({ id: 'a2', label: 'Logto' }, 201),
            () => json(window),
            () => new Response(null, { status: 204 }),
        )
        const facteur = client(fake.fetch)

        expect(await facteur.authenticators.list('main')).toEqual([{ id: 'a1', label: 'Staging' }])
        expect(await facteur.authenticators.create('main', { otpauthUri: 'otpauth://totp/Logto:qa?secret=BASE32SECRET' })).toEqual({ id: 'a2', label: 'Logto' })
        expect(await facteur.authenticators.code('main', 'a2')).toEqual(window)
        expect(await facteur.authenticators.delete('main', 'a2')).toBeUndefined()

        expect(fake.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
            'GET /workspaces/main/authenticators',
            'POST /workspaces/main/authenticators',
            'GET /workspaces/main/authenticators/a2/code',
            'DELETE /workspaces/main/authenticators/a2',
        ])
        expect(await fake.requests[1].json()).toEqual({ otpauthUri: 'otpauth://totp/Logto:qa?secret=BASE32SECRET' })
    })

    it('gives the current code when enough of its window is left, without waiting', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(at('2026-12-08T10:00:20Z'))
        const slept: number[] = []
        const fake = fakeFetch(() => json(window))

        const code = await client(fake.fetch, { sleep: async (ms: number) => void slept.push(ms) }).authenticators.freshCode('main', 'a1')

        expect(code).toBe('111111')
        expect(slept).toEqual([])
        expect(fake.requests).toHaveLength(1)
    })

    it('waits for the next window and gives the next code when the current one is about to expire', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(at('2026-12-08T10:00:27Z'))
        const slept: number[] = []
        const fake = fakeFetch(() => json(window))

        const code = await client(fake.fetch, { sleep: async (ms: number) => void slept.push(ms) }).authenticators.freshCode('main', 'a1')

        // 3 s to the next window, and one more for a clock that runs ahead of the server's. No second request.
        expect(code).toBe('222222')
        expect(slept).toEqual([4_000])
        expect(fake.requests).toHaveLength(1)
    })

    it('never gives back a code already typed: it waits for the next one', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(at('2026-12-08T10:00:05Z'))
        const slept: number[] = []
        const fake = fakeFetch(() => json(window))

        const code = await client(fake.fetch, { sleep: async (ms: number) => void slept.push(ms) }).authenticators.freshCode('main', 'a1', { usedCode: '111111' })

        expect(code).toBe('222222')
        expect(slept).toEqual([26_000])
    })

    it('takes the validity it is asked for', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(at('2026-12-08T10:00:15Z'))
        const fake = fakeFetch(() => json(window))

        expect(await client(fake.fetch, { sleep: async () => undefined }).authenticators.freshCode('main', 'a1', { minValidityMs: 15_000 })).toBe('111111')
        expect(await client(fake.fetch, { sleep: async () => undefined }).authenticators.freshCode('main', 'a1', { minValidityMs: 15_001 })).toBe('222222')
    })

    it('never hands out the same code twice: enrolling and signing in within one window get two codes', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(at('2026-12-08T10:00:05Z'))
        const slept: number[] = []
        const fake = fakeFetch(() => json(window))
        const facteur = client(fake.fetch, { sleep: async (ms: number) => void slept.push(ms) })

        expect(await facteur.authenticators.freshCode('main', 'a1')).toBe('111111')
        expect(await facteur.authenticators.freshCode('main', 'a1')).toBe('222222')
        expect(slept).toEqual([26_000])
        // Another authenticator has its own codes.
        expect(await facteur.authenticators.freshCode('main', 'a2')).toBe('111111')
    })

    it('raises the code of the refusal, with a sentence that says what to check', async () => {
        const fake = fakeFetch(() => problem('AUTHENTICATOR_NOT_FOUND', 404))
        const error = await client(fake.fetch).authenticators.freshCode('main', 'gone').catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(FacteurError)
        expect(error).toMatchObject({ code: 'AUTHENTICATOR_NOT_FOUND', status: 404 })
        expect((error as FacteurError).message).toContain('workspace')
    })
})

describe('addressFor', () => {
    it('builds a tagged address from the inbox domain', () => {
        expect(addressFor({ channel: 'email', domain: 'ab12cd34.inbox.example' }, '3f9a', { local: 'signup' })).toBe(
            'signup+3f9a@ab12cd34.inbox.example',
        )
        expect(addressFor('ab12cd34.inbox.example')).toBe('test@ab12cd34.inbox.example')
    })

    it('refuses an SMS inbox', () => {
        expect(() => addressFor({ channel: 'sms' }, 'x')).toThrow(TypeError)
        expect(() => addressFor({ channel: 'sms', domain: 'd.example' }, 'x')).toThrow(TypeError)
    })
})

describe('the checks of a message', () => {
    const noSleep = { sleep: async () => undefined }

    it('reads again while they are pending, and returns them once they have ended', async () => {
        const fake = fakeFetch(() => json({ state: 'pending' }), () => json({ state: 'done' }))

        expect((await client(fake.fetch, noSleep).messages.checks('m1')).state).toBe('done')
        expect(fake.requests.map((one) => new URL(one.url).pathname)).toEqual(['/messages/m1/checks', '/messages/m1/checks'])
    })

    it('goes on reading through a short outage', async () => {
        const fake = fakeFetch(() => new Response('Bad gateway', { status: 502 }), () => json({ messageId: 'm1', state: 'done', linksState: 'not_requested', links: [] }))
        expect((await client(fake.fetch, noSleep).messages.checks('m1')).state).toBe('done')
    })

    it('rejects instead of returning checks that never ended, and reads once with a timeout of 0', async () => {
        const fake = fakeFetch(() => json({ state: 'pending' }))

        await expect(client(fake.fetch, { pollIntervalMs: 1 }).messages.checks('m1', { timeout: 5 })).rejects.toMatchObject({ code: 'CHECKS_NOT_READY' })
        expect((await client(fake.fetch, noSleep).messages.checks('m1', { timeout: 0 })).state).toBe('pending')
    })

    it('asks for the visit of the links, the personal ones left out by default, then waits for its end', async () => {
        const bodies: unknown[] = []
        const fake = fakeFetch(
            async (request) => {
                bodies.push(await request.json())
                return json({ state: 'done', linksState: 'pending' }, 202)
            },
            () => json({ state: 'done', linksState: 'pending' }),
            () => json({ state: 'done', linksState: 'done', links: [{ url: 'https://a.test/', outcome: 'broken', httpStatus: 404, reason: null }] }),
        )

        const checks = await client(fake.fetch, noSleep).messages.checkLinks('m1')

        expect(bodies).toEqual([{ includeOneTime: false }])
        expect(fake.requests.map((one) => `${one.method} ${new URL(one.url).pathname}`)).toEqual(['POST /messages/m1/link-checks', 'GET /messages/m1/checks', 'GET /messages/m1/checks'])
        expect(checks.links?.[0]?.outcome).toBe('broken')
    })

    it('rejects a visit that did not end', async () => {
        const fake = fakeFetch(() => json({ linksState: 'failed' }))

        await expect(client(fake.fetch, noSleep).messages.checkLinks('m1')).rejects.toMatchObject({ code: 'CHECKS_NOT_READY' })
    })
})
