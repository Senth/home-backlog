import AsyncStorage from "@react-native-async-storage/async-storage";
import { signOut } from "firebase/auth";
import { auth } from "@/config/firebase";

export { purgeDeletedUploads as purgeDeletedAccountUploads } from "@/data/upload-queue-store";

export async function clearDeviceData(
	_destination = "/login",
	deletedUid?: string,
): Promise<void> {
	try {
		await AsyncStorage.clear();
	} catch (error) {
		if (!deletedUid) throw error;
	}
	await signOut(auth);
}
