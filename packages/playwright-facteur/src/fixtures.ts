import { Facteur, addressFor } from '@facteur-eu/sdk'
import type { Inbox, Message, MessagePage, WaitCriteria } from '@facteur-eu/sdk'
import { test as base } from '@playwright/test'
import type { TestInfo } from '@playwright/test'
import { authenticatorsOf } from './authenticator.js'
import type { TestAuthenticators } from './authenticator.js'
import { reportAttachments } from './report.js'
import { tagFor } from './tag.js'
import { boundedWait } from './wait.js'

/**
 * What `toReceiveEmail` and `inbox.waitFor` accept: the criteria of a search, without the inbox and the
 * address, which are the test's own, plus a ceiling for this wait.
 */
export type ReceiveCriteria = Omit<WaitCriteria, 'inbox' | 'sentTo'> & {
    /** Milliseconds to wait at most. Never more than what is left of the test's own timeout. */
    timeout?: number
}

/** What a test holds: the shared inbox, seen through an address that belongs to this test alone. */
export type TestInbox = {
    readonly id: string
    readonly domain: string
    /** The part after the `+` of this test's address. */
    readonly tag: string
    /** The last message `waitFor` returned in this test, or null. */
    readonly latest: Message | null
    /** This test's address: send the mail under test here. */
    address: (local?: string) => string
    /** Waits for a message sent to this test's address, attaches it to the report, and returns it. */
    waitFor: (criteria?: ReceiveCriteria) => Promise<Message>
    /** The last messages of the whole inbox, whatever their address (to see what else arrived). */
    messages: () => Promise<MessagePage>
}

type TestFixtures = { inbox: TestInbox; authenticators: TestAuthenticators }
type WorkerFixtures = { facteur: Facteur; facteurInbox: Inbox }

/**
 * One value for the whole run. The runner loads the test files before it starts the workers, which
 * inherit its environment: the first load sets the variable and every worker reads the same one. A
 * worker that finds it empty (a runner that did not load this module) falls back to its own start.
 */
const runId = (process.env.FACTEUR_RUN ??= Date.now().toString(36))

export const test = base.extend<TestFixtures, WorkerFixtures>({
    // The client, one per worker.
    facteur: [
        // Playwright reads the fixtures a function needs from its first parameter, which must be a destructuring.
        // eslint-disable-next-line no-empty-pattern
        async ({}, use) => {
            await use(new Facteur())
        },
        { scope: 'worker' },
    ],

    // The inbox of the worker. `FACTEUR_INBOX` names an existing one, so every worker reuses it instead of opening its own.
    // Without it, the worker opens an inbox (in `FACTEUR_WORKSPACE`, or the default workspace) and deletes it at the end.
    facteurInbox: [
        async ({ facteur }, use, workerInfo) => {
            const existing = process.env.FACTEUR_INBOX
            if (existing) {
                const found = (await facteur.inboxes.list()).find((one) => one.id === existing)
                if (!found) {
                    throw new Error(`FACTEUR_INBOX names ${existing}, which this key does not reach. Check the id on the inbox screen, or widen the key's workspaces.`)
                }
                await use(found)
                return
            }

            const opened = await facteur.inboxes.create({
                name: `playwright ${runId} w${workerInfo.workerIndex}`,
                workspace: process.env.FACTEUR_WORKSPACE,
            })
            try {
                await use(opened)
            } finally {
                await facteur.inboxes.delete(opened.id as string).catch(() => undefined)
            }
        },
        { scope: 'worker' },
    ],

    inbox: async ({ facteur, facteurInbox }, use, testInfo) => {
        const tag = tagFor({ titlePath: testInfo.titlePath, title: testInfo.title, parallelIndex: testInfo.parallelIndex, retry: testInfo.retry, runId })
        const startedAt = Date.now()
        const inboxId = facteurInbox.id as string
        let latest: Message | null = null

        await use({
            id: inboxId,
            domain: facteurInbox.domain as string,
            tag,
            get latest() {
                return latest
            },
            address: (local = 'test') => addressFor(facteurInbox, tag, { local }),
            async waitFor(criteria = {}) {
                const { timeout, ...search } = criteria
                const wait = boundedWait(testInfo, startedAt, timeout)
                // `+<tag>@` and not the bare tag: a tag that is the start of another tag does not match it.
                const found = await facteur.messages.waitFor({ ...search, inbox: inboxId, sentTo: `+${tag}@`, timeout: wait })
                // The search carries the bodies and the headers, as the read of one message does: no second call.
                latest = found
                await attach(testInfo, found)
                return found
            },
            messages: () => facteur.inboxes.messages(inboxId, { limit: 20 }),
        })
    },

    // The codes of the authenticators Facteur keeps, through the worker's client: a code handed out in this worker is
    // never handed out again, so a test that enrols and then signs in gets two different codes.
    authenticators: async ({ facteur }, use) => {
        await use(authenticatorsOf(facteur))
    },
})

/** The message, in the report: its JSON and the source of its HTML body, never a rendered page (see `reportAttachments`). */
async function attach(testInfo: TestInfo, message: Message): Promise<void> {
    for (const { name, contentType, body } of reportAttachments(message)) {
        await testInfo.attach(name, { contentType, body })
    }
}
