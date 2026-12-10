import { describe, expect, it, vi } from 'vitest'
import { authenticatorsOf } from './authenticator.js'

const facteurWith = (freshCode = vi.fn(async () => '123456')) => ({ facteur: { authenticators: { freshCode } } as never, freshCode })

describe('authenticatorsOf', () => {
    it('asks the SDK for a fresh code in the workspace of FACTEUR_WORKSPACE', async () => {
        const { facteur, freshCode } = facteurWith()

        expect(await authenticatorsOf(facteur, 'staging').code('a1')).toBe('123456')
        expect(freshCode).toHaveBeenCalledWith('staging', 'a1', {})
    })

    it('takes another workspace and the options of a fresh code', async () => {
        const { facteur, freshCode } = facteurWith()

        await authenticatorsOf(facteur, 'staging').code('a1', { workspace: 'prod-like', minValidityMs: 10_000, usedCode: '000111' })

        expect(freshCode).toHaveBeenCalledWith('prod-like', 'a1', { minValidityMs: 10_000, usedCode: '000111' })
    })

    it('says how to name the workspace when none is set, and calls nothing', async () => {
        const { facteur, freshCode } = facteurWith()

        await expect(authenticatorsOf(facteur, undefined).code('a1')).rejects.toThrow(/FACTEUR_WORKSPACE/)
        expect(freshCode).not.toHaveBeenCalled()
    })
})
