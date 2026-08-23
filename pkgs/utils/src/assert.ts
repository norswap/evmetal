/** A runtime assertion failed. */
export class AssertionError extends Error {
    // biome-ignore lint/complexity/noBannedTypes: must have explicit type for isolated declaration
    readonly tag: Symbol = Symbol("AssertionError")
}

/** If the boolean condition fails, throws an {@link AssertionError} with the optional message. */
export function assert(condition: boolean | (() => boolean), message?: string): void {
    const succeeds = typeof condition === "function" ? condition() : condition
    if (!succeeds) throw new AssertionError(message)
}
