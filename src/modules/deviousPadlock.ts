import { ModStorage, modStorage, SavedItem, syncStorage } from "./storage";
import { colorsEqual, getNickname, getPlayer, waitFor } from "zois-core";
import { hookFunction, HookPriority } from "zois-core/mod-sdk";
import { messagesManager } from "zois-core/messaging";
import { getCurrentSubscreen, setSubscreen } from "zois-core/ui";
import deviousPadlockImage from "images/devious-padlock.png";
import { cloneDeep, isEqual } from "lodash-es";
import { DeviousPadlockSettingsSubscreen } from "subscreens/deviousPadlockSettingsSubscreen";
import { remoteControlIsInteracting } from "./remoteControl";
import { smartGetItemName } from "zois-core/wardrobe";
import { SyncPadlockMessageDto } from "dto/syncPadlockMessageDto";
import { UpdatePadlockMessageDto } from "dto/updatePadlockMessageDto";
import { CRAFTING_PARTIAL_KEYS, DEVIOUS_PADLOCK_COOLDOWN_TIME, DEVIOUS_PADLOCK_ITEM_PROPERTIES_TO_COMPARE, DEVIOUS_PADLOCK_MAX_TRIGGER_COUNT, DEVIOUS_PADLOCK_MINIMUM_FIRST_TRIGGER_INTERVAL, KNOWN_CHEAT_COMMANDS } from "src/constants";
import { logger } from "zois-core/logging";
import { getText } from "zois-core/localization";
import { RemovePadlockMessageDto } from "src/dto/removePadlockMessageDto";

export const deviousPadlock: AssetDefinition.Item = {
	Effect: [],
	Extended: true,
	IsLock: true,
	Name: "DeviousPadlock",
	Time: 10,
	Value: 70,
	Wear: false,
	RemoveTime: 1000,
	DynamicDescription(C) { return getText("common.devious_padlock") },
};

export enum BasePadlock {
	OWNER = "OwnerPadlock",
	EXCLUSIVE = "ExclusivePadlock",
	LOVERS = "LoversPadlock",
};

export enum PutPadlockMinimumRole {
	PUBLIC = 3,
	FRIEND = 0,
	WHITELIST = 1,
	LOVER = 2,
	OWNER = 4
};

export enum KeyHolderMinimumRole {
	EVERYONE_EXCEPT_WEARER = 0,
	FRIEND = 4,
	WHITELIST = 5,
	FAMILY = 1,
	LOVER = 2,
	OWNER = 3
};

export interface DeviousPadlockUpdateData {
	baseLock?: DeviousPadlockSettings["baseLock"]
	minimumRole?: DeviousPadlockSettings["minimumRole"]
	memberNumbers?: DeviousPadlockSettings["memberNumbers"]
	note?: DeviousPadlockSettings["note"]
	preventCheatCommands?: DeviousPadlockSettings["preventCheatCommands"]
	unlockTime?: DeviousPadlockSettings["unlockTime"]
	combinationToLock?: {
		type: "PIN-Code" | "password"
		value: string
	}
	combinationToUnlock?: string
};

export interface DeviousPadlockSettings {
	item: SavedItem
	owner: number
	baseLock?: BasePadlock
	minimumRole?: KeyHolderMinimumRole
	memberNumbers?: number[]
	note?: string
	preventCheatCommands?: boolean
	unlockTime?: string
	combination?: {
		type: "PIN-Code" | "password"
		hash: string
	}
}

let deviousPadlockTriggerCooldown: {
	count: number,
	firstTriggerTime: number,
	state: boolean
} = {
	count: 0,
	firstTriggerTime: Date.now(),
	state: false
};

let hasLoadedDeviousPadlock = false;
let isOpeningInspectScreen = false;
let isCheckingDeviousPadlocks = false;

let pendingCheckTimer: number | null = null;
let pendingCheckSource: Character | null = null;
let pendingCheckForceRestore = false;
let curseModWaitTimer: number | null = null;
let lastCurseWakeupTime = 0;

const SLOT_CONFLICT_WINDOW_MS = 45_000;
const SLOT_RAPID_BOUNCE_MS = 25_000;
const CURSE_WAKEUP_HARMONIZE_WINDOW_MS = 25_000;
const BCX_MAX_LOAD_WAIT_MS = 15_000;
const BCX_SETTLE_DELAY_MS = 5_000;
const GLOBAL_RESTORE_WINDOW_MS = 20_000;
const GLOBAL_RESTORE_MAX_BATCHES = 3;

interface SlotConflictState {
	restoreTimes: number[];
	pausedUntil: number;
	strikeCount: number;
	lastNoticeTime: number;
}

const slotConflictStates = new Map<AssetGroupItemName, SlotConflictState>();
let globalRestoreBatchTimes: number[] = [];

const pendingRemoteDeviousPadlocks = new Map<AssetGroupItemName, { ownerId: number; expiresAt: number }>();

function isBcxRuntimeReady(): boolean {
	const win = window as unknown as Record<string, unknown>;
	return Boolean(win.bcx || win.BCX);
}

function isBcxOrCurseModExpected(): boolean {
	const win = window as unknown as Record<string, unknown>;
	const playerAny = Player as unknown as {
		OnlineSharedSettings?: Record<string, unknown>;
		OnlineSettings?: Record<string, unknown>;
		ExtensionSettings?: Record<string, unknown>;
	};
	if (
		win.bcx ||
		win.BCX ||
		win.bcplus ||
		win.BCPlus ||
		playerAny?.OnlineSharedSettings?.BCX ||
		playerAny?.OnlineSettings?.BCX ||
		playerAny?.ExtensionSettings?.BCX
	) {
		return true;
	}
	if (typeof document !== "undefined") {
		const scripts = Array.from(document.querySelectorAll("script[src]"));
		if (scripts.some((s) => {
			const src = (s.getAttribute("src") ?? "").toLowerCase();
			return src.includes("bcx") || src.includes("bondage-club-extended");
		})) {
			return true;
		}
	}
	return false;
}

function hasCurseModActive(): boolean {
	return isBcxOrCurseModExpected();
}

function isCurseWakeupPayload(data: unknown): boolean {
	if (!CommonIsObject(data)) return false;
	const record = data as Record<string, unknown>;
	const content = typeof record.Content === "string" ? record.Content : "";
	const dictionary = Array.isArray(record.Dictionary) ? record.Dictionary : [];

	// Raw unresolved BCX custom dialog while BCX is still initializing
	if (content === "BCX_PLAYER_CUSTOM_DIALOG" && dictionary.length === 0) {
		return true;
	}

	const textParts: string[] = [content];
	for (const entry of dictionary) {
		if (CommonIsObject(entry)) {
			const e = entry as Record<string, unknown>;
			if (typeof e.Text === "string") textParts.push(e.Text);
			if (typeof e.Tag === "string") textParts.push(e.Tag);
		}
	}
	const combined = textParts.join(" ").toLowerCase();

	if (
		combined.includes("bcx_player_custom_dialog") &&
		(combined.includes("curse") || combined.includes("wake up") || combined.includes("undoes"))
	) {
		return true;
	}
	if (combined.includes("curses on") && (combined.includes("wake up") || combined.includes("undoes"))) {
		return true;
	}
	if (combined.includes("curse on") && combined.includes("wakes up")) {
		return true;
	}
	return false;
}

function onCurseWakeupDetected(): void {
	lastCurseWakeupTime = Date.now();
	if (curseModWaitTimer !== null) {
		window.clearInterval(curseModWaitTimer);
		curseModWaitTimer = null;
	}
	logger.log("DOGS detected BCX/curse wakeup - deferring check to harmonize cleanly");
	// Cancel any pending immediate restore and let BCX finish its batch first
	scheduleCheckDeviousPadlocks(Player, 2200, false);
}

function sendLocalConflictNotice(groupName: AssetGroupItemName, message: string): void {
	const state = slotConflictStates.get(groupName);
	const now = Date.now();
	if (state && now - state.lastNoticeTime < 60_000) return;
	if (state) state.lastNoticeTime = now;
	try {
		const text = document.createElement("p");
		text.style.margin = "0";
		text.textContent = message;
		messagesManager.sendLocal(text);
	} catch {
		logger.warn(message);
	}
}

function scheduleCheckDeviousPadlocks(source: Character, delayMs = 350, forceRestore = false): void {
	if (!source.IsPlayer() || !pendingCheckSource) {
		pendingCheckSource = source;
	}
	pendingCheckForceRestore = pendingCheckForceRestore || forceRestore;

	if (pendingCheckTimer !== null) {
		window.clearTimeout(pendingCheckTimer);
	}

	pendingCheckTimer = window.setTimeout(() => {
		const sourceToUse = pendingCheckSource ?? Player;
		const shouldForceRestore = pendingCheckForceRestore;
		pendingCheckTimer = null;
		pendingCheckSource = null;
		pendingCheckForceRestore = false;
		checkDeviousPadlocks(sourceToUse, shouldForceRestore);
	}, delayMs);
}

function scheduleCheckAfterCurseModsReady(source: Character, forceRestore = false): void {
	if (curseModWaitTimer !== null) {
		window.clearInterval(curseModWaitTimer);
		curseModWaitTimer = null;
	}

	if (!isBcxOrCurseModExpected()) {
		scheduleCheckDeviousPadlocks(source, 1000, forceRestore);
		return;
	}

	// If BCX runtime is already loaded, give its room-entry curse wakeup time to finish first
	if (isBcxRuntimeReady()) {
		scheduleCheckDeviousPadlocks(source, BCX_SETTLE_DELAY_MS, forceRestore);
		return;
	}

	// Wait until BCX finishes loading (max 15s), then settle 5s so initial curse wakeups run first
	const waitStartedAt = Date.now();
	curseModWaitTimer = window.setInterval(() => {
		const elapsed = Date.now() - waitStartedAt;
		if (isBcxRuntimeReady() || elapsed >= BCX_MAX_LOAD_WAIT_MS) {
			if (curseModWaitTimer !== null) {
				window.clearInterval(curseModWaitTimer);
				curseModWaitTimer = null;
			}
			scheduleCheckDeviousPadlocks(source, BCX_SETTLE_DELAY_MS, forceRestore);
		}
	}, 500);
}

export function isDeviousLock(item: Item | null | undefined, target?: Character | null): boolean {
	if (item?.Property?.IsDeviousLock === true) return true;
	if (!item || !target) return false;
	const lockedBy = item.Property?.LockedBy;
	if (!lockedBy || !Object.values(BasePadlock).includes(lockedBy as BasePadlock)) return false;
	const groupName = item.Asset?.Group?.Name as AssetGroupItemName | undefined;
	if (!groupName) return false;
	const settings = getPadlockSettings(target, groupName);
	return settings !== null && settings.item?.name === item.Asset?.Name;
}

function syncRemoteDeviousLockFlags(target: Character | null | undefined): void {
	if (!target || target.IsPlayer() || !target.DOGS?.deviousPadlock) return;
	const itemGroups = target.DOGS.deviousPadlock.itemGroups ?? {};
	for (const item of target.Appearance) {
		const groupName = item.Asset?.Group?.Name as AssetGroupItemName | undefined;
		if (!groupName) continue;
		const lockedBy = item.Property?.LockedBy;
		const isBaseLock = !!lockedBy && Object.values(BasePadlock).includes(lockedBy as BasePadlock);
		const savedEntry = itemGroups[groupName];
		if (isBaseLock && savedEntry && savedEntry.item?.name === item.Asset?.Name) {
			item.Property ??= {};
			item.Property.IsDeviousLock = true;
		}
	}
}

function waitForPadlockSettings(
	target: Character,
	groupName: AssetGroupItemName,
	timeoutMs = 1500
): Promise<DeviousPadlockSettings | null> {
	const existing = getPadlockSettings(target, groupName);
	if (existing) return Promise.resolve(existing);

	return new Promise((resolve) => {
		const startTime = Date.now();
		const interval = window.setInterval(() => {
			const settings = getPadlockSettings(target, groupName);
			if (settings) {
				window.clearInterval(interval);
				resolve(settings);
			} else if (Date.now() - startTime >= timeoutMs) {
				window.clearInterval(interval);
				resolve(null);
			}
		}, 100);
	});
}

function tryRegisterPendingRemotePadlock(groupName: AssetGroupItemName): boolean {
	const pending = pendingRemoteDeviousPadlocks.get(groupName);
	if (!pending) return false;
	if (Date.now() > pending.expiresAt) {
		pendingRemoteDeviousPadlocks.delete(groupName);
		return false;
	}
	if (modStorage.deviousPadlock?.itemGroups?.[groupName]) {
		pendingRemoteDeviousPadlocks.delete(groupName);
		return false;
	}
	const currentItem = InventoryGet(Player, groupName);
	const lockedBy = currentItem?.Property?.LockedBy;
	const isBaseLock = !!lockedBy && Object.values(BasePadlock).includes(lockedBy as BasePadlock);
	if (
		currentItem &&
		isBaseLock &&
		(!currentItem.Property?.LockMemberNumber || currentItem.Property.LockMemberNumber === pending.ownerId)
	) {
		currentItem.Property ??= {};
		currentItem.Property.IsDeviousLock = true;
		pendingRemoteDeviousPadlocks.delete(groupName);
		registerDeviousPadlockInModStorage(groupName, pending.ownerId);
		syncStorage();
		return true;
	}
	return false;
}

function normalizePropsForCompare(props: ItemProperties | ItemPropertiesMinimized | undefined | null): Record<string, unknown> {
	if (!CommonIsObject(props)) return {};
	const result: Record<string, unknown> = {};
	for (const key of Object.keys(props)) {
		const value = (props as any)[key];
		if (value !== undefined) {
			// Sort & deduplicate Effect arrays so harmless reordering by BCX/BC+ never triggers a restore loop
			if (key === "Effect" && Array.isArray(value)) {
				result[key] = [...new Set(value)].sort();
			} else if (key === "TypeRecord" && CommonIsObject(value)) {
				const normalizedTypeRecord: Record<string, unknown> = {};
				for (const typeKey of Object.keys(value)) {
					const typeVal = (value as Record<string, unknown>)[typeKey];
					if (typeVal !== undefined) {
						normalizedTypeRecord[typeKey] = typeVal;
					}
				}
				result[key] = normalizedTypeRecord;
			} else {
				result[key] = value;
			}
		}
	}
	return result;
}

function applyProtectedProperties(
	targetProperty: ItemProperties,
	sourceProperty: ItemPropertiesMinimized | undefined
): void {
	const fromSaved: ItemProperties = {};
	if (CommonIsObject(sourceProperty)) {
		DEVIOUS_PADLOCK_ITEM_PROPERTIES_TO_COMPARE.forEach((p) => {
			if (
				Object.hasOwn(sourceProperty, p) &&
				(sourceProperty as Record<string, unknown>)[p] !== undefined
			) {
				(fromSaved as Record<string, unknown>)[p] =
					(sourceProperty as Record<string, unknown>)[p];
			}
		});
	}

	for (const p of DEVIOUS_PADLOCK_ITEM_PROPERTIES_TO_COMPARE) {
		if (Object.prototype.hasOwnProperty.call(fromSaved, p)) {
			(targetProperty as Record<string, unknown>)[p] = cloneDeep(
				(fromSaved as Record<string, unknown>)[p]
			);
		} else if (p === "TypeRecord") {
			targetProperty.TypeRecord = {};
		} else {
			delete (targetProperty as Record<string, unknown>)[p];
		}
	}
}

function padlockAssetIsReady(): boolean {
	if (typeof AssetAdd !== "function") return false;
	if (typeof AssetGroupGet !== "function") return false;
	if (typeof AssetGet !== "function") return false;
	if (!Array.isArray(AssetFemale3DCG)) return false;
	if (!AssetFemale3DCGExtended) return false;
	if (!AssetFemale3DCG.some((group) => {
		const groupRecord = group as AssetGroupDefinition & { Name?: string };
		return groupRecord.Group === "ItemMisc" || groupRecord.Name === "ItemMisc";
	})) return false;
	return AssetGroupGet("Female3DCG", "ItemMisc") != null;
}

function getAssetGroupDefinition(groupName: AssetGroupName): AssetGroupDefinition | undefined {
	if (!Array.isArray(AssetFemale3DCG)) return undefined;
	const groupDefinition = AssetFemale3DCG.find((group) => {
		const groupRecord = group as AssetGroupDefinition & { Name?: string };
		return groupRecord.Group === groupName || groupRecord.Name === groupName;
	});
	return groupDefinition as AssetGroupDefinition | undefined;
}

function registerPadlockAssetWithCompatibility(group: AssetGroup, groupDefinition?: AssetGroupDefinition): void {
	const assetAddCompat = AssetAdd as unknown as (...args: unknown[]) => void;
	const attempts: Array<() => void> = [
		() => assetAddCompat(group, deviousPadlock, AssetFemale3DCGExtended, groupDefinition),
		() => assetAddCompat(group, deviousPadlock, groupDefinition, AssetFemale3DCGExtended),
		() => assetAddCompat(group, deviousPadlock, AssetFemale3DCGExtended),
	];
	let lastError: unknown = undefined;

	for (const attempt of attempts) {
		try {
			attempt();
			return;
		} catch (error) {
			if (AssetGet("Female3DCG", "ItemMisc", deviousPadlock.Name)) {
				return;
			}
			lastError = error;
		}
	}

	if (lastError instanceof Error) {
		throw lastError;
	}
	throw new Error("Unable to register DeviousPadlock asset");
}


function createDeviousPadlock(): void {
	const itemMiscGroupDefinition = getAssetGroupDefinition("ItemMisc");
	const itemMiscGroup = AssetGroupGet("Female3DCG", "ItemMisc");
	if (!itemMiscGroup) {
		throw new Error("Unable to find ItemMisc asset group");
	}

	if (!AssetGet("Female3DCG", "ItemMisc", deviousPadlock.Name)) {
		registerPadlockAssetWithCompatibility(itemMiscGroup, itemMiscGroupDefinition);
	}
	InventoryAdd(Player, deviousPadlock.Name, "ItemMisc");
}

function getSavedItemData(item: Item): SavedItem {
	return cloneDeep({
		name: item.Asset.Name,
		color: item.Color,
		craft: item.Craft,
		property: ItemPropertiesCompress(item)
	});
}

export function registerDeviousPadlockInModStorage(group: AssetGroupItemName, ownerId: number): void {
	const currentItem = InventoryGet(Player, group);
	if (!currentItem) return;
	const lockDef: DeviousPadlockSettings = {
		item: getSavedItemData(currentItem),
		owner: ownerId,
	};
	const lockedBy = currentItem?.Property?.LockedBy;
	if (lockedBy && lockedBy !== BasePadlock.EXCLUSIVE && Object.values(BasePadlock).includes(lockedBy as BasePadlock)) {
		lockDef.baseLock = lockedBy as BasePadlock;
		lockDef.minimumRole = basePadlockMinimumRole(lockDef.baseLock);
	}
	currentItem.Property ??= {};
	currentItem.Property.IsDeviousLock = true;
	modStorage.deviousPadlock.itemGroups ??= {};
	modStorage.deviousPadlock.itemGroups[group] = lockDef;
}

function toPartialCraft(
	craft: CraftingItem | CraftingPartialItem | null | undefined
): CraftingPartialItem | undefined {
	if (!craft || typeof craft !== "object") return undefined;


	const partial = CommonPick(craft, [...CRAFTING_PARTIAL_KEYS]) as CraftingPartialItem;


	delete (partial as { Partial?: boolean }).Partial;


	partial.Name ??= "";
	partial.Description ??= "";
	partial.Effects ??= {};
	partial.Private ??= false;


	return partial;
}


function craftsEqual(
	a: CraftingItem | CraftingPartialItem | null | undefined,
	b: CraftingItem | CraftingPartialItem | null | undefined
): boolean {
	return isEqual(toPartialCraft(a), toPartialCraft(b));
}

export async function inspectDeviousPadlock(): Promise<void> {
	if (isOpeningInspectScreen) return;
	const target = CurrentCharacter;
	const focusGroup = target?.FocusGroup;
	if (!target || !focusGroup) return;

	const groupName = focusGroup.Name as AssetGroupItemName;
	isOpeningInspectScreen = true;
	try {
		let settings = getPadlockSettings(target, groupName);
		if (!settings && !target.IsPlayer() && target.DOGS) {
			const item = InventoryGet(target, groupName);
			if (
				item &&
				isDeviousLock(item, target) &&
				item.Property?.LockMemberNumber === Player.MemberNumber
			) {
				messagesManager.sendPacket("putDeviousPadlock", {
					groupName
				}, target.MemberNumber);
			}
			settings = await waitForPadlockSettings(target, groupName, 1500);
		}

		if (!settings) {
			logger.warn(`DeviousPadlock settings missing for ${target.MemberNumber} on ${groupName}`);
			const text = document.createElement("p");
			text.style.margin = "0";
			text.textContent = "DOGS: Schloss-Daten konnten nicht geladen werden. Stelle sicher, dass beide Personen die reparierte DOGS-Version nutzen und Devious Padlocks aktiviert sind.";
			messagesManager.sendLocal(text);
			DialogLeave();
			return;
		}

		syncRemoteDeviousLockFlags(target);
		const screen = ["Character", "InspectDeviousPadlock"] as unknown as ScreenSpecifier;
		await CommonSetScreen(...screen);
		DialogLeave();
	} finally {
		isOpeningInspectScreen = false;
	}
}

function isFriend(a: Character, b: Character) {
	return a.IsPlayer() && a.HasOnFriendlist(b) || b.IsPlayer() && b.HasOnFriendlist(a);
}

function isInFamilyOfCharacter(a: Character, b: Character) {
	return a.IsInFamilyOfMemberNumber(b.MemberNumber ?? -1);
}

function isLoverPair(a: Character, b: Character): boolean {
	return a.IsLoverOfCharacter(b) || b.IsLoverOfCharacter(a);
}

// Collects all valid lover member numbers from both GetLoversNumbers() and Lovership
function getLoverMemberNumbers(character: Character): number[] {
	const numbers = new Set<number>();
	const charWithHelper = character as Character & { GetLoversNumbers?: () => number[] };
	if (typeof charWithHelper.GetLoversNumbers === "function") {
		try {
			for (const num of charWithHelper.GetLoversNumbers()) {
				const parsed = typeof num === "number" ? num : Number(num);
				if (Number.isInteger(parsed)) {
					numbers.add(parsed);
				}
			}
		} catch {
			// Ignore if GetLoversNumbers is unavailable on partial character objects
		}
	}
	for (const lover of character.Lovership ?? []) {
		const parsed = typeof lover?.MemberNumber === "number" ? lover.MemberNumber : Number(lover?.MemberNumber);
		if (Number.isInteger(parsed)) {
			numbers.add(parsed);
		}
	}
	return [...numbers];
}

function isValidBaseLockForOwner(wearer: Character, ownerId: number, baseLock: BasePadlock): boolean {
	if (baseLock === BasePadlock.EXCLUSIVE) return true;
	if (baseLock === BasePadlock.LOVERS) {
		return getLoverMemberNumbers(wearer).length > 0;
	}
	if (baseLock === BasePadlock.OWNER) {
		return wearer.Ownership != null && typeof wearer.Ownership.MemberNumber === "number";
	}
	return false;
}

function getEffectiveLockMemberNumber(wearer: Character, ownerId: number, baseLock: BasePadlock): number {
	if (baseLock === BasePadlock.LOVERS) {
		const loverNumbers = getLoverMemberNumbers(wearer);
		if (loverNumbers.includes(ownerId)) {
			return ownerId;
		}
		if (loverNumbers.length > 0) {
			return loverNumbers[0];
		}
	}
	if (baseLock === BasePadlock.OWNER) {
		if (typeof wearer.Ownership?.MemberNumber === "number") {
			return wearer.Ownership.MemberNumber;
		}
	}
	return ownerId;
}

function resolveSafeBaseLock(wearer: Character, ownerId: number, baseLock?: BasePadlock): BasePadlock {
	const candidate = baseLock ?? BasePadlock.EXCLUSIVE;
	if (isValidBaseLockForOwner(wearer, ownerId, candidate)) {
		return candidate;
	}
	return BasePadlock.EXCLUSIVE;
}

function ensureValidatedDeviousLock(
	item: Item,
	groupName: AssetGroupItemName,
	owner: number,
	requestedBaseLock?: BasePadlock
): BasePadlock {
	let safeBaseLock = resolveSafeBaseLock(Player, owner, requestedBaseLock);
	const effectiveLockMemberNumber = getEffectiveLockMemberNumber(Player, owner, safeBaseLock);
	item.Property ??= {};
	item.Property.IsDeviousLock = true;
	item.Property.LockedBy = safeBaseLock;
	item.Property.LockMemberNumber = effectiveLockMemberNumber;
	item.Property.Effect ??= [];
	if (!item.Property.Effect.includes("Lock")) {
		item.Property.Effect.push("Lock");
	}
	item.Property.Effect = [...new Set(item.Property.Effect)];

	ValidationSanitizeLock(Player, item);

	if (item.Property.LockedBy !== safeBaseLock) {
		logger.warn(`BaseLock ${safeBaseLock} was rejected by ValidationSanitizeLock on ${groupName}, falling back to ExclusivePadlock`);
		safeBaseLock = BasePadlock.EXCLUSIVE;
		if (modStorage.deviousPadlock.itemGroups?.[groupName]) {
			modStorage.deviousPadlock.itemGroups[groupName]!.baseLock = safeBaseLock;
		}
		unsyncItemGroups([groupName], false);
		item.Property.IsDeviousLock = true;
		item.Property.LockedBy = safeBaseLock;
		item.Property.LockMemberNumber = owner;
		item.Property.Effect ??= [];
		if (!item.Property.Effect.includes("Lock")) {
			item.Property.Effect.push("Lock");
		}
		item.Property.Effect = [...new Set(item.Property.Effect)];
		ValidationSanitizeLock(Player, item);
	} else {
		item.Property.IsDeviousLock = true;
	}

	return safeBaseLock;
}

export function canUseBasePadlock(target1: Character, target2: Character, padlockOwner: number, baseLock: BasePadlock): boolean {
	const isWearerOwner = target2.IsOwnedByCharacter(target1);
	if (target1.MemberNumber !== padlockOwner && !isWearerOwner) return false;

	if (baseLock === BasePadlock.EXCLUSIVE) return true;
	if (baseLock === BasePadlock.LOVERS) {
		if (isWearerOwner) return true;
		const hasLovers = getLoverMemberNumbers(target2).length > 0 || (target2.Lovership?.length ?? 0) > 0;
		return (
			(target1.MemberNumber === target2.MemberNumber && hasLovers) ||
			isLoverPair(target1, target2)
		);
	}
	if (baseLock === BasePadlock.OWNER) {
		return (
			(target1.MemberNumber === target2.MemberNumber && target2.Ownership != null) ||
			isWearerOwner
		);
	}
	return false;
}

export function basePadlockMinimumRole(baseLock: BasePadlock, currentMinimumRole?: KeyHolderMinimumRole): KeyHolderMinimumRole {
	if (baseLock === BasePadlock.LOVERS) {
		if (currentMinimumRole === KeyHolderMinimumRole.OWNER) return currentMinimumRole;
		return KeyHolderMinimumRole.LOVER;
	}
	if (baseLock === BasePadlock.OWNER) return KeyHolderMinimumRole.OWNER;
	return currentMinimumRole ?? KeyHolderMinimumRole.EVERYONE_EXCEPT_WEARER;
}

export function canPutDeviousPadlock(groupName: AssetGroupItemName, target1: Character, target2: Character): boolean {
	let storage: ModStorage;
	if (target2.IsPlayer()) storage = modStorage;
	else {
		if (!target2.DOGS) return false;
		storage = target2.DOGS;
	}
	if (!storage?.deviousPadlock?.state) return false;
	const minimumRole = storage?.deviousPadlock?.putMinimumRole ?? PutPadlockMinimumRole.PUBLIC;
	if (target1.MemberNumber === target2.MemberNumber) return true;
	if (minimumRole === PutPadlockMinimumRole.PUBLIC) return true;
	if (minimumRole === PutPadlockMinimumRole.FRIEND) return (
		isFriend(target1, target2) ||
		target2.HasOnWhitelist(target1) ||
		isInFamilyOfCharacter(target1, target2) || isLoverPair(target1, target2) ||
		target2.IsOwnedByCharacter(target1)
	);
	if (minimumRole === PutPadlockMinimumRole.WHITELIST) return (
		target2.HasOnWhitelist(target1) ||
		isInFamilyOfCharacter(target1, target2) || isLoverPair(target1, target2) ||
		target2.IsOwnedByCharacter(target1)
	);
	if (minimumRole === PutPadlockMinimumRole.LOVER) return (
		isLoverPair(target1, target2) || target2.IsOwnedByCharacter(target1)
	);
	if (minimumRole === PutPadlockMinimumRole.OWNER) return target2.IsOwnedByCharacter(target1);
	return false;
}

export function hasKeyToPadlock(groupName: AssetGroupItemName, target1: Character, target2: Character): boolean {
	if (!target1.CanInteract()) return false;
	if (!target2.IsPlayer() && !target2.DOGS) return false;
	const settings = getPadlockSettings(target2, groupName);
	if (!settings) return false;
	const owner = settings.owner;
	const minimumRole = settings.minimumRole ?? KeyHolderMinimumRole.EVERYONE_EXCEPT_WEARER;
	const memberNumbers = settings.memberNumbers ?? [];
	if (target1.MemberNumber === owner || target1.MemberNumber !== undefined && memberNumbers.includes(target1.MemberNumber)) return true;
	if (minimumRole === KeyHolderMinimumRole.EVERYONE_EXCEPT_WEARER) return target1.MemberNumber !== target2.MemberNumber;
	if (minimumRole === KeyHolderMinimumRole.FRIEND) return (
		isFriend(target1, target2) ||
		target2.HasOnWhitelist(target1) ||
		isInFamilyOfCharacter(target1, target2) || isLoverPair(target1, target2) ||
		target2.IsOwnedByCharacter(target1)
	);
	if (minimumRole === KeyHolderMinimumRole.WHITELIST) return (
		target2.HasOnWhitelist(target1) ||
		isInFamilyOfCharacter(target1, target2) || isLoverPair(target1, target2) ||
		target2.IsOwnedByCharacter(target1)
	);
	if (minimumRole === KeyHolderMinimumRole.FAMILY) return (
		isInFamilyOfCharacter(target1, target2) || isLoverPair(target1, target2) ||
		target2.IsOwnedByCharacter(target1)
	);
	if (minimumRole === KeyHolderMinimumRole.LOVER) return isLoverPair(target1, target2) || target2.IsOwnedByCharacter(target1);
	if (minimumRole === KeyHolderMinimumRole.OWNER) return target2.IsOwnedByCharacter(target1);
	return true;
}

export function canSetKeyHolderMinimumRole(target1: Character, target2: Character, minimumRole: KeyHolderMinimumRole): boolean {
	if (target1.MemberNumber === target2.MemberNumber) return true;
	if (minimumRole === KeyHolderMinimumRole.EVERYONE_EXCEPT_WEARER) return true;
	if (minimumRole === KeyHolderMinimumRole.FRIEND) return (
		isFriend(target1, target2) ||
		target2.HasOnWhitelist(target1) ||
		isInFamilyOfCharacter(target1, target2) || isLoverPair(target1, target2) ||
		target2.IsOwnedByCharacter(target1)
	);
	if (minimumRole === KeyHolderMinimumRole.WHITELIST) return (
		target2.HasOnWhitelist(target1) ||
		isInFamilyOfCharacter(target1, target2) || isLoverPair(target1, target2) ||
		target2.IsOwnedByCharacter(target1)
	);
	if (minimumRole === KeyHolderMinimumRole.FAMILY) return (
		isInFamilyOfCharacter(target1, target2) || isLoverPair(target1, target2) ||
		target2.IsOwnedByCharacter(target1)
	);
	if (minimumRole === KeyHolderMinimumRole.LOVER) return isLoverPair(target1, target2) || target2.IsOwnedByCharacter(target1);
	if (minimumRole === KeyHolderMinimumRole.OWNER) return target2.IsOwnedByCharacter(target1);
	return false;
}

export function getPadlockSettings(target: Character, groupName: AssetGroupItemName): DeviousPadlockSettings | null {
	if (target.IsPlayer()) {
		modStorage.deviousPadlock.itemGroups ??= {};
		if (!modStorage.deviousPadlock.itemGroups[groupName]) return null;
		if (isItemGroupSynced(target, groupName)) {
			return {
				...getSyncConfigOfItemGroup(target, groupName),
				item: modStorage.deviousPadlock.itemGroups[groupName].item,
				owner: modStorage.deviousPadlock.itemGroups[groupName].owner
			}
		}
		return modStorage.deviousPadlock.itemGroups[groupName];
	}
	if (!target.DOGS?.deviousPadlock?.itemGroups?.[groupName]) return null;
	if (isItemGroupSynced(target, groupName)) {
		return {
			...getSyncConfigOfItemGroup(target, groupName),
			item: target.DOGS.deviousPadlock.itemGroups[groupName].item,
			owner: target.DOGS.deviousPadlock.itemGroups[groupName].owner
		}
	}
	return target.DOGS.deviousPadlock.itemGroups[groupName];
}

export function getPadlocksAmount(target: Character) {
	return target.Appearance.reduce((count, item) => {
		if (isDeviousLock(item, target)) return count + 1;
		return count;
	}, 0);
}

export async function validatePadlockSettingsUpdate(from: Character, settings: DeviousPadlockUpdateData, padlockGroupName: AssetGroupItemName): Promise<{
	valid: true
	data: DeviousPadlockUpdateData
} | {
	valid: false
}> {
	if (!modStorage.deviousPadlock?.itemGroups?.[padlockGroupName]) return { valid: false };
	if (typeof modStorage.deviousPadlock.itemGroups[padlockGroupName].combination?.hash === "string" && typeof settings.combinationToUnlock === "string") {
		if (
			!hasKeyToPadlock(padlockGroupName, from, Player) &&
			(
				await hashCombination(settings.combinationToUnlock) !==
				modStorage.deviousPadlock.itemGroups[padlockGroupName].combination?.hash
			)
		) return { valid: false };
	} else {
		if (!hasKeyToPadlock(padlockGroupName, from, Player)) return { valid: false };
	}
	const data: DeviousPadlockUpdateData = {};
	if (settings.combinationToLock !== undefined) {
		if (
			(
				settings.combinationToLock.type === "PIN-Code" &&
				settings.combinationToLock.value.length === 6 &&
				Number.isInteger(parseInt(settings.combinationToLock.value))
			) ||
			(
				settings.combinationToLock.type === "password" &&
				settings.combinationToLock.value.trim() !== "" &&
				settings.combinationToLock.value.length <= 25
			)
		) {
			data.combinationToLock = settings.combinationToLock;
		}
	}
	if (settings.minimumRole !== undefined && canSetKeyHolderMinimumRole(from, Player, settings.minimumRole)) {
		data.minimumRole = settings.minimumRole;
	}
	if (settings.memberNumbers !== undefined) {
		data.memberNumbers = settings.memberNumbers;
	}
	if (settings.unlockTime !== undefined) {
		data.unlockTime = settings.unlockTime.trim();
	}
	const padlockOwner = modStorage.deviousPadlock.itemGroups[padlockGroupName].owner;
	if (
		settings.baseLock !== undefined &&
		canUseBasePadlock(from, Player, padlockOwner, settings.baseLock) &&
		isValidBaseLockForOwner(Player, padlockOwner, settings.baseLock)
	) {
		if (
			!(settings.baseLock === BasePadlock.LOVERS && Player.IsOwnedByCharacter(from) && LogQuery("BlockLoverLockOwner", "LoverRule")) &&
			!(Player.MemberNumber === from.MemberNumber && (
				(settings.baseLock === BasePadlock.OWNER && LogQuery("BlockOwnerLockSelf", "OwnerRule")) ||
				(settings.baseLock === BasePadlock.LOVERS && LogQuery("BlockLoverLockSelf", "LoverRule"))
			))
		) data.baseLock = settings.baseLock;
	}
	if (settings.note !== undefined) {
		data.note = settings.note;
	}
	if (settings.preventCheatCommands !== undefined) {
		data.preventCheatCommands = settings.preventCheatCommands;
	}
	const currentPadlockSettings = getPadlockSettings(Player, padlockGroupName);
	const baseLock = data.baseLock ?? currentPadlockSettings?.baseLock ?? BasePadlock.EXCLUSIVE;
	if (data.baseLock !== undefined || data.minimumRole !== undefined) {
		data.minimumRole = basePadlockMinimumRole(baseLock, data.minimumRole ?? currentPadlockSettings?.minimumRole);
	}
	if (baseLock !== BasePadlock.EXCLUSIVE && (data.baseLock !== undefined || settings.memberNumbers !== undefined)) {
		data.memberNumbers = [];
	}
	return { valid: true, data };
}

export async function changePadlockSettings(
	groupName: AssetGroupItemName,
	config: DeviousPadlockUpdateData
): Promise<void> {
	if (!modStorage.deviousPadlock.itemGroups?.[groupName]) return;
	if (config.unlockTime !== undefined) {
		if (config.unlockTime === "") delete modStorage.deviousPadlock.itemGroups[groupName].unlockTime;
		else modStorage.deviousPadlock.itemGroups[groupName].unlockTime = config.unlockTime;
	}
	if (config.combinationToLock !== undefined) {
		if (config?.combinationToLock?.value.trim() === "") {
			delete modStorage.deviousPadlock.itemGroups[groupName].combination;
		} else {
			modStorage.deviousPadlock.itemGroups[groupName].combination = {
				type: config.combinationToLock.type,
				hash: await hashCombination(config.combinationToLock.value)
			};
		}
	}
	if (config.baseLock !== undefined) {
		const item = InventoryGet(Player, groupName);
		const safeBaseLock = resolveSafeBaseLock(Player, modStorage.deviousPadlock.itemGroups[groupName].owner, config.baseLock);
		modStorage.deviousPadlock.itemGroups[groupName].baseLock = safeBaseLock;
		if (item && item.Asset.Name === modStorage.deviousPadlock.itemGroups[groupName].item.name) {
			const previousLockedBy = item.Property?.LockedBy;
			const previousLockMemberNumber = item.Property?.LockMemberNumber;
			const appliedBaseLock = ensureValidatedDeviousLock(
				item,
				groupName,
				modStorage.deviousPadlock.itemGroups[groupName].owner,
				safeBaseLock
			);
			modStorage.deviousPadlock.itemGroups[groupName].baseLock = appliedBaseLock;
			modStorage.deviousPadlock.itemGroups[groupName].item = getSavedItemData(item);
			if (previousLockedBy !== item.Property?.LockedBy || previousLockMemberNumber !== item.Property?.LockMemberNumber) {
				ChatRoomCharacterUpdate(Player);
			}
		}
	}
	if (config.note !== undefined) {
		modStorage.deviousPadlock.itemGroups[groupName].note = config.note;
	}
	if (config.preventCheatCommands !== undefined) {
		modStorage.deviousPadlock.itemGroups[groupName].preventCheatCommands = config.preventCheatCommands;
	}
	if (config.memberNumbers !== undefined) modStorage.deviousPadlock.itemGroups[groupName].memberNumbers = config.memberNumbers;
	if (config.minimumRole !== undefined) modStorage.deviousPadlock.itemGroups[groupName].minimumRole = config.minimumRole;
	unsyncItemGroups([groupName], false);
	syncStorage();
}

function onAppearanceChange(source: Character, target: Character): void {
	if (target.IsPlayer()) {
		scheduleCheckDeviousPadlocks(source, 350, false);
	}
}

function checkDeviousPadlocks(sourceCharacter: Character, forceRestore = false): void {
	if (!modStorage.deviousPadlock?.state) return;
	if (isCheckingDeviousPadlocks) return;
	isCheckingDeviousPadlocks = true;

	try {
		for (const groupName of [...pendingRemoteDeviousPadlocks.keys()]) {
			tryRegisterPendingRemotePadlock(groupName);
		}

		let appearanceChanged = false;
		let didRestoreAnySlot = false;
		let sync = false;
		const now = Date.now();

		if (modStorage.deviousPadlock.itemGroups) {
			let padlocksChangedItemNames: string[] = [];

			// Global anti-flood check so DOGS can never trigger a Bondage Club disconnect loop
			globalRestoreBatchTimes = globalRestoreBatchTimes.filter((t) => now - t < GLOBAL_RESTORE_WINDOW_MS);
			const globalFloodBlocked = globalRestoreBatchTimes.length >= GLOBAL_RESTORE_MAX_BATCHES;
			if (globalFloodBlocked && !deviousPadlockTriggerCooldown.state) {
				deviousPadlockTriggerCooldown.state = true;
				logger.warn("DOGS detected rapid restore loop (likely BCX/curse conflict) - pausing enforcement for 60s");
				try {
					const text = document.createElement("p");
					text.style.margin = "0";
					text.textContent = "DOGS: Schnelle Konflikt-Schleife erkannt (z. B. durch BCX-Curse). Schloss-Wiederherstellung wurde für 60 Sekunden pausiert, um Abstürze/Disconnects zu verhindern.";
					messagesManager.sendLocal(text);
				} catch {
					// Ignore if chat DOM is not ready
				}
				window.setTimeout(() => {
					deviousPadlockTriggerCooldown.state = false;
					globalRestoreBatchTimes = [];
					scheduleCheckDeviousPadlocks(Player, 500, false);
				}, 60_000);
			}

			for (const group in modStorage.deviousPadlock.itemGroups ?? {}) {
				const groupName = group as AssetGroupItemName;
				const currentItem = InventoryGet(Player, groupName);
				const padlockSettings = getPadlockSettings(Player, groupName);
				if (!padlockSettings) continue;

				const savedItem = padlockSettings.item;
				const owner = padlockSettings.owner;
				let basePadlock = resolveSafeBaseLock(Player, owner, padlockSettings.baseLock);
				if (padlockSettings.baseLock && basePadlock !== padlockSettings.baseLock) {
					modStorage.deviousPadlock.itemGroups[groupName]!.baseLock = basePadlock;
					unsyncItemGroups([groupName], false);
					sync = true;
				}

				const nameSame = currentItem?.Asset?.Name === savedItem.name;

				if (nameSame && currentItem && currentItem.Property?.LockedBy === basePadlock) {
					currentItem.Property ??= {};
					if (currentItem.Property.IsDeviousLock !== true) {
						currentItem.Property.IsDeviousLock = true;
					}
				}

				const propertyMinimized = currentItem !== null ? ItemPropertiesCompress(currentItem) : {};
				const padlockSame = nameSame && isDeviousLock(currentItem) && currentItem?.Property?.LockedBy === basePadlock;

				const getValidProperties = (properties: ItemPropertiesMinimized | undefined) => {
					if (!CommonIsObject(properties)) return properties;
					const validProperties: ItemPropertiesMinimized = {};
					DEVIOUS_PADLOCK_ITEM_PROPERTIES_TO_COMPARE.forEach((p) => {
						if (Object.hasOwn(properties, p)) (validProperties as Record<any, any>)[p] = properties[p];
					});
					return validProperties;
				};

				const colorSame = colorsEqual(currentItem?.Color, savedItem.color);
				const craftSame = craftsEqual(currentItem?.Craft, savedItem.craft);
				const currentValidProps = getValidProperties(propertyMinimized);
				const savedValidProps = getValidProperties(savedItem.property);
				const propsSame = isEqual(
					normalizePropsForCompare(currentValidProps),
					normalizePropsForCompare(savedValidProps)
				);

				if (
					!nameSame ||
					!colorSame ||
					!craftSame ||
					!propsSame ||
					!padlockSame
				) {
					const allowKeyholderChange =
						hasKeyToPadlock(groupName, sourceCharacter, Player) &&
						(!forceRestore || (nameSame && padlockSame));

					if (allowKeyholderChange) {
						slotConflictStates.delete(groupName);
						if (!padlockSame) {
							delete modStorage.deviousPadlock.itemGroups[groupName];
							unsyncItemGroups([groupName], false);
						} else {
							modStorage.deviousPadlock.itemGroups[groupName]!.item = getSavedItemData(currentItem!);
						}
						sync = true;
					} else if (!deviousPadlockTriggerCooldown.state) {
						// Per-slot conflict / oscillation detection (prevents tug-of-war with BCX / BC+ curses)
						let slotState = slotConflictStates.get(groupName);
						if (!slotState) {
							slotState = {
								restoreTimes: [],
								pausedUntil: 0,
								strikeCount: 0,
								lastNoticeTime: 0
							};
							slotConflictStates.set(groupName, slotState);
						}

						if (now < slotState.pausedUntil) {
							continue;
						}

						slotState.restoreTimes = slotState.restoreTimes.filter((t) => now - t < SLOT_CONFLICT_WINDOW_MS);
						const lastRestoreTime = slotState.restoreTimes[slotState.restoreTimes.length - 1] ?? 0;
						const isRapidBounce = lastRestoreTime > 0 && (now - lastRestoreTime) < SLOT_RAPID_BOUNCE_MS;
						const isRecentCurseWakeup = (now - lastCurseWakeupTime) < CURSE_WAKEUP_HARMONIZE_WINDOW_MS;
						const isConflicting =
							isRapidBounce ||
							slotState.restoreTimes.length >= 2 ||
							(isRecentCurseWakeup && currentItem !== null);

						if (isConflicting) {
							const currentLockedBy = currentItem?.Property?.LockedBy;
							const currentHasValidBaseLock =
								!!currentLockedBy &&
								Object.values(BasePadlock).includes(currentLockedBy as BasePadlock);

							// If BCX/BC+ kept the exact same item with a valid base lock and only disagreed on properties/color/craft/baseLock,
							// harmonize DOGS's snapshot with the cursed item so both coexist without fighting!
							if (nameSame && currentItem && currentHasValidBaseLock && hasCurseModActive()) {
								currentItem.Property ??= {};
								currentItem.Property.IsDeviousLock = true;
								modStorage.deviousPadlock.itemGroups[groupName]!.baseLock = currentLockedBy as BasePadlock;
								modStorage.deviousPadlock.itemGroups[groupName]!.item = getSavedItemData(currentItem);
								unsyncItemGroups([groupName], false);
								slotState.restoreTimes = [];
								slotState.pausedUntil = now + 15_000;
								sync = true;
								sendLocalConflictNotice(
									groupName,
									`DOGS: Schloss auf ${groupName} wurde automatisch an deinen BCX-/Curse-Zustand angepasst, um Konflikte zu vermeiden.`
								);
								continue;
							}

							// Otherwise (e.g. BCX cursed a different item or unlocked item on this slot), pause only this slot
							slotState.strikeCount++;
							const pauseMs = (isRecentCurseWakeup || slotState.strikeCount >= 2) ? 5 * 60 * 1000 : 2 * 60 * 1000;
							slotState.pausedUntil = now + pauseMs;
							slotState.restoreTimes = [];
							sendLocalConflictNotice(
								groupName,
								`DOGS: Konflikt auf ${groupName} erkannt (z. B. durch BCX-Curse). Schutz für diesen Slot wurde für ${Math.round(pauseMs / 1000)}s pausiert, um Abstürze zu verhindern.`
							);
							continue;
						}

						const savedAsset = AssetGet(Player.AssetFamily, groupName, savedItem.name);
						if (!savedAsset) {
							logger.warn("Invalid asset: " + savedItem.name);
							continue;
						}

						let newItem: Item | null = null;

						if (nameSame && currentItem) {
							if (savedItem.color) currentItem.Color = savedItem.color;
							if (savedItem.craft) {
								currentItem.Craft = cloneDeep(savedItem.craft);
							} else {
								delete currentItem.Craft;
							}

							currentItem.Property ??= {};

							applyProtectedProperties(currentItem.Property, savedItem.property);

							basePadlock = ensureValidatedDeviousLock(currentItem, groupName, owner, basePadlock);
							ValidationSanitizeProperties(Player, currentItem);
							applyProtectedProperties(currentItem.Property, savedItem.property);
							basePadlock = ensureValidatedDeviousLock(currentItem, groupName, owner, basePadlock);

							newItem = currentItem;
						} else {
							// Remove any foreign item currently occupying the slot first so it cannot block restoring the original item
							for (let i = Player.Appearance.length - 1; i >= 0; i--) {
								if (Player.Appearance[i]?.Asset?.Group?.Name === groupName) {
									Player.Appearance.splice(i, 1);
								}
							}

							const difficulty = savedAsset.Difficulty;
							newItem = InventoryWear(Player, savedItem.name, groupName, savedItem.color, difficulty, Player.MemberNumber, savedItem.craft, false);

							// Fallback if InventoryWear was blocked or returned a mismatched item
							if (!newItem || newItem.Asset?.Name !== savedItem.name) {
								for (let i = Player.Appearance.length - 1; i >= 0; i--) {
									if (Player.Appearance[i]?.Asset?.Group?.Name === groupName) {
										Player.Appearance.splice(i, 1);
									}
								}
								const bundledItem = ServerBundledItemToAppearanceItem(Player.AssetFamily, {
									Name: savedItem.name,
									Color: savedItem.color,
									Craft: savedItem.craft,
									Property: savedItem.property,
									Group: groupName
								});
								if (bundledItem && bundledItem.Asset?.Name === savedItem.name) {
									Player.Appearance.push(bundledItem);
									newItem = bundledItem;
								} else {
									logger.warn(`Unable to restore saved item ${savedItem.name} on ${groupName}`);
									continue;
								}
							}

							newItem.Property ??= {};
							applyProtectedProperties(newItem.Property, savedItem.property);
							basePadlock = ensureValidatedDeviousLock(newItem, groupName, owner, basePadlock);
							ValidationSanitizeProperties(Player, newItem);
							applyProtectedProperties(newItem.Property, savedItem.property);
							basePadlock = ensureValidatedDeviousLock(newItem, groupName, owner, basePadlock);
						}

						if (newItem.Asset?.Name !== savedItem.name) {
							logger.warn(`Refusing to overwrite saved item ${savedItem.name} with ${newItem.Asset?.Name} on ${groupName}`);
							continue;
						}

						slotState.restoreTimes.push(now);
						const afterSaveData = getSavedItemData(newItem);

						modStorage.deviousPadlock.itemGroups[groupName]!.item = afterSaveData;
						if (!padlockSame) {
							padlocksChangedItemNames.push(newItem.Craft?.Name ? newItem.Craft.Name : newItem.Asset.Description);
						}

						appearanceChanged = true;
						didRestoreAnySlot = true;
						sync = true;
					}
				}
			}

			if (didRestoreAnySlot) {
				globalRestoreBatchTimes.push(now);
			}

			if (ServerPlayerIsInChatRoom() && didRestoreAnySlot) {
				if (padlocksChangedItemNames.length === 1) {
					messagesManager.sendAction(`Devious padlock appears again on ${getNickname(Player)}'s ${padlocksChangedItemNames[0]}`);
				}
				if (padlocksChangedItemNames.length > 1) {
					messagesManager.sendAction(`Devious padlock appears again on ${getNickname(Player)}'s: ${padlocksChangedItemNames.join(", ")}`);
				}
				if (deviousPadlockTriggerCooldown.count === 0) {
					deviousPadlockTriggerCooldown.firstTriggerTime = Date.now();
				}
				deviousPadlockTriggerCooldown.count++;
				if (deviousPadlockTriggerCooldown.count > DEVIOUS_PADLOCK_MAX_TRIGGER_COUNT) {
					deviousPadlockTriggerCooldown.count = 0;
					if ((Date.now() - deviousPadlockTriggerCooldown.firstTriggerTime) < DEVIOUS_PADLOCK_MINIMUM_FIRST_TRIGGER_INTERVAL) {
						deviousPadlockTriggerCooldown.state = true;
						messagesManager.sendAction(`[COOLDOWN] Devious padlocks were disabled for ${DEVIOUS_PADLOCK_COOLDOWN_TIME / (1000 * 60)} minutes, ask any keyholder to remove padlock which conflicts. Please disable DOGS mod if this message repeats`);
						setTimeout(() => {
							deviousPadlockTriggerCooldown.state = false;
							scheduleCheckDeviousPadlocks(Player, 500, false);
						}, DEVIOUS_PADLOCK_COOLDOWN_TIME);
					}
				}
			}
		}

		Player.Appearance.forEach((item) => {
			if (
				isDeviousLock(item) &&
				Object.values(BasePadlock).includes(item.Property?.LockedBy as BasePadlock)
			) {
				const groupName = item.Asset.Group.Name as AssetGroupItemName;
				if (
					!modStorage.deviousPadlock.itemGroups ||
					!modStorage.deviousPadlock.itemGroups[groupName]
				) {
					if (
						!sourceCharacter ||
						typeof sourceCharacter.MemberNumber !== "number" ||
						!canPutDeviousPadlock(groupName, sourceCharacter, Player) ||
						deviousPadlockTriggerCooldown.state
					) {
						delete item.Property.IsDeviousLock;
						InventoryUnlock(Player, groupName);
						appearanceChanged = true;
					} else {
						registerDeviousPadlockInModStorage(groupName, sourceCharacter.MemberNumber);
						sync = true;
					}
				}
			}
		});

		if (sync) {
			syncStorage();
		}

		if (appearanceChanged) {
			CharacterRefresh(Player, true);
			if (ServerPlayerIsInChatRoom()) {
				ChatRoomCharacterUpdate(Player);
			} else if (typeof ServerPlayerAppearanceSync === "function") {
				ServerPlayerAppearanceSync();
			}
		}
	} finally {
		isCheckingDeviousPadlocks = false;
	}
}

function checkDeviousPadlocksTimers(): void {
	if (!modStorage.deviousPadlock.itemGroups || deviousPadlockTriggerCooldown.state) return;
	let didUnlock = false;
	for (const _groupName in modStorage.deviousPadlock.itemGroups ?? {}) {
		const groupName = _groupName as AssetGroupItemName;
		const unlockTime = getPadlockSettings(Player, groupName)?.unlockTime;
		const item = InventoryGet(Player, groupName);
		if (!item) continue;
		if (unlockTime && new Date(unlockTime) < new Date()) {
			const itemName = smartGetItemName(item);
			messagesManager.sendAction(`The devious padlock opens on ${getNickname(Player)}'s ${itemName} with loud click`);
			delete modStorage.deviousPadlock.itemGroups[groupName];
			unsyncItemGroups([groupName], false);
			syncStorage();
			InventoryUnlock(Player, groupName);
			didUnlock = true;
		}
	}
	if (didUnlock) {
		ChatRoomCharacterUpdate(Player);
	}
}

export async function hashCombination(combination: string): Promise<string> {
	const data = new TextEncoder().encode(combination);
	const hashBuffer = await crypto.subtle.digest("SHA-256", data);
	const hashArray = Array.from(new Uint8Array(hashBuffer));
	const hashHex = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
	return hashHex;
}

function applyEffectiveBaseLockToPadlock(groupName: AssetGroupItemName): boolean {
	const item = InventoryGet(Player, groupName);
	if (!item) return false;
	const padlockSettings = getPadlockSettings(Player, groupName);
	if (!padlockSettings) return false;
	if (item.Asset.Name !== padlockSettings.item.name) return false;
	const isLegacyPadlockState = Object.values(BasePadlock).includes(item.Property?.LockedBy as BasePadlock);
	if (!isDeviousLock(item) && !isLegacyPadlockState) return false;
	item.Property ??= {};
	item.Property.IsDeviousLock = true;
	const previousLockedBy = item.Property.LockedBy;
	const previousLockMemberNumber = item.Property.LockMemberNumber;
	const baseLock = resolveSafeBaseLock(Player, padlockSettings.owner, padlockSettings.baseLock);
	const effectiveLockMemberNumber = getEffectiveLockMemberNumber(Player, padlockSettings.owner, baseLock);
	let changed = false;
	if (padlockSettings.baseLock && baseLock !== padlockSettings.baseLock) {
		modStorage.deviousPadlock.itemGroups![groupName]!.baseLock = baseLock;
		unsyncItemGroups([groupName], false);
		changed = true;
	}
	if (previousLockedBy !== baseLock || previousLockMemberNumber !== effectiveLockMemberNumber) {
		const appliedBaseLock = ensureValidatedDeviousLock(item, groupName, padlockSettings.owner, baseLock);
		modStorage.deviousPadlock.itemGroups![groupName]!.baseLock = appliedBaseLock;
		modStorage.deviousPadlock.itemGroups![groupName]!.item = getSavedItemData(item);
		changed = true;
	}
	return changed;
}


export function syncPadlockConfigurationWithItemGroups(groupNames: AssetGroupItemName[], config: Omit<DeviousPadlockSettings, "item" | "owner">, push = true) {
	const uniqueGroupNames = [...new Set(groupNames)];
	unsyncItemGroups(uniqueGroupNames, false);
	modStorage.deviousPadlock.synced ??= [];
	const sameConfig = modStorage.deviousPadlock.synced.find(({ groupNames, ...rest }) => isEqual(rest, config));
	if (sameConfig) {
		sameConfig.groupNames = [...new Set([...sameConfig.groupNames, ...uniqueGroupNames])];
	} else {
		modStorage.deviousPadlock.synced.push({
			...config,
			groupNames: uniqueGroupNames
		});
	}
	let shouldPushChatRoomUpdate = false;
	for (const groupName of uniqueGroupNames) {
		if (applyEffectiveBaseLockToPadlock(groupName)) {
			shouldPushChatRoomUpdate = true;
		}
	}
	if (shouldPushChatRoomUpdate && ServerPlayerIsInChatRoom()) {
		ChatRoomCharacterUpdate(Player);
	}
	if (push) syncStorage();
}

export function unsyncItemGroups(groupNames: AssetGroupItemName[], push = true) {
	if (!modStorage.deviousPadlock.synced) return;
	modStorage.deviousPadlock.synced = modStorage.deviousPadlock.synced.map((config) => {
		config.groupNames ??= [];
		config.groupNames = config.groupNames.filter((g) => !groupNames.includes(g));
		return config;
	}).filter((config) => config.groupNames.length > 0);
	if (push) syncStorage();
}

export function isItemGroupSynced(target: Character, groupName: AssetGroupItemName): boolean {
	if (target.IsPlayer()) {
		if (!modStorage.deviousPadlock.synced) return false;
		return modStorage.deviousPadlock.synced.some((config) => config.groupNames?.includes(groupName));
	}
	if (!target.DOGS?.deviousPadlock?.synced) return false;
	return target.DOGS.deviousPadlock.synced.some((config) => config.groupNames?.includes(groupName));
}

export function getSyncConfigOfItemGroup(target: Character, groupName: AssetGroupItemName): Omit<DeviousPadlockSettings, "item" | "owner"> | null {
	if (target.IsPlayer()) {
		if (!modStorage.deviousPadlock.synced) return null;
		const config = modStorage.deviousPadlock.synced.find((c) => c.groupNames.includes(groupName));
		if (!config) return null;
		const { groupNames, ...syncConfig } = config;
		return syncConfig;
	}
	if (!target.DOGS?.deviousPadlock?.synced) return null;
	const config = target.DOGS.deviousPadlock.synced.find((c) => c.groupNames.includes(groupName));
	if (!config) return null;
	const { groupNames, ...syncConfig } = config;
	return syncConfig;
}

export function isItemGroupSyncedWithConfig(
	target: Character,
	groupName: AssetGroupItemName,
	config: Omit<DeviousPadlockSettings, "item" | "owner">
): boolean {
	if (target.IsPlayer()) {
		if (!modStorage.deviousPadlock.synced) return false;
		return modStorage.deviousPadlock.synced.some((c) => {
			const { groupNames, ..._c } = c;
			return groupNames?.includes(groupName) && isEqual(_c, config);
		});
	}
	if (!target.DOGS?.deviousPadlock?.synced) return false;
	return target.DOGS.deviousPadlock.synced.some((c) => {
		const { groupNames, ..._c } = c;
		return groupNames?.includes(groupName) && isEqual(_c, config);
	});
}

export async function loadDeviousPadlock(): Promise<void> {
	if (hasLoadedDeviousPadlock) return;
	try {
		await waitFor(padlockAssetIsReady);
	} catch {
		logger.error("DeviousPadlock boot timed out: ItemMisc asset group is not ready");
		return;
	}

	createDeviousPadlock();
	hasLoadedDeviousPadlock = true;
	let needsSync = false;
	let shouldPushChatRoomUpdate = false;
	Object.keys(modStorage.deviousPadlock.itemGroups ?? {}).forEach((g) => {
		const groupName = g as AssetGroupItemName;
		const itemGroup = modStorage.deviousPadlock.itemGroups![groupName]!;
		const padlockSettings = getPadlockSettings(Player, groupName);
		if (!padlockSettings) return;

		const baseLock = padlockSettings.baseLock;
		if (
			baseLock === BasePadlock.LOVERS &&
			getLoverMemberNumbers(Player).length === 0 &&
			(Player.Lovership?.length ?? 0) === 0
		) {
			delete modStorage.deviousPadlock.itemGroups![groupName];
			unsyncItemGroups([groupName], false);
			needsSync = true;
			return;
		}
		if (
			baseLock === BasePadlock.OWNER &&
			Player.IsOwned() === false
		) {
			delete modStorage.deviousPadlock.itemGroups![groupName];
			unsyncItemGroups([groupName], false);
			needsSync = true;
			return;
		}
		if (baseLock && !isValidBaseLockForOwner(Player, padlockSettings.owner, baseLock)) {
			modStorage.deviousPadlock.itemGroups![groupName]!.baseLock = BasePadlock.EXCLUSIVE;
			unsyncItemGroups([groupName], false);
			needsSync = true;
		}
		const appearanceItem = ServerBundledItemToAppearanceItem(Player.AssetFamily, {
			Name: itemGroup.item.name,
			Color: itemGroup.item.color,
			Craft: itemGroup.item.craft,
			Property: itemGroup.item.property,
			Group: groupName
		});
		if (!appearanceItem) {
			delete modStorage.deviousPadlock.itemGroups![groupName];
			unsyncItemGroups([groupName], false);
			needsSync = true;
			return;
		};
		const changed = ValidationSanitizeProperties(Player, appearanceItem);
		if (changed) {
			modStorage.deviousPadlock.itemGroups![groupName]!.item = getSavedItemData(appearanceItem);
			needsSync = true;
		}
		if (!isBcxOrCurseModExpected() && applyEffectiveBaseLockToPadlock(groupName)) {
			needsSync = true;
			shouldPushChatRoomUpdate = true;
		}
	});
	if (shouldPushChatRoomUpdate && ServerPlayerIsInChatRoom()) {
		ChatRoomCharacterUpdate(Player);
	}
	if (needsSync) {
		syncStorage();
	}
	scheduleCheckAfterCurseModsReady(Player, true);
	setInterval(checkDeviousPadlocksTimers, 1000);

	window.InspectDeviousPadlockBackground = "Sheet";
	window.InspectDeviousPadlockLoad = async () => {
		if (!CurrentCharacter || !CurrentCharacter.FocusGroup) return;
		const groupName = CurrentCharacter.FocusGroup.Name as AssetGroupItemName;
		if (!getPadlockSettings(CurrentCharacter, groupName)) {
			if (ChatRoomData !== null) CommonSetScreen("Online", "ChatRoom");
			else CommonSetScreen("Room", "MainHall");
			return;
		}
		syncRemoteDeviousLockFlags(CurrentCharacter);
		setSubscreen(
			new DeviousPadlockSettingsSubscreen({
				mode: "inspect-padlock",
				itemGroup: CurrentCharacter.FocusGroup,
				target: CurrentCharacter
			})
		);
	};
	window.InspectDeviousPadlockRun = () => {
		getCurrentSubscreen()?.run?.();
	};
	window.InspectDeviousPadlockClick = () => {
		getCurrentSubscreen()?.click?.();
	};
	window.InspectDeviousPadlockResize = () => {
		getCurrentSubscreen()?.resize?.();
	};

	ServerPlayerChatRoom.register({
		screen: "InspectDeviousPadlock" as ScreenName,
		callback: () => getCurrentSubscreen() instanceof DeviousPadlockSettingsSubscreen
	});

	messagesManager.onPacket("putDeviousPadlock", (data, sender) => {
		const groupName = (data as { groupName?: string } | undefined)?.groupName as AssetGroupItemName | undefined;
		if (!groupName || !sender || typeof sender.MemberNumber !== "number") return;
		const group = AssetGroupGet("Female3DCG", groupName);
		if (!group || !group.IsItem()) return;
		if (!modStorage.deviousPadlock?.state || deviousPadlockTriggerCooldown.state) return;
		if (!canPutDeviousPadlock(groupName, sender, Player)) return;
		if (modStorage.deviousPadlock?.itemGroups?.[groupName]) return;

		pendingRemoteDeviousPadlocks.set(groupName, {
			ownerId: sender.MemberNumber,
			expiresAt: Date.now() + 8000
		});

		if (!tryRegisterPendingRemotePadlock(groupName)) {
			window.setTimeout(() => tryRegisterPendingRemotePadlock(groupName), 300);
			window.setTimeout(() => tryRegisterPendingRemotePadlock(groupName), 1000);
		}
	});

	messagesManager.onPacket("changePadlockSettings", UpdatePadlockMessageDto, async (data: UpdatePadlockMessageDto, sender) => {
		const result = await validatePadlockSettingsUpdate(sender, data.config, data.groupName);
		if (!result.valid) {
			logger.warn("Ignored invalid padlock update packet:", data);
			return;
		}
		changePadlockSettings(data.groupName, result.data);
		const itemName = smartGetItemName(InventoryGet(Player, data.groupName)!);
		messagesManager.sendAction(
			`${getNickname(sender)} changed devious padlock's configurations on ${getNickname(Player)}'s ${itemName}`
		);
	});

	messagesManager.onPacket(
		"syncPadlockConfigurations",
		SyncPadlockMessageDto,
		async (data: SyncPadlockMessageDto, sender) => {
			const validGroups: AssetGroupItemName[] = [];
			for (const groupName of data.groupNames) {
				const result = await validatePadlockSettingsUpdate(sender, data.settings, groupName);
				if (result.valid) validGroups.push(groupName);
			}
			if (validGroups.length > 0) {
				syncPadlockConfigurationWithItemGroups(validGroups, data.settings);
			}
		}
	);

	messagesManager.onPacket("removePadlock", RemovePadlockMessageDto, async (data: RemovePadlockMessageDto, sender) => {
		const itemGroups = (modStorage.deviousPadlock.itemGroups ??= {});
		const groupName = data.groupName;
		const item = InventoryGet(Player, groupName);
		if (!item) return;

		if (!!itemGroups[groupName]) {
			if (
				await hashCombination(data.combination) ===
				itemGroups[groupName].combination?.hash
			) {
				const itemName = smartGetItemName(item);
				delete modStorage.deviousPadlock.itemGroups[data.groupName];
				unsyncItemGroups([data.groupName], false);
				InventoryUnlock(Player, data.groupName);
				ChatRoomCharacterUpdate(Player);
				syncStorage();
				messagesManager.sendAction(
					`${getNickname(sender)} entered the correct combination and devious padlock was unlocked on ${getNickname(Player)}'s ${itemName}`
				);
			}
		}
	});

	Object.values(BasePadlock).forEach((baseLock) => {
		if (baseLock === BasePadlock.LOVERS) return;
		hookFunction(`InventoryItemMisc${baseLock}DrawHook`, HookPriority.ADD_BEHAVIOR, (args, next) => {
			if (!CurrentCharacter || !CurrentCharacter.FocusGroup) return next(args);
			const item = InventoryGet(CurrentCharacter, CurrentCharacter.FocusGroup.Name);
			if (item && isDeviousLock(item, CurrentCharacter) && (CurrentCharacter.IsPlayer() || CurrentCharacter.DOGS)) {
				inspectDeviousPadlock();
				return;
			}
			return next(args);
		});
	});

	hookFunction("DialogCanUnlock", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const [target, item] = args;
		const itemGroupName = item.Asset?.Group?.Name as AssetGroupItemName;
		if (isDeviousLock(item, target) && (target.IsPlayer() || target.DOGS)) {
			if (
				target.IsPlayer() &&
				!modStorage.deviousPadlock.itemGroups?.[itemGroupName]
			) {
				registerDeviousPadlockInModStorage(itemGroupName, Number(item.Property.LockMemberNumber ?? Player.MemberNumber));
			}
			return hasKeyToPadlock(item.Asset.Group.Name as AssetGroupItemName, Player, target);
		}
		return next(args);
	});

	hookFunction("InventoryUnlock", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const [target, itemOrGroupName] = args;
		const item = typeof itemOrGroupName === "string" ? InventoryGet(target, itemOrGroupName) : itemOrGroupName;
		if (isDeviousLock(item, target)) {
			delete item.Property.IsDeviousLock;
			if (target?.IsPlayer() && item?.Asset?.Group?.Name) {
				const groupName = item.Asset.Group.Name as AssetGroupItemName;
				if (
					modStorage.deviousPadlock?.itemGroups?.[groupName] &&
					hasKeyToPadlock(groupName, Player, Player)
				) {
					delete modStorage.deviousPadlock.itemGroups[groupName];
					unsyncItemGroups([groupName], false);
					syncStorage();
				}
			}
		}
		return next(args);
	});

	hookFunction("InventoryLock", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const [C, Item, Lock, MemberNumber] = args as [Character, Item | AssetGroupName, Item | AssetLockType, null | number | string];
		const lockName = typeof Lock === "string" ? Lock : Lock?.Asset?.Name;
		if (lockName === deviousPadlock.Name) {
			args[2] = BasePadlock.EXCLUSIVE;
			const targetItemBefore = typeof Item === "string" ? InventoryGet(C, Item) : Item;
			if (targetItemBefore) {
				targetItemBefore.Property ??= {};
				targetItemBefore.Property.IsDeviousLock = true;
			}
			const ret = next(args);
			const targetItemAfter = typeof Item === "string" ? InventoryGet(C, Item) : Item;
			if (targetItemAfter) {
				targetItemAfter.Property ??= {};
				targetItemAfter.Property.IsDeviousLock = true;
				const groupName = targetItemAfter.Asset?.Group?.Name as AssetGroupItemName | undefined;
				if (C && !C.IsPlayer() && groupName && C.DOGS) {
					messagesManager.sendPacket("putDeviousPadlock", {
						groupName
					}, C.MemberNumber);
				}
			}
			return ret;
		}
		return next(args);
	});

	hookFunction("ItemPropertiesCompress", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const item = args[0] as Item | undefined;
		const result = next(args);

		if (!result || typeof result !== "object") return result;

		if (
			item?.Property?.IsDeviousLock === true ||
			(typeof item?.Property?.LockMessage === "string" && item.Property.LockMessage.startsWith("\u200b"))
		) {
			(result as Record<string, unknown>).IsDeviousLock = true;
		}

		return result;
	});

	hookFunction("ItemPropertiesDecompress", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const item = args[0] as Item | undefined;
		const properties = args[1] as ItemPropertiesMinimized | undefined;
		const result = next(args);

		if (!item?.Property) return result;

		const lockedBy = item.Property.LockedBy;
		const isBaseLock =
			!!lockedBy && Object.values(BasePadlock).includes(lockedBy as BasePadlock);

		if (!isBaseLock) return result;

		const fromPayload = properties != null && (properties as Record<string, unknown>).IsDeviousLock === true;
		const fromItem = item.Property.IsDeviousLock === true;
		const fromMarker =
			typeof item.Property.LockMessage === "string" &&
			item.Property.LockMessage.startsWith("\u200b");

		if (fromPayload || fromItem || fromMarker) {
			item.Property.IsDeviousLock = true;
		}
		return result;
	});

	hookFunction("DialogSetStatus", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const C = CurrentCharacter!;
		const [status] = args;
		if (
			typeof status === "string" &&
			status.startsWith("This looks like its locked by a") &&
			isDeviousLock(InventoryGet(C, C.FocusGroup!.Name), C) &&
			(C.IsPlayer() || C.DOGS)
		) {
			if (C.IsPlayer()) {
				args[0] = "This looks like its locked by a devious padlock, you are totally helpless :3";
			} else {
				args[0] = `This looks like its locked by a devious padlock, ${getNickname(C)} is totally helpless :3`;
			}
		}
		return next(args);
	});

	hookFunction("ChatRoomSync", HookPriority.OBSERVE, (args, next) => {
		const ret = next(args);
		if (Array.isArray(ChatRoomCharacter)) {
			ChatRoomCharacter.forEach((c) => syncRemoteDeviousLockFlags(c));
		}
		// Wait until BCX/BC+ is loaded and finishes waking up curses first
		scheduleCheckAfterCurseModsReady(Player, true);
		return ret;
	});

	hookFunction("ChatRoomCharacterItemUpdate", HookPriority.OBSERVE, (args, next) => {
		if (remoteControlIsInteracting) return next(args);
		const ret = next(args);
		const [target, group] = args;
		onAppearanceChange(Player, target);
		return ret;
	});

	hookFunction("ChatRoomSyncItem", HookPriority.OBSERVE, (args, next) => {
		next(args);
		const [data] = args;
		const item = data?.Item;
		const target1 = getPlayer(data?.Source);
		const target2 = getPlayer(item?.Target);
		if (!target1 || !target2) return;
		onAppearanceChange(target1, target2);
	});

	hookFunction("ChatRoomSyncSingle", HookPriority.OBSERVE, (args, next) => {
		next(args);
		const [data] = args;
		const target1 = getPlayer(data?.SourceMemberNumber);
		const target2 = getPlayer(data?.Character?.MemberNumber);
		if (!target1 || !target2) return;
		onAppearanceChange(target1, target2);
	});

	hookFunction("ElementButton.CreateForAsset", HookPriority.OBSERVE, (args, next) => {
		args[4] ??= {};
		const asset: Asset = "Asset" in args[1] ? args[1].Asset : args[1];
		switch (asset.Name) {
			case deviousPadlock.Name:
				args[4].image = deviousPadlockImage;
				break;
		}
		return next(args);
	});

	hookFunction("DialogInventoryAdd", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const [C, item, isWorn, sortOrder] = args;
		const asset = item.Asset;

		if (
			asset.Name === deviousPadlock.Name &&
			!C.IsPlayer() &&
			!C.DOGS
		) return;
		return next(args);
	});

	interface DeviousInventoryIcon {
		name: string;
		iconSrc: string;
		tooltipText: String;
	}

	hookFunction("DialogGetLockIcon", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const item: Item = args[0];
		if (InventoryItemHasEffect(item, "Lock")) {
			if (isDeviousLock(item, CurrentCharacter)) {
				if (CurrentCharacter !== null && !CurrentCharacter.IsPlayer() && !CurrentCharacter.DOGS) {
					return next(args);
				}
				const icon: DeviousInventoryIcon = {
					name: deviousPadlock.Name,
					iconSrc: deviousPadlockImage,
					tooltipText: `Locked with Devious Padlock from DOGS mod`
				};
				return [icon] as unknown as InventoryIcon[];
			}
		}
		return next(args);
	});

	hookFunction("InventoryIsPermissionBlocked", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const [C, AssetName, AssetGroup, AssetType] = args;
		if (AssetName === deviousPadlock.Name) return !canPutDeviousPadlock(AssetGroup as AssetGroupItemName, Player, C);
		return next(args);
	});

	hookFunction("InventoryTogglePermission", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const item: Item = args[0];
		if (item.Asset.Name === deviousPadlock.Name) return undefined as never;
		return next(args);
	});

	hookFunction("DrawPreviewIcons", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const icons = args[0];
		if (CommonIsArray(icons)) args[0] = icons.map((i: InventoryIcon | DeviousInventoryIcon) => typeof i === "string" ? i : i.name as InventoryIcon);
		return next(args);
	});

	hookFunction("DrawImageResize", HookPriority.ADD_BEHAVIOR, (args, next) => {
		if (args[0] === `Assets/Female3DCG/ItemMisc/Preview/${deviousPadlock.Name}.png`) {
			args[0] = deviousPadlockImage;
		}
		return next(args);
	});

	hookFunction("DialogExtendItem", HookPriority.ADD_BEHAVIOR, (args, next) => {
		const [item, sourceItem] = args;
		const target = CurrentCharacter;
		if (isDeviousLock(sourceItem, target) && (!target || target.IsPlayer() || target.DOGS)) {
			inspectDeviousPadlock();
			return;
		}
		return next(args);
	});

	hookFunction("CommandExecute", HookPriority.ADD_BEHAVIOR, (args, next) => {
		if (modStorage.deviousPadlock.itemGroups === undefined || Object.keys(modStorage.deviousPadlock.itemGroups).length === 0) return next(args);
		for (const _itemGroup in modStorage.deviousPadlock.itemGroups ?? {}) {
			const itemGroup = _itemGroup as AssetGroupItemName;
			if (getPadlockSettings(Player, itemGroup)?.preventCheatCommands) {
				break;
			} else {
				const len = Object.keys(modStorage.deviousPadlock.itemGroups!).length;
				if (itemGroup === Object.keys(modStorage.deviousPadlock.itemGroups!)[len - 1]) {
					return next(args);
				}
			}
		}
		const command = args[0].toLowerCase().trim();
		let prevent = false;
		KNOWN_CHEAT_COMMANDS.forEach((c) => {
			if (command?.startsWith(c)) {
				messagesManager.sendAction(
					`${getNickname(
						Player
					)} tried to use cheat command ${c}`
				);
				return prevent = true;
			}
		});
		if (prevent) return false;
		return next(args);
	});

	// Replace DeviousPadlock asset references in outgoing chat actions with plain text
	// so players without DOGS see "devious padlock" instead of an unresolved "NextAsset" tag.
	hookFunction("ServerSend", HookPriority.ADD_BEHAVIOR, (args, next) => {
		try {
			const [command, data] = args as [string, unknown];
			if (command === "ChatRoomChat") {
				if (isCurseWakeupPayload(data)) {
					onCurseWakeupDetected();
				}
				if (
					CommonIsObject(data) &&
					Array.isArray((data as { Dictionary?: unknown }).Dictionary)
				) {
					const chatData = data as Record<string, unknown> & { Dictionary: unknown[] };
					let modified = false;
					const nextDictionary = chatData.Dictionary.map((entry) => {
						if (
							CommonIsObject(entry) &&
							(entry as Record<string, unknown>).AssetName === deviousPadlock.Name &&
							typeof (entry as Record<string, unknown>).Tag === "string"
						) {
							modified = true;
							return {
								Tag: (entry as Record<string, unknown>).Tag,
								Text: "devious padlock"
							};
						}
						return entry;
					});
					if (modified) {
						(args as unknown[])[1] = {
							...chatData,
							Dictionary: nextDictionary
						};
					}
				}
			}
		} catch (error) {
			logger.warn("Failed to rewrite DeviousPadlock chat action:", error);
		}
		return next(args);
	});

	hookFunction("ChatRoomMessage", HookPriority.OBSERVE, (args, next) => {
		try {
			const [data] = args as [unknown];
			if (
				CommonIsObject(data) &&
				(data as Record<string, unknown>).Sender === Player.MemberNumber &&
				isCurseWakeupPayload(data)
			) {
				onCurseWakeupDetected();
			}
		} catch {
			// Ignore malformed chat payloads
		}
		return next(args);
	});

	hookFunction("TextLoad", HookPriority.OVERRIDE_BEHAVIOR, (args, next) => {
		if ((CurrentScreen as string) === "InspectDeviousPadlock") {
			return undefined as never;
		}
		return next(args);
	});
}
