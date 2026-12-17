import { Redirect, Stack } from "expo-router";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Account deletion, outside `(app)` so that opening it unmounts the outbox, the
 * upload queue and every board screen still stacked under it.
 */
export default function AccountLayout() {
	const { user } = useAuth();

	if (!user) return <Redirect href="/(auth)/login" />;

	return <Stack screenOptions={{ headerShown: false }} />;
}
