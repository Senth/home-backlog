import { appBarActionPitch } from "@/theme/tokens";

export function visibleAppBarActions(room: number, count: number): number {
	const slots = Math.floor(room / appBarActionPitch);
	return slots >= count ? count : Math.max(slots - 1, 0);
}
