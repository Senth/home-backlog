import { View } from "react-native";
import { ActivityIndicator, Text } from "react-native-paper";
import { useAppTheme } from "@/theme";
import { space } from "@/theme/tokens";

export function CountingLine({ label }: { label: string }) {
	const theme = useAppTheme();

	return (
		<View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
			<ActivityIndicator size="small" color={theme.colors.onSurfaceVariant} />
			<Text
				variant="bodyMedium"
				style={{ color: theme.colors.onSurfaceVariant }}
			>
				{label}
			</Text>
		</View>
	);
}
