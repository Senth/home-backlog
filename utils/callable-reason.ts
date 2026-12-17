/**
 * The reason a callable refused with `failed-precondition`, such as
 * `count-changed`. The Functions SDK appends the HTTP status to the message,
 * so `count-changed` arrives as `count-changed [400]`.
 */
export function callableReason(reason: unknown): string | undefined {
	const { code, message } = (reason ?? {}) as {
		code?: unknown;
		message?: unknown;
	};
	if (code !== "functions/failed-precondition" || typeof message !== "string")
		return undefined;
	return message.replace(/ \[\d+\]$/, "");
}
