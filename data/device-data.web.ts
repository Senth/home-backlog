import AsyncStorage from "@react-native-async-storage/async-storage";
import { signOut } from "firebase/auth";
import { clearIndexedDbPersistence, terminate } from "firebase/firestore";
import { auth, db } from "@/config/firebase";
import * as uploads from "@/data/upload-queue-store";
import { accountDeletionKeyPrefix } from "@/models/account-deletion";
import { uploadQueueKey } from "@/models/upload-queue";

export async function purgeDeletedAccountUploads(uid: string): Promise<void> {
	await uploads.purgeDeletedUploads(uid);
	if (typeof window.BroadcastChannel === "function") {
		const channel = new window.BroadcastChannel(uploadQueueKey(uid));
		channel.postMessage(null);
		channel.close();
	}
}

export async function clearDeviceData(
	destination = "/login",
	deletedUid?: string,
): Promise<void> {
	if (deletedUid) await purgeDeletedAccountUploads(deletedUid);
	const keys = await AsyncStorage.getAllKeys();
	await AsyncStorage.removeMany(
		keys.filter((key) => !key.startsWith(accountDeletionKeyPrefix)),
	);
	await terminate(db);
	await clearIndexedDbPersistence(db);
	await signOut(auth);
	window.location.replace(destination);
}
