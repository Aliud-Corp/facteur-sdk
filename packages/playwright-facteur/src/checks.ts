import type { Message, MessageChecks } from '@facteur-eu/sdk'

export type Check = { pass: boolean; message: () => string }

/** The code of the message: any, or the expected one. A message refused at reception (`quota_exceeded`) has no code to read. */
export function otpCheck(message: Message, expected?: string): Check {
    if (message.status !== 'parsed') {
        return { pass: false, message: () => `the message is ${message.status ?? 'in an unknown state'}: it was refused, and nothing derived from its body was kept` }
    }
    const found = message.otp ?? null
    return {
        pass: expected === undefined ? found !== null : found === expected,
        message: () => (expected === undefined ? `expected a one-time code, the message carries ${found ?? 'none'}` : `expected the code ${expected}, the message carries ${found ?? 'none'}`),
    }
}

/** The links of a message are strings (the API's `links`), compared by inclusion. */
export function linkCheck(message: Message, fragment: string): Check {
    const links = message.links ?? []
    return {
        pass: links.some((link) => link.includes(fragment)),
        message: () => `expected a link containing ${fragment}, the message carries ${links.length > 0 ? links.join(', ') : 'no link'}`,
    }
}

/** A real attachment, any or by name. Embedded images are another list (`inlines`) and never count. */
export function attachmentCheck(message: Message, fileName?: string): Check {
    const names = (message.attachments ?? []).map((one) => one.fileName)
    return {
        pass: fileName === undefined ? names.length > 0 : names.includes(fileName),
        message: () => `expected ${fileName ?? 'an attachment'}, the message carries ${names.length > 0 ? names.join(', ') : 'none'} (embedded images are never counted)`,
    }
}

/**
 * DMARC passes: SPF or DKIM is valid for the domain the reader sees. Checks that say nothing (`not_checked`, a raw message that is gone,
 * a DNS server that did not answer) fail: an unknown is never a success.
 */
export function authenticationCheck(checks: MessageChecks): Check {
    const found = checks.authentication
    if (!found) return { pass: false, message: () => `the authentication of the message is not known (state: ${checks.state ?? 'unknown'})` }
    const dkim = found.dkim.length > 0 ? found.dkim.map((one) => (one.reason ? `${one.result} (${one.reason})` : one.result)).join(', ') : 'none'
    return {
        pass: found.dmarc.result === 'pass',
        message: () => `expected DMARC to pass for ${found.dmarc.domain ?? 'the sender'}: DMARC ${found.dmarc.result}, SPF ${found.spf.result}, DKIM ${dkim}`,
    }
}

/** No accessibility rule broken. HTML that was not read fails: nothing was looked at. */
export function accessibilityCheck(checks: MessageChecks): Check {
    const found = checks.accessibility
    if (!found?.checked) return { pass: false, message: () => `the accessibility of the message was not checked (${found?.skipped ?? checks.state ?? 'unknown'})` }
    return {
        pass: found.issues.length === 0,
        message: () => `expected no accessibility mistake, found ${found.issues.map((one) => `${one.rule} x${one.count} (WCAG ${one.criterion}): ${one.elements[0] ?? ''}`).join('; ') || 'none'}`,
    }
}

/** No link answered as broken. The links must have been visited: without `messages.checkLinks`, this fails. */
export function brokenLinkCheck(checks: MessageChecks): Check {
    if (checks.linksState !== 'done') return { pass: false, message: () => 'the links were not visited: call facteur.messages.checkLinks(id) and give its answer to this assertion' }
    const broken = (checks.links ?? []).filter((link) => link.outcome === 'broken')
    return {
        pass: broken.length === 0,
        message: () => `expected no broken link, found ${broken.map((link) => `${link.url} (${link.httpStatus ?? 'no status'})`).join(', ') || 'none'}`,
    }
}
