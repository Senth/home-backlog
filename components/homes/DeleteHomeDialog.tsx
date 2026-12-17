import { type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { View, type ViewInstance } from "react-native";
import { Text, TextInput } from "react-native-paper";
import { CountingLine } from "@/components/homes/CountingLine";
import { ConfirmDialog } from "@/components/ui/AppDialog";
import { PaperIcon } from "@/components/ui/PaperIcon";
import { countHomeContents, deleteHome, hasLeft } from "@/data/homes";
import { useCountedAction } from "@/hooks/use-counted-action";
import { formatList } from "@/i18n/format-list";
import { type Home, membersOf, sameHomeName } from "@/models/home";
import { useAppTheme } from "@/theme";
import { icon, space } from "@/theme/tokens";

interface DeleteHomeDialogProps {
	visible: boolean;
	onDismiss: () => void;
	onDone: (confirmed: boolean) => void;
	home: Home;
	myUid: string;
	returnFocusTo?: RefObject<ViewInstance | null>;
}

export function DeleteHomeDialog({
	visible,
	onDismiss,
	onDone,
	home,
	myUid,
	returnFocusTo,
}: DeleteHomeDialogProps) {
	const { t, i18n } = useTranslation();
	const theme = useAppTheme();
	const [typed, setTyped] = useState("");
	const field = useRef<ViewInstance | null>(null);
	const focused = useRef(false);
	const keepFieldInView = () => {
		if (focused.current)
			(field.current as unknown as HTMLElement | null)?.scrollIntoView?.({
				block: "nearest",
			});
	};
	const { state, confirm, retry } = useCountedAction({
		visible,
		count: () => countHomeContents(home.id),
		run: (count) => deleteHome(home.id, typed, count),
		finished: () => hasLeft(home.id, myUid, true),
		onDone,
	});

	useEffect(() => {
		if (!visible) setTyped("");
	}, [visible]);

	const retryable = state.status === "offline" || state.status === "failed";
	const contents =
		state.status === "ready" || state.status === "working" ? state.count : null;
	const fieldLabel = t("manageHome.deleteField", { home: home.name });
	const others = membersOf(home)
		.filter((member) => member.uid !== myUid)
		.map((member) => member.displayName || t("members.unknown"));

	const rows: [string, string][] = [];
	if (contents) {
		if (others.length)
			rows.push([
				"account-multiple-outline",
				t("manageHome.deletePeople", {
					count: others.length,
					names: formatList(others, i18n.language),
				}),
			]);
		if (contents.cards)
			rows.push([
				"card-text-outline",
				t("manageHome.deleteCards", { count: contents.cards }),
			]);
		if (contents.places)
			rows.push([
				"map-marker-outline",
				t("manageHome.deletePlaces", { count: contents.places }),
			]);
		if (contents.files)
			rows.push([
				"paperclip",
				t("manageHome.deleteFiles", { count: contents.files }),
			]);
	}

	return (
		<ConfirmDialog
			visible={visible}
			onDismiss={onDismiss}
			onConfirm={retryable ? retry : confirm}
			title={t("manageHome.deleteTitle", { home: home.name })}
			confirmLabel={
				retryable ? t("common.retry") : t("manageHome.deleteConfirm")
			}
			destructive={!retryable}
			loading={state.status === "working"}
			confirmDisabled={
				!retryable &&
				!(state.status === "ready" && sameHomeName(typed, home.name))
			}
			testID="delete-home-dialog"
			returnFocusTo={returnFocusTo}
		>
			<View style={{ gap: space.md }} onLayout={keepFieldInView}>
				{state.status === "counting" ? (
					<CountingLine label={t("manageHome.deleteCounting")} />
				) : null}
				{state.status === "offline" ? (
					<Text variant="bodyMedium">{t("manageHome.deleteOffline")}</Text>
				) : null}
				{state.status === "failed" ? (
					<Text variant="bodyMedium">
						{t(
							state.reason === "count"
								? "members.countFailed"
								: "error.saveFailed",
						)}
					</Text>
				) : null}
				{rows.length ? (
					<View style={{ gap: space.sm }}>
						{rows.map(([glyph, text]) => (
							<View
								key={glyph}
								style={{
									flexDirection: "row",
									alignItems: "center",
									gap: space.md,
								}}
							>
								<PaperIcon
									name={glyph}
									size={icon.md}
									color={theme.colors.onSurfaceVariant}
								/>
								<Text variant="bodyMedium" style={{ flexShrink: 1 }}>
									{text}
								</Text>
							</View>
						))}
					</View>
				) : null}
				{state.status === "ready" && state.changed ? (
					<Text variant="bodyMedium">{t("members.countChanged")}</Text>
				) : null}
				<Text variant="bodyMedium">{t("manageHome.deleteUndo")}</Text>
				<View ref={field}>
					<TextInput
						mode="outlined"
						label={fieldLabel}
						accessibilityLabel={fieldLabel}
						value={typed}
						onChangeText={setTyped}
						onFocus={() => {
							focused.current = true;
							keepFieldInView();
						}}
						onBlur={() => {
							focused.current = false;
						}}
						autoCapitalize="none"
						autoCorrect={false}
						autoComplete="off"
					/>
				</View>
			</View>
		</ConfirmDialog>
	);
}
