import type { User } from "firebase/auth";
import {
	addDoc,
	collection,
	collectionGroup,
	type DocumentData,
	deleteDoc,
	deleteField,
	doc,
	FieldPath,
	getDocFromServer,
	getDocs,
	type Query,
	type QueryDocumentSnapshot,
	query,
	serverTimestamp,
	setDoc,
	updateDoc,
	where,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { displayLabel } from "@/auth/display-name";
import { db, functions } from "@/config/firebase";
import { addToSharedRoots } from "@/data/nodes";
import {
	emailHash,
	type Home,
	type Invite,
	type MemberProfile,
	normalizeEmail,
	type Role,
} from "@/models/home";
import { type NewLabelInput, newLabel, toLabels } from "@/models/label";

/**
 * Every Firestore read and write that touches a home.
 *
 * Thin on purpose: the decisions live in `models/home.ts` (what is valid) and in
 * `firestore.rules` (what is permitted). What is here is the shape of the two
 * queries, which is not a detail — each one is chosen so that *every document it
 * can match* is one the caller is allowed to read. Firestore rejects a whole
 * query if any matching document could be denied, so a query that is merely
 * rule-safe still fails.
 */

const homesCollection = "homes";
const invitesCollection = "invites";

function homeRef(homeId: string) {
	return doc(db, homesCollection, homeId);
}

function inviteRef(homeId: string, hash: string) {
	return doc(db, homesCollection, homeId, invitesCollection, hash);
}

export function toHome(snapshot: QueryDocumentSnapshot<DocumentData>): Home {
	const data = snapshot.data();

	return {
		id: snapshot.id,
		name: typeof data.name === "string" ? data.name : "",
		members: (data.members ?? {}) as Record<string, Role>,
		// Absent on a home written before these maps existed, and absent for a
		// member who has not opened the app since. Neither is a broken home.
		memberProfiles: (data.memberProfiles ?? {}) as Record<
			string,
			MemberProfile
		>,
		memberEmailHashes: (data.memberEmailHashes ?? {}) as Record<string, string>,
		// The #100 label definitions, read defensively: a malformed entry is
		// dropped rather than crashing every screen that draws a card.
		labels: toLabels(data),
		attachmentBytes:
			typeof data.attachmentBytes === "number" ? data.attachmentBytes : 0,
		attachmentBytesByUid: (data.attachmentBytesByUid ?? {}) as Record<
			string,
			number
		>,
		createdAt: data.createdAt ?? null,
		createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
	};
}

export function toInvite(
	snapshot: QueryDocumentSnapshot<DocumentData>,
): Invite {
	const data = snapshot.data();

	return {
		// The only place the invitee can learn which home this is: they cannot
		// read the home document, and the query never told them its id.
		homeId: snapshot.ref.parent.parent?.id ?? "",
		emailHash: typeof data.emailHash === "string" ? data.emailHash : "",
		email: typeof data.email === "string" ? data.email : "",
		role: data.role === "owner" ? "owner" : "member",
		// Absent on every invitation written before #102 — which is off, the same
		// as the box the owner did not tick.
		addToAllProjects: data.addToAllProjects === true,
		homeName: typeof data.homeName === "string" ? data.homeName : "",
		invitedByName:
			typeof data.invitedByName === "string" ? data.invitedByName : "",
		createdAt: data.createdAt ?? null,
	};
}

/**
 * The homes I belong to.
 *
 * Provably query-safe: a home I am not in has no `members.<uid>` subfield, so it
 * cannot match, and every document that *can* match satisfies
 * `allow get, list: if memberOfThis()`. Map subfields are indexed automatically,
 * so this needs no composite index, and the listener is as wide as the number of
 * homes one person belongs to — one to three.
 */
export function homesQuery(uid: string): Query<DocumentData> {
	return query(
		collection(db, homesCollection),
		where(new FieldPath("members", uid), "in", ["owner", "member"]),
	);
}

/**
 * My pending invitations, wherever they were sent from.
 *
 * A collection group, because the invitee cannot read the home document and does
 * not know its id, so the invite is unreachable by path — and `documentId()`
 * compares the full document path rather than the last segment, so the hash in
 * the key is not queryable either. Hence `emailHash` as a field.
 *
 * Provably query-safe: every matching document carries my own hash by
 * definition, which is exactly what the collection-group read rule tests.
 *
 * It needs the `emailHash` entry in `firestore.indexes.json`. Firestore's
 * automatic single-field indexes are COLLECTION-scoped, and a collection-group
 * filter needs a COLLECTION_GROUP-scoped one declared. The emulator indexes
 * everything on the fly, so it can never surface the omission — it would appear
 * only in production, as an invitee who can never find an invitation that was
 * really sent. A field override *replaces* automatic indexing for the field, so
 * the two default COLLECTION-scoped indexes are restated there rather than lost.
 */
export function pendingInvitesQuery(email: string): Query<DocumentData> {
	return query(
		collectionGroup(db, invitesCollection),
		where("emailHash", "==", emailHash(email)),
	);
}

/** Pending invitations for one home. Owners only — see `firestore.rules`. */
export function homeInvitesQuery(homeId: string): Query<DocumentData> {
	return query(collection(db, homesCollection, homeId, invitesCollection));
}

/** What a member records about themselves. Nobody else may write it. */
export function profileOf(user: User): MemberProfile {
	return { displayName: displayLabel(user), photoURL: user.photoURL ?? null };
}

export async function createHome(user: User, name: string): Promise<string> {
	const created = await addDoc(collection(db, homesCollection), {
		name: name.trim(),
		members: { [user.uid]: "owner" },
		memberProfiles: { [user.uid]: profileOf(user) },
		memberEmailHashes: { [user.uid]: emailHash(user.email ?? "") },
		createdAt: serverTimestamp(),
		createdBy: user.uid,
	});

	return created.id;
}

/**
 * Renames the home, and — for the owner — refreshes the name every pending
 * invitation carries. The card is the only thing an invitee ever sees (#43),
 * so a rename that left it reading the old name would leave the one trust
 * line stale. Bounded: usually zero documents, one per outstanding invite.
 *
 * The invite patch is owner-only because listing that collection is
 * query-safe for an owner alone; a member who is not the owner renames the
 * home and leaves the invites to the owner's next visit. It is best-effort,
 * like the invite clear in `acceptInvite`: offline there is nothing to read
 * the invites from, and a card this could not reach is what #43 found —
 * not a rename that failed.
 */
export async function renameHome(
	homeId: string,
	name: string,
	isOwner: boolean,
): Promise<void> {
	const trimmed = name.trim();
	await updateDoc(homeRef(homeId), { name: trimmed });

	if (!isOwner) return;

	const invites = await getDocs(homeInvitesQuery(homeId));
	await Promise.all(
		invites.docs
			.filter((invite) => invite.data().homeName !== trimmed)
			.map((invite) => updateDoc(invite.ref, { homeName: trimmed })),
	).catch((reason) => {
		console.warn("Could not refresh pending invitations:", reason);
	});
}

/** Keeps my own name and photo current, in a home I am already in. */
export function saveMyProfile(homeId: string, user: User): Promise<void> {
	return updateDoc(homeRef(homeId), {
		[`memberProfiles.${user.uid}`]: profileOf(user),
		[`memberEmailHashes.${user.uid}`]: emailHash(user.email ?? ""),
	});
}

export function setMemberRole(
	homeId: string,
	uid: string,
	role: Role,
): Promise<void> {
	return updateDoc(homeRef(homeId), { [`members.${uid}`]: role });
}

export interface MemberRemoval {
	privateCards: number;
}

function removeMemberCall() {
	return httpsCallable<
		{
			homeId: string;
			uid: string;
			dryRun: boolean;
			expectedPrivateCards?: number;
		},
		MemberRemoval
	>(functions, "removeMember", { timeout: 540_000 });
}

export async function countPrivateCards(
	homeId: string,
	uid: string,
): Promise<MemberRemoval> {
	return (await removeMemberCall()({ homeId, uid, dryRun: true })).data;
}

/** For `self`, a denied read cannot tell "left" from "locked out": `unreadable`. */
export async function hasLeft(
	homeId: string,
	uid: string,
	self: boolean,
): Promise<"left" | "member" | "unreadable"> {
	try {
		const home = await getDocFromServer(homeRef(homeId));
		return Object.hasOwn(home.data()?.members ?? {}, uid) ? "member" : "left";
	} catch (reason) {
		if (self && (reason as { code?: string }).code === "permission-denied")
			return "unreadable";
		throw reason;
	}
}

export async function removeMember(
	homeId: string,
	uid: string,
	{ privateCards }: MemberRemoval,
): Promise<void> {
	await removeMemberCall()({
		homeId,
		uid,
		dryRun: false,
		expectedPrivateCards: privateCards,
	});
}

/*
 * The household's label definitions (#100), each one write to the home
 * document's `labels` map. Two members editing different labels never collide
 * — the writes merge at the field path — and `toLabels()` reads whatever shape
 * results defensively.
 */

/**
 * Adds a definition under a client-generated id, handed back so the caller can
 * select what it just made.
 */
export async function createLabel(
	homeId: string,
	input: NewLabelInput,
): Promise<string> {
	// A fresh id for the map's key, minted the ordinary way — `doc` under the
	// homes collection alone. Naming the home as the parent path asks for a
	// collection at `homes/{homeId}`, a document path, which Firestore refuses.
	const id = doc(collection(db, homesCollection)).id;
	await updateDoc(homeRef(homeId), { [`labels.${id}`]: newLabel(input) });
	return id;
}

export function renameLabel(
	homeId: string,
	labelId: string,
	title: string,
): Promise<void> {
	return updateDoc(homeRef(homeId), {
		[`labels.${labelId}.title`]: title.trim(),
	});
}

export function recolorLabel(
	homeId: string,
	labelId: string,
	color: string,
): Promise<void> {
	return updateDoc(homeRef(homeId), { [`labels.${labelId}.color`]: color });
}

export function reiconLabel(
	homeId: string,
	labelId: string,
	icon: string,
): Promise<void> {
	return updateDoc(homeRef(homeId), { [`labels.${labelId}.icon`]: icon });
}

export function reorderLabel(
	homeId: string,
	labelId: string,
	rank: string,
): Promise<void> {
	return updateDoc(homeRef(homeId), { [`labels.${labelId}.rank`]: rank });
}

/**
 * Removes the definition only. Cards keep the id in their `labelIds` — the
 * rules cannot cross-read the home to check it, and nothing needs to: the id
 * resolves to nothing and renders nothing, while the card it sits on stays
 * fully updatable.
 */
export function deleteLabel(homeId: string, labelId: string): Promise<void> {
	return updateDoc(homeRef(homeId), { [`labels.${labelId}`]: deleteField() });
}

export interface HomeContents {
	cards: number;
	places: number;
	files: number;
}

function deleteHomeCall() {
	return httpsCallable<
		{
			homeId: string;
			dryRun: boolean;
			name?: string;
			expected?: HomeContents;
		},
		HomeContents
	>(functions, "deleteHome", { timeout: 540_000 });
}

export async function countHomeContents(homeId: string): Promise<HomeContents> {
	return (await deleteHomeCall()({ homeId, dryRun: true })).data;
}

export async function deleteHome(
	homeId: string,
	name: string,
	expected: HomeContents,
): Promise<void> {
	await deleteHomeCall()({ homeId, dryRun: false, name, expected });
}

export function sendInvite(
	home: Home,
	inviter: User,
	email: string,
	role: Role,
	addToAllProjects: boolean,
): Promise<void> {
	// Folded once, here, so the stored plaintext, the document id and the field
	// all describe the same address — and the one the provider will report.
	const address = normalizeEmail(email);

	return setDoc(inviteRef(home.id, emailHash(address)), {
		// The field has to equal the document id — the rules check it, so the
		// collection-group query cannot be pointed at somebody else's hash.
		emailHash: emailHash(address),
		email: address,
		role,
		// Read by the invitee on accept: they have no uid until then, so there is
		// nothing the inviter could write into a participant list here.
		addToAllProjects,
		// Denormalized: the invitee can read neither the home nor its members.
		homeName: home.name,
		invitedByName: displayLabel(inviter),
		createdAt: serverTimestamp(),
	});
}

export function revokeInvite(homeId: string, hash: string): Promise<void> {
	return deleteDoc(inviteRef(homeId, hash));
}

/**
 * Joining, in the only order that is safe.
 *
 * The membership write uses dotted field paths, so nothing that is not readable
 * has to be read first — the invitee cannot read the home document they are
 * about to add themselves to.
 *
 * It cannot be optimistic. `acceptsInvite()` is evaluated on the server, so a
 * queued write would show membership locally and then revert. The invite is
 * deleted only after the membership write has resolved; the reverse order would
 * consume the invitation and then fail to use it, with no way back in.
 *
 * Clearing the consumed invitation is deliberately *not* awaited into the
 * result. Membership landing is what joining means — if only the tidy-up fails,
 * telling somebody "could not join, the invitation may have been withdrawn"
 * while they are already a member of the home is the one wrong answer available.
 * A leftover invite is harmless: accepting it again is a no-op write of the
 * membership they already have.
 */
export async function acceptInvite(user: User, invite: Invite): Promise<void> {
	await updateDoc(homeRef(invite.homeId), {
		[`members.${user.uid}`]: invite.role,
		[`memberProfiles.${user.uid}`]: profileOf(user),
		[`memberEmailHashes.${user.uid}`]: emailHash(user.email ?? ""),
	});

	// Only now, and only if it was asked for: every write it makes is granted by
	// being a member of this home, which is what the line above just became true.
	if (invite.addToAllProjects) {
		await addToSharedRoots(invite.homeId, user.uid);
	}

	deleteDoc(inviteRef(invite.homeId, invite.emailHash)).catch((reason) => {
		console.warn("Could not clear the consumed invitation:", reason);
	});
}

export function declineInvite(invite: Invite): Promise<void> {
	return deleteDoc(inviteRef(invite.homeId, invite.emailHash));
}
