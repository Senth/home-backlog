import { httpsCallable } from "firebase/functions";
import { functions } from "@/config/firebase";
import { purgeDeletedAccountUploads } from "@/data/device-data";
import { withOutboxLock } from "@/data/outbox-store";
import {
	beginAccountDeletion,
	cancelAccountDeletion,
	pendingAccountDeletions,
} from "@/data/upload-queue-store";
import {
	type AccountDeletionPlan,
	accountDeletionKeyPrefix,
} from "@/models/account-deletion";

export function deleteAccount(dryRun: true): Promise<AccountDeletionPlan>;
export function deleteAccount(
	dryRun: false,
	uid: string,
	shown: AccountDeletionPlan,
): Promise<AccountDeletionPlan>;
export async function deleteAccount(
	dryRun: boolean,
	uid?: string,
	shown?: AccountDeletionPlan,
): Promise<AccountDeletionPlan> {
	const call = httpsCallable<
		{
			dryRun: boolean;
			uid?: string;
			deletionReceipt?: string;
			expected?: Pick<
				AccountDeletionPlan["homes"][number],
				"homeId" | "outcome" | "privateCardsDeleted"
			>[];
		},
		AccountDeletionPlan
	>(functions, "deleteAccount", { timeout: 540_000 });
	if (dryRun || !uid || !shown) return (await call({ dryRun })).data;
	const expected = shown.homes.map(
		({ homeId, outcome, privateCardsDeleted }) => ({
			homeId,
			outcome,
			privateCardsDeleted,
		}),
	);
	return withOutboxLock(`${accountDeletionKeyPrefix}${uid}`, async () => {
		const intent = await beginAccountDeletion(uid).catch(() => undefined);
		if (!intent) return (await call({ dryRun, uid, expected })).data;
		const { receipt, fresh } = intent;
		try {
			return (await call({ dryRun, uid, expected, deletionReceipt: receipt }))
				.data;
		} catch (reason) {
			const failure = reason as { code?: string; message?: string };
			if (
				fresh &&
				failure.code === "functions/failed-precondition" &&
				["blocked", "recent-login", "count-changed"].includes(
					failure.message ?? "",
				)
			) {
				await cancelAccountDeletion(uid, receipt).catch(() => {});
			}
			throw reason;
		}
	});
}

export async function resumeAccountDeletion(): Promise<void> {
	const check = httpsCallable<
		{ uid: string; checkDeletionReceipt: string },
		boolean
	>(functions, "deleteAccount", { timeout: 15_000 });
	for (const { uid, receipt } of await pendingAccountDeletions()) {
		const result = await check({ uid, checkDeletionReceipt: receipt }).catch(
			() => undefined,
		);
		if (result?.data === true)
			await purgeDeletedAccountUploads(uid).catch(() => {});
	}
}
