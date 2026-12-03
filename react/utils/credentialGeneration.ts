/**
 * Read and assert the active plugin-realm credential generation.
 *
 * Beaver Local runs a single always-local owner whose generation stays constant
 * for a plugin session (`LocalInstanceOwner`), so this remains a uniform guard
 * for asynchronous UI operations across windows.
 */

export function getCredentialGeneration(): number {
    return Zotero.Beaver?.account?.getGeneration() ?? 0;
}

export function assertCredentialGeneration(generation: number): void {
    if (generation !== getCredentialGeneration()) {
        throw new Error('Account credentials changed while preparing message');
    }
}
