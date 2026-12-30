/** Remote error reporting is intentionally disconnected in Tesseracq Relay.
 * User-facing errors are handled by each action and by the error boundary.
 * Keep these signatures so normal local error handling never enables transport.
 */
export function isCancellationError(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'Canceled' && reason.message === 'Canceled';
}
export function reportError(_kind: string, _message: string, _stack?: string): void {}
export function reportInvokeFailure(_kind: string, _err: unknown): void {}
