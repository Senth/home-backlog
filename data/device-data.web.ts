import AsyncStorage from "@react-native-async-storage/async-storage";
import { signOut } from "firebase/auth";
import { clearIndexedDbPersistence, terminate } from "firebase/firestore";
import { auth, db } from "@/config/firebase";
import { withOutboxLock } from "@/data/outbox-store";
import * as uploads from "@/data/upload-queue-store";
import { uploadQueueKey } from "@/models/upload-queue";

export async function clearDeviceData(
	destination = "/login",
	deletedUid?: string,
): Promise<void> {
	if (deletedUid) {
		const key = uploadQueueKey(deletedUid);
		await withOutboxLock(`${key}:store`, async () => {
			const rows = await uploads.listByUid(deletedUid);
			await Promise.all(rows.map(({ id }) => uploads.delete(id)));
		});
		if (typeof window.BroadcastChannel === "function") {
			const channel = new window.BroadcastChannel(key);
			channel.postMessage(null);
			channel.close();
		}
	}
	await AsyncStorage.clear();
	await terminate(db);
	await clearIndexedDbPersistence(db);
	await signOut(auth);
	window.location.replace(destination);
}
