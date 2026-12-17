const httpStatus = {
	"failed-precondition": 400,
	"permission-denied": 403,
	internal: 500,
	unavailable: 503,
} as const;

/** A callable refusal as the Functions SDK throws it, HTTP status suffix and all. */
export function callableError(
	code: keyof typeof httpStatus,
	message: string,
	details?: unknown,
): Error {
	const { FunctionsError } =
		jest.requireActual<typeof import("firebase/functions")>(
			"firebase/functions",
		);
	return new FunctionsError(code, `${message} [${httpStatus[code]}]`, details);
}
