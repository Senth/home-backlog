import { useRouter } from "expo-router";
import { type Ref, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { View, type ViewInstance } from "react-native";
import { Button, Text } from "react-native-paper";
import { DeleteHomeDialog } from "@/components/homes/DeleteHomeDialog";
import { RemoveMemberDialog } from "@/components/homes/RemoveMemberDialog";
import { useUploadQueue } from "@/contexts/UploadQueueContext";
import { type Home, isLastOwner } from "@/models/home";
import { useAppTheme } from "@/theme";
import { space, touchTarget } from "@/theme/tokens";

const leaveDialogTestID = "leave-home-dialog";

interface DangerZoneProps {
	home: Home;
	myUid: string;
	onLeaving: (leaving: boolean) => void;
}

export function DangerZone({ home, myUid, onLeaving }: DangerZoneProps) {
	const { t } = useTranslation();
	const theme = useAppTheme();
	const router = useRouter();
	const { removeHome } = useUploadQueue();

	const [confirmLeave, setConfirmLeaveState] = useState(false);
	const setConfirmLeave = (open: boolean) => {
		setConfirmLeaveState(open);
		onLeaving(open);
	};
	const [confirmDelete, setConfirmDeleteState] = useState(false);
	const setConfirmDelete = (open: boolean) => {
		setConfirmDeleteState(open);
		onLeaving(open);
	};
	const leaveButtonRef = useRef<ViewInstance | null>(null);
	const deleteButtonRef = useRef<ViewInstance | null>(null);

	const trapped = isLastOwner(home, myUid);

	const leaveHome = (confirmed: boolean) => {
		if (!confirmed) return router.replace("/homes");
		removeHome(home.id)
			.catch((reason) => {
				console.error("Could not clear this home's uploads:", reason);
			})
			.finally(() => router.replace("/homes"));
	};

	return (
		<View style={{ gap: space.sm }}>
			<Button
				ref={leaveButtonRef as Ref<typeof View>}
				mode="text"
				icon="exit-to-app"
				onPress={() => setConfirmLeave(true)}
				disabled={trapped}
				textColor={theme.colors.error}
				contentStyle={{ minHeight: touchTarget }}
			>
				{t("manageHome.leave")}
			</Button>
			{trapped ? (
				<Text
					variant="bodySmall"
					style={{
						color: theme.colors.onSurfaceVariant,
						textAlign: "center",
					}}
				>
					{t("members.lastAdmin")}
				</Text>
			) : null}

			{home.members[myUid] === "owner" ? (
				<Button
					ref={deleteButtonRef as Ref<typeof View>}
					mode="text"
					icon="delete-outline"
					onPress={() => setConfirmDelete(true)}
					textColor={theme.colors.error}
					contentStyle={{ minHeight: touchTarget }}
				>
					{t("manageHome.delete")}
				</Button>
			) : null}

			<RemoveMemberDialog
				visible={confirmLeave}
				onDismiss={() => setConfirmLeave(false)}
				onDone={leaveHome}
				homeId={home.id}
				uid={myUid}
				leaving
				title={t("manageHome.leaveTitle", { home: home.name })}
				testID={leaveDialogTestID}
				returnFocusTo={leaveButtonRef}
			/>

			<DeleteHomeDialog
				visible={confirmDelete}
				onDismiss={() => setConfirmDelete(false)}
				onDone={leaveHome}
				home={home}
				myUid={myUid}
				returnFocusTo={deleteButtonRef}
			/>
		</View>
	);
}
