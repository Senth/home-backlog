import type { ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";
import { useWindowDimensions, type ViewInstance } from "react-native";
import { Button, Dialog, Portal, Text } from "react-native-paper";
import { SlimScrollView } from "@/components/ui/SlimScrollView";
import { useModalFocus } from "@/hooks/use-modal-focus";
import { useAppTheme } from "@/theme";
import { contentWidth, space, touchTarget } from "@/theme/tokens";

interface AppDialogProps {
	visible: boolean;
	onDismiss: () => void;
	title: string;
	/** Unique per dialog: the focus trap finds the surface by `${testID}-surface`. */
	testID: string;
	children?: ReactNode;
	/**
	 * The buttons, as an **array** and never a fragment. `Dialog.Actions` clones
	 * each of its children to inject `compact` and the inter-button margin, and a
	 * fragment absorbs both — React then logs "Invalid prop `compact` supplied to
	 * `React.Fragment`" for every dialog the app opens, and Paper's own action
	 * spacing never lands. An array is flattened into real children instead.
	 */
	actions: ReactNode[];
	/** Whatever opened the dialog, so a keyboard user is not dropped on `<body>`. */
	returnFocusTo?: RefObject<ViewInstance | null>;
}

/**
 * Every dialog in the app, with the three things Paper does not do on the web.
 *
 * **Width.** Paper leaves the surface to fill its container, so on a monitor a
 * dialog spans the window. A `space.md` inset on a phone leaves room for six
 * 48dp swatches and their `space.xs` gaps after Paper's content padding;
 * the Material 3 clamp still holds on a monitor. `width: "100%"` instead
 * cancels Paper's own margin.
 *
 * **Focus.** Paper renders into a Portal and leaves focus where it was, so
 * without the trap a dialog is reachable only by tabbing through the screen
 * behind the scrim, and Escape does nothing.
 *
 * **Wrapping actions.** Below ~230 px two labels no longer fit side by side and
 * Paper's row overflows its own card, putting the safe answer off-screen while
 * the destructive one sits square in the middle.
 */
export function AppDialog({
	visible,
	onDismiss,
	title,
	testID,
	children,
	actions,
	returnFocusTo,
}: AppDialogProps) {
	const { t } = useTranslation();
	const { width, height } = useWindowDimensions();

	useModalFocus(visible, `${testID}-surface`, onDismiss, {
		returnFocusTo,
		// Paper hard-codes the scrim's English name and gives `Dialog` no prop
		// to reach it. See `scrim` in `use-modal-focus.web.ts`.
		scrim: { testID: `${testID}-backdrop`, label: t("common.closeDialog") },
	});

	return (
		<Portal>
			<Dialog
				visible={visible}
				onDismiss={onDismiss}
				testID={testID}
				style={{
					alignSelf: "center",
					width: Math.min(width - space.md * 2, contentWidth.dialog),
				}}
			>
				<Dialog.Title>{title}</Dialog.Title>
				<Dialog.Content>
					<SlimScrollView
						keyboardShouldPersistTaps="handled"
						style={{
							maxHeight: height - space.xxl * 5,
							marginRight: -space.md,
						}}
						contentContainerStyle={{ paddingRight: space.md }}
					>
						{children}
					</SlimScrollView>
				</Dialog.Content>
				<Dialog.Actions style={{ gap: space.md, flexWrap: "wrap" }}>
					{actions}
				</Dialog.Actions>
			</Dialog>
		</Portal>
	);
}

interface ConfirmDialogProps {
	visible: boolean;
	onDismiss: () => void;
	onConfirm: () => void;
	title: string;
	body?: string;
	children?: ReactNode;
	confirmLabel: string;
	/** Paints the confirming action in the error color and never as the default. */
	destructive?: boolean;
	loading?: boolean;
	confirmDisabled?: boolean;
	testID: string;
	returnFocusTo?: RefObject<ViewInstance | null>;
}

/**
 * Ask, then act. Used for every step that another person can feel — leaving,
 * removing somebody, withdrawing an invitation, deleting a home.
 *
 * The two answers must not look alike. Paper's default gives both actions
 * `primary`, so the one that cannot be undone reads exactly like the one that
 * does nothing — and it sits on the right, under the thumb.
 */
export function ConfirmDialog({
	visible,
	onDismiss,
	onConfirm,
	title,
	body,
	children,
	confirmLabel,
	destructive = false,
	loading = false,
	confirmDisabled = false,
	testID,
	returnFocusTo,
}: ConfirmDialogProps) {
	const { t } = useTranslation();
	const theme = useAppTheme();

	return (
		<AppDialog
			visible={visible}
			onDismiss={loading ? () => {} : onDismiss}
			title={title}
			testID={testID}
			returnFocusTo={returnFocusTo}
			actions={[
				<Button
					key="cancel"
					mode="text"
					onPress={onDismiss}
					disabled={loading}
					textColor={theme.colors.onSurfaceVariant}
					contentStyle={{ minHeight: touchTarget }}
				>
					{t("common.cancel")}
				</Button>,
				<Button
					key="confirm"
					mode="text"
					onPress={onConfirm}
					loading={loading}
					disabled={loading || confirmDisabled}
					textColor={destructive ? theme.colors.error : theme.colors.primary}
					contentStyle={{ minHeight: touchTarget }}
				>
					{confirmLabel}
				</Button>,
			]}
		>
			{body ? <Text variant="bodyMedium">{body}</Text> : null}
			{children}
		</AppDialog>
	);
}
