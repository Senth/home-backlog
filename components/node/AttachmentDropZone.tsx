import { Trans, useTranslation } from "react-i18next";
import { Pressable, View } from "react-native";
import { Icon, Text } from "react-native-paper";
import {
	type DropPhase,
	formatBytes,
	maxAttachmentBytes,
} from "@/models/attachment";
import { useAppTheme } from "@/theme";
import { border, icon, radius, space, touchTarget } from "@/theme/tokens";

export function AttachmentDropZone({
	size,
	phase,
	online,
	onPress,
}: {
	size: "large" | "slim";
	phase: DropPhase;
	online: boolean;
	onPress: () => void;
}) {
	const { t, i18n } = useTranslation();
	const theme = useAppTheme();
	const over = phase === "over";
	const armed = phase === "armed";
	const leadColor = over
		? theme.colors.onPrimaryContainer
		: theme.colors.onSurface;
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={t("detail.attachmentsChooseFiles")}
			onPress={onPress}
			style={{
				minHeight: touchTarget,
				borderWidth: border.hairline,
				borderStyle: "dashed",
				borderColor: over ? theme.colors.primary : theme.colors.outline,
				borderRadius: radius.sm,
				backgroundColor: over
					? theme.colors.primaryContainer
					: armed
						? theme.colors.boardColumn
						: undefined,
				padding: size === "large" ? space.lg : space.sm,
			}}
		>
			<View
				style={{
					flexDirection: size === "large" ? "column" : "row",
					alignItems: "center",
					justifyContent: "center",
					gap: size === "large" ? space.md : space.sm,
				}}
			>
				<Icon
					source="tray-arrow-up"
					size={icon.md}
					color={
						over
							? theme.colors.onPrimaryContainer
							: theme.colors.onSurfaceVariant
					}
				/>
				<View
					style={{
						alignItems: size === "large" ? "center" : "flex-start",
						gap: space.xs,
						flexShrink: 1,
					}}
				>
					<Text
						variant="bodyLarge"
						style={{
							color: leadColor,
							fontWeight: over ? "500" : "400",
							textAlign: size === "large" ? "center" : "left",
						}}
					>
						{over ? (
							t("detail.attachmentsDropOver")
						) : armed ? (
							t("detail.attachmentsDropArmed")
						) : (
							<Trans
								i18nKey="detail.attachmentsDrag"
								components={{
									choose: (
										<Text
											style={{
												color: theme.colors.primary,
												textDecorationLine: "underline",
											}}
										>
											{""}
										</Text>
									),
								}}
							/>
						)}
					</Text>
					<Text
						variant="bodySmall"
						style={{
							color: theme.colors.onSurfaceVariant,
							textAlign: size === "large" ? "center" : "left",
						}}
					>
						{online
							? t("detail.attachmentsLimits", {
									limit: formatBytes(maxAttachmentBytes, i18n.language),
								})
							: t("detail.attachmentsOffline")}
					</Text>
				</View>
			</View>
		</Pressable>
	);
}
