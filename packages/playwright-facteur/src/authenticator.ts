import type { Facteur, FreshCodeOptions } from '@facteur-eu/sdk'

export type AuthenticatorCodeOptions = FreshCodeOptions & {
    /** The slug of the workspace that keeps the authenticator. Defaults to `FACTEUR_WORKSPACE`. */
    workspace?: string
}

/** What a test holds to type the code of a two-factor login. */
export type TestAuthenticators = {
    /**
     * A code to type now, from an authenticator Facteur keeps: the current one when it has five seconds left and was not
     * handed out before in this worker, otherwise the next one, once its window opens.
     */
    code: (id: string, options?: AuthenticatorCodeOptions) => Promise<string>
}

/** The codes of the authenticators, through the worker's client: the codes it handed out are never handed out again. */
export function authenticatorsOf(facteur: Pick<Facteur, 'authenticators'>, defaultWorkspace = process.env.FACTEUR_WORKSPACE): TestAuthenticators {
    return {
        code: (id, options = {}) => {
            const { workspace = defaultWorkspace, ...fresh } = options
            if (!workspace) {
                return Promise.reject(
                    new Error('An authenticator belongs to a workspace. Set FACTEUR_WORKSPACE to its slug, or pass `workspace` to authenticators.code().'),
                )
            }
            return facteur.authenticators.freshCode(workspace, id, fresh)
        },
    }
}
