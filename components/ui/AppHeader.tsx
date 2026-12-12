import {
	type ComponentProps,
	type ReactNode,
	type RefObject,
	useCallback,
	useId,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
	type LayoutChangeEvent,
	useWindowDimensions,
	View,
	type ViewInstance,
} from "react-native";
import { Appbar, Menu, Text } from "react-native-paper";
import { AppMenu } from "@/components/ui/AppMenu";
import { useTabTrap } from "@/hooks/use-modal-focus";
import { visibleAppBarActions } from "@/models/app-bar";
import { useAppTheme } from "@/theme";
import {
	appBarActionPitch,
	appBarStackBreakpoint,
	appBarTitleMin,
	compactBreakpoint,
	size,
	space,
	touchTarget,
	touchTargetStyle,
} from "@/theme/tokens";

export interface AppHeaderAction {
	key: string;
	icon: ComponentProps<typeof Appbar.Action>["icon"];
	label: string;
	onPress: () => void;
	anchorRef?: RefObject<ViewInstance | null>;
}

interface AppHeaderProps {
	title: string;
	leading?: ReactNode;
	children?: ReactNode;
	actions?: readonly AppHeaderAction[];
	trailing?: ReactNode;
	subtitle?: ReactNode;
	titleVariant?: ComponentProps<typeof Text>["variant"];
	style?: ComponentProps<typeof Appbar.Header>["style"];
}

export function AppHeader({
	title,
	leading,
	children,
	actions,
	trailing,
	subtitle,
	titleVariant,
	style,
}: AppHeaderProps) {
	const { width } = useWindowDimensions();
	const theme = useAppTheme();
	const stacked = width < appBarStackBreakpoint;
	const variant = titleVariant ?? (stacked ? "headlineSmall" : "titleLarge");
	const titleContent = (
		<Text
			variant={variant}
			style={{ color: theme.colors.onSurface, flexShrink: 1 }}
			accessible
			accessibilityRole="header"
			testID="app-header-title"
		>
			{title}
		</Text>
	);
	const headerTitle = (
		<Appbar.Content
			style={{
				minWidth:
					actions !== undefined && !stacked ? appBarTitleMin : space.none,
			}}
			title={
				subtitle === undefined ? (
					titleContent
				) : (
					<View style={{ flexShrink: 1, minWidth: space.none }}>
						{titleContent}
						{subtitle}
					</View>
				)
			}
		/>
	);

	return (
		<Appbar.Header
			mode={stacked ? "medium" : "small"}
			testID="app-header"
			style={[
				{
					height: "auto",
					minHeight: stacked ? size.appBarMedium : size.appBarSmall,
					flexShrink: 0,
					paddingVertical: stacked ? space.none : space.sm,
				},
				style,
			]}
		>
			{actions === undefined ? (
				leading
			) : (
				<AppHeaderControls
					windowWidth={width}
					leading={leading}
					title={stacked ? undefined : headerTitle}
					actions={actions}
					trailing={trailing}
				>
					{children}
				</AppHeaderControls>
			)}
			{(actions === undefined || stacked) && headerTitle}
			{actions === undefined && children}
			{actions === undefined && trailing}
		</Appbar.Header>
	);
}

function measureWidth(setWidth: (width: number) => void) {
	return (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width);
}

function AppHeaderControls({
	windowWidth,
	leading,
	title,
	children,
	actions,
	trailing,
}: Pick<AppHeaderProps, "leading" | "children" | "trailing"> & {
	windowWidth: number;
	title?: ReactNode;
	actions: readonly AppHeaderAction[];
}) {
	const desktop = windowWidth >= compactBreakpoint;
	const hasChildren = Boolean(children);
	const [hadChildren, setHadChildren] = useState(hasChildren);
	const [rowWidth, setRowWidth] = useState<number>();
	const [leadingWidth, setLeadingWidth] = useState<number>();
	const [childrenWidth, setChildrenWidth] = useState<number>();
	const [trailingWidth, setTrailingWidth] = useState<number>();
	if (hasChildren !== hadChildren) {
		setHadChildren(hasChildren);
		setChildrenWidth(undefined);
	}

	const ready =
		!desktop ||
		(rowWidth !== undefined &&
			(!leading || leadingWidth !== undefined) &&
			(!hasChildren || childrenWidth !== undefined) &&
			(!trailing || trailingWidth !== undefined));
	const roomBeforeTrailing =
		(rowWidth ?? windowWidth - 2 * space.xs) -
		(leading ? (leadingWidth ?? appBarActionPitch) : 0) -
		(title ? appBarTitleMin : 0) -
		(hasChildren ? (childrenWidth ?? 0) : 0);
	const trailingMin = touchTarget + space.xs;
	const trailingMax = Math.max(
		trailingMin,
		roomBeforeTrailing - (actions.length > 0 ? appBarActionPitch : 0),
	);
	const room =
		roomBeforeTrailing -
		(trailing ? Math.min(trailingWidth ?? trailingMin, trailingMax) : 0);
	const visible = ready ? visibleAppBarActions(room, actions.length) : 0;

	return (
		<View
			testID="app-header-controls"
			onLayout={measureWidth(setRowWidth)}
			style={{
				flex: 1,
				flexDirection: "row",
				alignItems: "center",
				minWidth: space.none,
			}}
		>
			{leading && (
				<View
					testID="app-header-leading"
					onLayout={measureWidth(setLeadingWidth)}
				>
					{leading}
				</View>
			)}
			{title ?? <View style={{ flex: 1 }} />}
			{children && (
				<View
					testID="app-header-children"
					onLayout={measureWidth(setChildrenWidth)}
					style={{ flexDirection: "row", alignItems: "center" }}
				>
					{children}
				</View>
			)}
			{actions.slice(0, visible).map((action) => (
				<View key={action.key} ref={action.anchorRef}>
					<Appbar.Action
						icon={action.icon}
						accessibilityLabel={action.label}
						onPress={action.onPress}
						style={touchTargetStyle}
					/>
				</View>
			))}
			{ready && visible < actions.length && (
				<AppHeaderOverflow actions={actions.slice(visible)} />
			)}
			{trailing && (
				<View
					testID="app-header-trailing"
					onLayout={measureWidth(setTrailingWidth)}
					style={{
						maxWidth: trailingMax,
						flexShrink: ready ? 0 : 1,
					}}
				>
					{trailing}
				</View>
			)}
		</View>
	);
}

function AppHeaderOverflow({
	actions,
}: {
	actions: readonly AppHeaderAction[];
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const dismiss = useCallback(() => setOpen(false), []);
	const menuID = useId();
	useTabTrap(open, menuID);

	return (
		<AppMenu
			visible={open}
			onDismiss={dismiss}
			overlayAccessibilityLabel={t("common.closeMenu")}
			anchor={
				<View
					ref={(instance) => {
						for (const { anchorRef } of actions) {
							if (anchorRef) anchorRef.current = instance;
						}
					}}
				>
					<Appbar.Action
						icon="dots-vertical"
						accessibilityLabel={t("common.moreActions")}
						accessibilityState={{ expanded: open }}
						onPress={() => setOpen(true)}
						style={touchTargetStyle}
					/>
				</View>
			}
		>
			<View testID={menuID}>
				{actions.map((action) => (
					<Menu.Item
						key={action.key}
						leadingIcon={action.icon}
						title={action.label}
						onPress={() => {
							dismiss();
							action.onPress();
						}}
					/>
				))}
			</View>
		</AppMenu>
	);
}
