import AsyncStorage from "@react-native-async-storage/async-storage";
import { signOut } from "firebase/auth";
import { auth } from "@/config/firebase";

export { purgeDeletedUploads as purgeDeletedAccountUploads } from "@/data/upload-queue-store";

export async function clearDeviceData(
	_destination = "/login",
	_deletedUid?: string,
): Promise<void> {
	await AsyncStorage.clear();
	await signOut(auth);
}
