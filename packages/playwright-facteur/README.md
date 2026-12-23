# playwright-facteur

Receive email in your Playwright tests. Your application sends a mail to an address of a Facteur inbox, and the test waits for it, reads its code, its links and its attachments, and finds the mail in the Playwright report.

Needs `@playwright/test` 1.60.0 or later, and Node 22 or later. It builds on `@facteur-eu/sdk`.

## Install

```sh
npm install --save-dev playwright-facteur @playwright/test
```

Create an API key in the application, under Settings, API keys. A key that reads and writes mail (`ws:read` and `ws:write`) is enough. Keep it, and the inbox your tests use, in the environment:

```sh
export FACTEUR_API_KEY=fk_...
export FACTEUR_INBOX=<the id of the inbox>
```

## Write a test

Import `test` and `expect` from `playwright-facteur` instead of `@playwright/test`.

```ts
import { expect, test } from 'playwright-facteur'

test('signs up with a confirmation code', async ({ page, inbox }) => {
    await page.goto('/signup')
    await page.getByLabel('Email').fill(inbox.address('signup'))
    await page.getByRole('button', { name: 'Create account' }).click()

    await expect(inbox).toReceiveEmail({ subject: 'confirmation code' })
    await expect(inbox).toHaveLinkTo('/confirm')
    await page.getByLabel('Code').fill(inbox.latest!.otp!)
})
```

`inbox.address('signup')` is an address that belongs to this test alone, such as `signup+sign-up-with-a-confirmation-code-1x2y3z-p0r0-m3k9q@<id>.inbox.facteur.eu`. Your application can send to any address of the inbox without creating anything first, so tests share one inbox and never read each other's mail.

## Fixtures

| Fixture | Scope | What it is |
| --- | --- | --- |
| `inbox` | test | The inbox seen through the address of this test. |
| `facteurInbox` | worker | The inbox of the worker. `FACTEUR_INBOX` names an existing one, so every worker reuses it instead of opening its own. Without it, each worker opens an inbox (in `FACTEUR_WORKSPACE`, or in the default workspace if the key may read the organization) and deletes it when the worker ends. |
| `authenticators` | test | The codes of the authenticators Facteur keeps: `authenticators.code(id)` returns a code to type now. |
| `facteur` | worker | The `Facteur` client of the SDK, with the key from `FACTEUR_API_KEY` and the address from `FACTEUR_BASE_URL`. |

An `inbox` has:

| Member | Does |
| --- | --- |
| `address(local?)` | The address to send the mail under test to. `local` is the text before the `+`, `test` by default. |
| `waitFor(criteria?)` | Waits for a mail sent to this address, attaches it to the report and returns it. The criteria are the SDK's: `subject`, `body`, `sentFrom`, `otp`, `attachmentName`... plus `timeout` in milliseconds. |
| `latest` | The last message `waitFor` returned in this test, or `null`. |
| `messages()` | The last messages of the whole inbox, whatever their address. |
| `tag` | The part after the `+` of the address. |

## Type a two-factor code

When the account under test asks for the code of an authenticator app, keep its secret in Facteur once (with the SDK, `facteur.authenticators.create`), then type the code in the test:

```ts
test('signs in with the second factor', async ({ page, authenticators }) => {
    await page.getByLabel('Code').fill(await authenticators.code(process.env.QA_AUTHENTICATOR!))
})
```

`authenticators.code(id, options?)` reads the authenticator in `FACTEUR_WORKSPACE`, or in `options.workspace`. It returns the current code when it is still accepted for 5 seconds (`minValidityMs`), and otherwise waits for the next window and returns the next code. A code handed out in a worker is never handed out again by that worker, because most services refuse a code the second time. Two workers that sign in to the same account in the same 30 seconds can still get the same code: give each worker its own test account.

## What isolates one test from another

The tag in the address is built from four things:

- the title of the test, and a short hash of its full path (project, file, groups), so two tests with the same title in two files differ;
- the parallel slot, so two tests running at once differ;
- the attempt number, so a test that Playwright replays does not read the mail its first attempt received;
- the run, so a suite that keeps its inbox between runs does not read the mail of the previous run.

## How long a test waits

The plugin searches for the mail every second. A wait lasts as long as what is left of the test's own timeout, less two seconds, with five minutes at most. A key may send 600 requests a minute: past that, the plugin waits the `Retry-After` of the `429` and goes on, so a suite with many workers slows down instead of failing. When the mail does not come, the failure is written by this package, inside the test's timeout, instead of Playwright's message about a slow test:

```
No message matched {"subject":"Your invoice"} at test+<tag>@<id>.inbox.facteur.eu.
Waited 6s. What did arrive: test+<tag>@<id>.inbox.facteur.eu, "Welcome" (parsed).
```

Pass `timeout` to wait less, for example to check that no mail was sent: `await expect(inbox).not.toReceiveEmail({ timeout: 3000 })`.

## Matchers

Each matcher takes a message or an inbox. With an inbox, it reads `inbox.latest`, the last message received in the test.

| Matcher | Passes when |
| --- | --- |
| `toReceiveEmail(criteria?)` | A message matching the criteria reaches the address of the test. |
| `toHaveOtp(code?)` | The message carries a one-time code, or this one. A message refused at reception (`quota_exceeded`, for instance once the welcome pack is used up) fails with a message that says so. |
| `toHaveLinkTo(text)` | A link of the message contains the text. Links are strings. |
| `toHaveAttachment(fileName?)` | The message has an attachment, or one with this name. Embedded images such as a signature logo do not count. |

## Check the message itself

Facteur checks each email it receives: who sent it (SPF, DKIM, DMARC) and the accessibility of its HTML. It visits the links when you ask. Read the checks with the `facteur` fixture, then assert:

```ts
test('the welcome email is right', async ({ facteur, inbox }) => {
    const message = await inbox.waitFor({ subject: 'Welcome' })

    expect(await facteur.messages.checks(message.id!)).toHaveNoAccessibilityIssue()
    expect(await facteur.messages.checkLinks(message.id!)).toHaveNoBrokenLink()
})
```

| Matcher | Passes when |
| --- | --- |
| `toPassAuthentication()` | DMARC passes for the domain of the sender. A test environment often sends unsigned mail: use it where the mail is signed. |
| `toHaveNoAccessibilityIssue()` | No rule found a mistake. The rules find a part of the mistakes, so this does not prove conformance to WCAG. |
| `toHaveNoBrokenLink()` | The links were visited and none is broken. A link Facteur cannot reach, behind a VPN for example, is not broken. |

Checks that could not be made fail these matchers. A visit is a click: links that look made for one person (a confirmation, an unsubscription) are skipped unless you pass `{ includeOneTime: true }`. `checkLinks` needs a key with `ws:write`.

## The report

Each message `waitFor` returns is attached to the test in the report: `facteur-<message id>.json` holds the message as the API returned it, with its extracted code and links, and `facteur-<message id>.html.txt` holds the source of its HTML body, as plain text. The report never renders it: the HTML comes from whoever sent the mail, and a script in it would run in the report's page.

## Environment

| Variable | Use |
| --- | --- |
| `FACTEUR_API_KEY` | The API key. Required. |
| `FACTEUR_INBOX` | The id of the inbox to use. Without it each worker opens its own. |
| `FACTEUR_WORKSPACE` | The slug of the workspace in which workers open their inbox, and where `authenticators.code` reads. |
| `FACTEUR_BASE_URL` | The address of the API. Defaults to `https://api.facteur.eu`. |

## Versions

This package follows semantic versioning. A change that breaks your code only ships in a new major version. It is tested with Playwright 1.60 and accepts any later 1.x release. Playwright 2 will need a new major version of this package.

## Support and security

Version 3.x receives security fixes until 15 November 2031, five years after 3.0.0 was released. Versions 2.0.0, 1.0.0 and 0.0.0 receive none: they target an API that no longer exists. Upgrade to 3.x.

To report a vulnerability, email security@facteur.eu or use the private reporting of the repository, never a public issue. The [security policy](https://github.com/Aliud-Corp/facteur-sdk/blob/main/SECURITY.md) says what happens next. Each [release](https://github.com/Aliud-Corp/facteur-sdk/releases) carries the software bill of materials (CycloneDX) of its version.

## Licence

MIT.
