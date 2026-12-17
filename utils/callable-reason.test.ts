import { initializeApp } from "firebase/app";
import { getFunctions, httpsCallable } from "firebase/functions";
import { callableError } from "@/tests/support/callable-error";
import { callableReason } from "@/utils/callable-reason";

async function refusal(status: string, httpCode: number, message: string) {
	global.fetch = jest.fn().mockResolvedValue({
		status: httpCode,
		json: async () => ({
			error: { status, message, details: { privateCards: 5 } },
		}),
	});
	const app = initializeApp({ projectId: "demo", apiKey: "demo" }, status);
	return httpsCallable(
		getFunctions(app),
		"removeMember",
	)({}).catch((reason: unknown) => reason);
}

it("reads the reason from what the Functions SDK really throws", async () => {
	const thrown = await refusal("FAILED_PRECONDITION", 400, "count-changed");

	expect(thrown).toMatchObject({
		code: "functions/failed-precondition",
		message: "count-changed [400]",
		details: { privateCards: 5 },
	});
	expect(callableReason(thrown)).toBe("count-changed");
	expect(
		callableError("failed-precondition", "count-changed", {
			privateCards: 5,
		}),
	).toMatchObject({
		code: "functions/failed-precondition",
		message: "count-changed [400]",
		details: { privateCards: 5 },
	});
});

it("has no reason for anything but a failed precondition", async () => {
	expect(
		callableReason(await refusal("PERMISSION_DENIED", 403, "count-changed")),
	).toBeUndefined();
	expect(callableReason(new Error("count-changed"))).toBeUndefined();
	expect(callableReason(undefined)).toBeUndefined();
});
