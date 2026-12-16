/**
 * The app's entry point, ahead of `expo-router/entry`.
 *
 * The warning filter installs before Expo Router so it catches framework
 * warnings from imports. The offline Firestore error filter installs after
 * Expo Router so it catches the diagnostic before Expo's LogBox.
 */
import { installOfflineFirestoreErrorFilter } from "@/utils/dev-console";

import "expo-router/entry";

installOfflineFirestoreErrorFilter();
