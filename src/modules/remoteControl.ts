import { modStorage } from "./storage";
import { applyRemoteControlAppearanceUpdate } from "./deviousPadlock";
import { getNickname } from "zois-core";
import { HookPriority } from "zois-core/mod-sdk";
import { safeHookOptional } from "./safeHook";
import { messagesManager } from "zois-core/messaging";
import { toastsManager } from "zois-core/toasts";
import { logger } from "zois-core/logging";

export let remoteControlIsInteracting: boolean = false;
export const setRemoteControlIsInteracting = (value: boolean) => remoteControlIsInteracting = value;
export const remoteControlControllers: number[] = [];

// Prevents duplicate remoteControlUpdate requests if the user double-clicks Back/Exit
let isSendingRemoteControlUpdate: boolean = false;

export enum RemoteConnectMinimumRole {
	FRIEND = 0,
	WHITELIST = 1,
	LOVER = 2,
	OWNER = 3
}

/**
 * Checks whether the given member number is allowed to connect via DOGS Remote Control.
 */
export function hasPermissionForRemoteControl(targetId: number): boolean {
	if (!modStorage.remoteControl.state) return false;
	if (modStorage.remoteControl.connectMinimumRole === RemoteConnectMinimumRole.WHITELIST) {
		return (
			Player.IsLoverOfMemberNumber(targetId) ||
			Player.IsOwnedByMemberNumber(targetId) ||
			Player.WhiteList.includes(targetId)
		);
	}
	if (modStorage.remoteControl.connectMinimumRole === RemoteConnectMinimumRole.LOVER) {
		return (
			Player.IsLoverOfMemberNumber(targetId) ||
			Player.IsOwnedByMemberNumber(targetId)
		);
	}
	if (modStorage.remoteControl.connectMinimumRole === RemoteConnectMinimumRole.OWNER) {
		return Player.IsOwnedByMemberNumber(targetId);
	}
	return Player.FriendList.includes(targetId);
}

/**
 * Resolves a guaranteed non-empty online ID string for CharacterLoadOnline,
 * because Player.OnlineID is undefined in modern Bondage Club versions (e.g. R134).
 */
function resolveSafeOnlineId(memberNumber: number, preferredId?: unknown): string {
	if (typeof preferredId === "string" && preferredId.trim() !== "") {
		return preferredId;
	}
	if (typeof preferredId === "number" && Number.isFinite(preferredId)) {
		return String(preferredId);
	}
	if (Array.isArray(ChatRoomCharacter)) {
		const roomChar = ChatRoomCharacter.find((ch) => ch.MemberNumber === memberNumber);
		if (roomChar && typeof roomChar.OnlineID === "string" && roomChar.OnlineID.trim() !== "") {
			return roomChar.OnlineID;
		}
	}
	return `DOGS_RC_${memberNumber}`;
}

export function loadRemoteControl(): void {
	messagesManager.onRequest("remoteControlConnect", (data, sender, senderName) => {
		const senderNumber = typeof sender === "number" ? sender : sender.MemberNumber!;
		if (!hasPermissionForRemoteControl(senderNumber)) {
			return {
				rejectReason: `You don't fit minimum role`
			};
		}
		if (!ServerPlayerIsInChatRoom()) {
			return {
				rejectReason: "Target player is not in chat room right now"
			};
		}
		if (!remoteControlControllers.includes(senderNumber)) {
			remoteControlControllers.push(senderNumber);
		}
		messagesManager.sendLocal(`<b>${senderName} (${senderNumber})</b> remotely connected to you.`);

		const pb = typeof ServerPackItemPermissions === "function"
			? ServerPackItemPermissions(Player.PermissionItems)
			: { BlockItems: {}, LimitedItems: {} };

		return {
			bundle: {
				ID: resolveSafeOnlineId(Player.MemberNumber, Player.OnlineID),
				Name: Player.Name,
				ActivePose: Player.ActivePose,
				ArousalSettings: Player.ArousalSettings,
				AssetFamily: Player.AssetFamily,
				BlackList: Player.BlackList,
				BlockItems: pb.BlockItems,
				Creation: Player.Creation,
				Description: Player.Description,
				Difficulty: Player.Difficulty,
				FavoriteItems: {},
				Game: {},
				Inventory: {},
				LimitedItems: pb.LimitedItems,
				ItemPermission: Player.AllowedInteractions,
				AllowedInteractions: Player.AllowedInteractions,
				Lovership: Player.Lovership,
				LabelColor: Player.LabelColor,
				MemberNumber: Player.MemberNumber,
				Nickname: Player.Nickname,
				OnlineSharedSettings: Player.OnlineSharedSettings,
				Owner: Player.Owner,
				Ownership: Player.Ownership,
				Reputation: Player.Reputation,
				Title: Player.Title,
				WhiteList: Player.WhiteList.includes(senderNumber) ? [senderNumber] : [],
				Appearance: ServerAppearanceBundle(Player.Appearance),
			} as ServerAccountDataSynced
		};
	});

	messagesManager.onRequest("remoteControlUpdate", (data, sender, senderName) => {
		const senderNumber = typeof sender === "number" ? sender : sender.MemberNumber!;
		if (
			!hasPermissionForRemoteControl(senderNumber) ||
			!remoteControlControllers.includes(senderNumber) ||
			!data?.bundle
		) {
			return {
				wasChanged: false
			};
		}
		applyRemoteControlAppearanceUpdate(senderNumber, data.bundle);
		messagesManager.sendLocal(`<b>${senderName} (${senderNumber})</b> remotely changed your appearance.`);
		if (modStorage.remoteControl.notifyOthers ?? true) {
			messagesManager.sendAction(`${getNickname(Player)}'s appearance was remotely changed`);
		}
		const controllerIndex = remoteControlControllers.indexOf(senderNumber);
		if (controllerIndex !== -1) {
			remoteControlControllers.splice(controllerIndex, 1);
		}
		return {
			wasChanged: true
		};
	});

	safeHookOptional("DialogMenuButtonBuild", HookPriority.ADD_BEHAVIOR, (args, next) => {
		next(args);
		if (remoteControlIsInteracting && Array.isArray(DialogMenuButton)) {
			DialogMenuButton = DialogMenuButton.filter((btn) => btn !== "Activity");
		}
	});

	safeHookOptional("DialogLeave", HookPriority.ADD_BEHAVIOR, (args, next) => {
		if (remoteControlIsInteracting) {
			return DialogLeaveFocusItem();
		}
		return next(args);
	});

	safeHookOptional("DialogMenuBack", HookPriority.ADD_BEHAVIOR, async (args, next) => {
		const C = CurrentCharacter;
		if (remoteControlIsInteracting && C) {
			// If currently inside an extended item screen, only exit the item screen instead of closing remote control
			if (DialogFocusItem) {
				return next(args);
			}
			if (isSendingRemoteControlUpdate) return;
			isSendingRemoteControlUpdate = true;

			const toastId = toastsManager.spinner({
				title: "Updating appearance...",
				message: `Member number: ${C.MemberNumber}`
			});

			try {
				const response = await messagesManager.sendRequest<{
					wasChanged: boolean
				}>({
					type: "beep",
					message: "remoteControlUpdate",
					data: {
						bundle: ServerAppearanceBundle(C.Appearance)
					},
					target: C.MemberNumber!
				});

				toastsManager.removeSpinner(toastId);
				setRemoteControlIsInteracting(false);
				DialogLeave();

				if (response.isError) {
					return toastsManager.error({
						message: "Your changes weren't applied",
						duration: 5000
					});
				}

				if (response.data?.wasChanged) {
					toastsManager.success({
						message: "Your changes were applied",
						duration: 5000
					});
				} else {
					toastsManager.error({
						message: "Your changes weren't applied",
						duration: 5000
					});
				}
			} catch (error) {
				logger.error("Failed to send remoteControlUpdate:", error);
				toastsManager.removeSpinner(toastId);
				setRemoteControlIsInteracting(false);
				DialogLeave();
				toastsManager.error({
					message: "Your changes weren't applied",
					duration: 5000
				});
			} finally {
				isSendingRemoteControlUpdate = false;
			}
			return;
		}
		return next(args);
	});

	safeHookOptional("DialogDraw", HookPriority.OBSERVE, (args, next) => {
		if (!CurrentCharacter?.Canvas?.getContext("2d") || !CurrentCharacter?.CanvasBlink?.getContext("2d")) return next(args);
		if (!remoteControlIsInteracting) return next(args);
		next(args);
		CurrentCharacter.Canvas.getContext("2d")!.globalAlpha = 1.0;
		CurrentCharacter.CanvasBlink.getContext("2d")!.globalAlpha = 1.0;
		CharacterAppearanceBuildCanvas(CurrentCharacter);
	});

	CommandCombine({
		Tag: "connect",
		Description: "Remotely connect to target player using DOGS remote control",
		Action: async (argumentsString: string, message: string, args: string[]) => {
			const targetNumber = parseInt(args[0], 10);
			if (!targetNumber) {
				return messagesManager.sendLocal(
					`Example: /connect <member number>`
				);
			}
			if (targetNumber === Player.MemberNumber) {
				return toastsManager.error({
					title: "Invalid target",
					message: "You cannot remotely connect to yourself.",
					duration: 4000
				});
			}

			const toastId = toastsManager.spinner({
				title: "Connecting...",
				message: `Member number: ${targetNumber}`
			});

			const response = await messagesManager.sendRequest<{
				rejectReason?: string
				bundle?: ServerAccountDataSynced
			}>({
				type: "beep",
				message: "remoteControlConnect",
				target: targetNumber
			});

			toastsManager.removeSpinner(toastId);

			if (response.isError) {
				return toastsManager.error({
					title: "Connection was not established",
					message: "Something wrong happened... Maybe target player offline or not using DOGS?",
					duration: 6000
				});
			}

			if (response.data?.rejectReason) {
				return toastsManager.error({
					title: "Connection rejected",
					message: response.data.rejectReason,
					duration: 6000
				});
			}

			if (!response.data?.bundle) return;
			if (!ServerPlayerIsInChatRoom()) return;
			if (CurrentScreen !== "ChatRoom") CommonSetScreen("Online", "ChatRoom");

			try {
				// Ensure required fields like ID and MemberNumber are always populated before CharacterLoadOnline runs
				const safeBundle = {
					...response.data.bundle,
					ID: resolveSafeOnlineId(targetNumber, (response.data.bundle as { ID?: unknown }).ID),
					MemberNumber: response.data.bundle.MemberNumber ?? targetNumber,
					AssetFamily: response.data.bundle.AssetFamily ?? "Female3DCG",
					Appearance: Array.isArray(response.data.bundle.Appearance) ? response.data.bundle.Appearance : []
				} as ServerAccountDataSynced;

				const C = CharacterLoadOnline(safeBundle, targetNumber);
				setRemoteControlIsInteracting(true);
				ChatRoomFocusCharacter(C);
				if (!C.AllowItem) C.AllowItem = true;
				DialogChangeMode("items");
				DialogChangeFocusToGroup(C, "ItemArms");
			} catch (error) {
				setRemoteControlIsInteracting(false);
				logger.error("Failed to open remote control character dialog:", error);
				toastsManager.error({
					title: "Remote control failed",
					message: "Could not open target character menu. Check browser console for details.",
					duration: 6000
				});
			}
		}
	});
}
