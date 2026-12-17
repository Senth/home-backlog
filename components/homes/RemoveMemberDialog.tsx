import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { View, type ViewInstance } from "react-native";
import { Text } from "react-native-paper";
import { CountingLine } from "@/components/homes/CountingLine";
import { ConfirmDialog } from "@/components/ui/AppDialog";
import { countPrivateCards, hasLeft, removeMember } from "@/data/homes";
import { useCountedAction } from "@/hooks/use-counted-action";
import { space } from "@/theme/tokens";

interface RemoveMemberDialogProps {
	visible: boolean;
	onDismiss: () => void;
	onDone: (confirmed: boolean) => void;
	homeId: string;
	uid: string;
	leaving: boolean;
	title: string;
	testID: string;
	returnFocusTo?: RefObject<ViewInstance | null>;
}

export function RemoveMemberDialog({
	visible,
	onDismiss,
	onDone,
	homeId,
	uid,
	leaving,
	title,
	testID,
	returnFocusTo,
}: RemoveMemberDialogProps) {
	const { t } = useTranslation();
	const { state, confirm, retry } = useCountedAction({
		visible,
		count: () => countPrivateCards(homeId, uid),
		run: (count) => removeMember(homeId, uid, count),
		finished: () => hasLeft(homeId, uid, leaving),
		onDone,
	});

	const body = t(leaving ? "manageHome.leaveBody" : "members.removeBody");
	const lastAdmin = state.status === "failed" && state.reason === "last-admin";
	const retryable =
		state.status === "offline" || (state.status === "failed" && !lastAdmin);

	let content = body;
	if (state.status === "ready" || state.status === "working")
		content = `${body} ${t(leaving ? "manageHome.leaveCount" : "members.removeCount", { count: state.count.privateCards })}`;
	if (state.status === "offline")
		content = t(leaving ? "manageHome.leaveOffline" : "members.removeOffline");

	let note: string | null = null;
	if (state.status === "ready" && state.changed)
		note = t("members.countChanged");
	if (state.status === "failed")
		note = lastAdmin
			? t("members.lastAdmin")
			: state.reason === "count"
				? t("members.countFailed")
				: t("error.saveFailed");

	return (
		<ConfirmDialog
			visible={visible}
			onDismiss={onDismiss}
			onConfirm={retryable ? retry : confirm}
			title={title}
			confirmLabel={
				retryable
					? t("common.retry")
					: t(leaving ? "manageHome.leave" : "members.remove")
			}
			destructive={!retryable}
			loading={state.status === "working"}
			confirmDisabled={state.status === "counting" || lastAdmin}
			testID={testID}
			returnFocusTo={returnFocusTo}
		>
			<View style={{ gap: space.md }}>
				<Text variant="bodyMedium">{content}</Text>
				{state.status === "counting" ? (
					<CountingLine
						label={t(
							leaving ? "manageHome.leaveCounting" : "members.removeCounting",
						)}
					/>
				) : null}
				{note ? <Text variant="bodyMedium">{note}</Text> : null}
			</View>
		</ConfirmDialog>
	);
}
