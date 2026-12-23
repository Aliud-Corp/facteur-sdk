import type { Message, MessageChecks } from '@facteur-eu/sdk'
import { describe, expect, it } from 'vitest'
import { accessibilityCheck, attachmentCheck, authenticationCheck, brokenLinkCheck, linkCheck, otpCheck } from './checks.js'

const parsed: Message = {
    status: 'parsed',
    otp: '482913',
    links: ['https://app.example.test/confirm?token=abc', 'https://example.test/unsubscribe'],
    attachments: [{ id: 'a1', fileName: 'welcome.txt', contentType: 'text/plain', checksum: null, sizeBytes: 3, stored: true }],
    inlines: [{ id: 'i1', fileName: 'logo.png', contentType: 'image/png', contentId: 'logo', sizeBytes: 3 }],
}

describe('otpCheck', () => {
    it('passes on any code, and on the expected one', () => {
        expect(otpCheck(parsed).pass).toBe(true)
        expect(otpCheck(parsed, '482913').pass).toBe(true)
    })

    it('fails on another code and says which one the message carries', () => {
        const check = otpCheck(parsed, '000000')
        expect(check.pass).toBe(false)
        expect(check.message()).toContain('482913')
    })

    it('fails on a refused message, and says why', () => {
        const check = otpCheck({ status: 'quota_exceeded', errorCode: 'PLAN_QUOTA_EXCEEDED' })
        expect(check.pass).toBe(false)
        expect(check.message()).toContain('quota_exceeded')
    })
})

describe('linkCheck', () => {
    it('matches a link by a part of it', () => {
        expect(linkCheck(parsed, 'app.example.test/confirm').pass).toBe(true)
    })

    it('fails on a link the message does not hold and lists the links it holds', () => {
        const check = linkCheck(parsed, 'elsewhere.test')
        expect(check.pass).toBe(false)
        expect(check.message()).toContain('https://example.test/unsubscribe')
    })

    it('fails on a message without links', () => {
        expect(linkCheck({ status: 'parsed' }, 'a').message()).toContain('no link')
    })
})

describe('attachmentCheck', () => {
    it('matches any attachment, or one by name', () => {
        expect(attachmentCheck(parsed).pass).toBe(true)
        expect(attachmentCheck(parsed, 'welcome.txt').pass).toBe(true)
    })

    it('does not count an embedded image', () => {
        expect(attachmentCheck(parsed, 'logo.png').pass).toBe(false)
        expect(attachmentCheck({ status: 'parsed', inlines: parsed.inlines }).pass).toBe(false)
    })
})

const checked: MessageChecks = {
    state: 'done',
    authentication: {
        spf: { result: 'pass', domain: 'acme.test' },
        dkim: [{ result: 'fail', domain: 'acme.test', selector: 's1', reason: 'body_changed' }],
        dmarc: { result: 'pass', domain: 'acme.test', policy: 'reject', spfAligned: true, dkimAligned: false },
    },
    accessibility: { checked: true, skipped: null, issues: [] },
    spam: null,
    linksState: 'done',
    links: [{ url: 'https://acme.test/', outcome: 'ok', httpStatus: 200, reason: null }],
}

describe('the checks of a message', () => {
    it('passes on a message that is right', () => {
        expect(authenticationCheck(checked).pass).toBe(true)
        expect(accessibilityCheck(checked).pass).toBe(true)
        expect(brokenLinkCheck(checked).pass).toBe(true)
    })

    it('fails on what is wrong, and names it', () => {
        const failed = authenticationCheck({ ...checked, authentication: { ...checked.authentication!, dmarc: { ...checked.authentication!.dmarc, result: 'fail' } } })
        expect(failed.pass).toBe(false)
        expect(failed.message()).toContain('fail (body_changed)')
        const image = accessibilityCheck({ ...checked, accessibility: { checked: true, skipped: null, issues: [{ rule: 'image_alt', criterion: '1.1.1', severity: 'serious', count: 2, elements: ['<img src="a.png">'] }] } })
        expect(image.pass).toBe(false)
        expect(image.message()).toContain('image_alt x2 (WCAG 1.1.1): <img src="a.png">')
        const link = brokenLinkCheck({ ...checked, links: [{ url: 'https://acme.test/gone', outcome: 'broken', httpStatus: 404, reason: null }] })
        expect(link.pass).toBe(false)
        expect(link.message()).toContain('https://acme.test/gone (404)')
    })

    it('never passes on what nobody checked', () => {
        const unknown: MessageChecks = { state: 'not_checked', authentication: null, accessibility: null, spam: null, linksState: 'not_requested', links: [] }
        expect(authenticationCheck(unknown).pass).toBe(false)
        expect(accessibilityCheck(unknown).pass).toBe(false)
        expect(accessibilityCheck({ ...checked, accessibility: { checked: false, skipped: 'no_html', issues: [] } }).pass).toBe(false)
        expect(brokenLinkCheck(unknown).pass).toBe(false)
    })
})
