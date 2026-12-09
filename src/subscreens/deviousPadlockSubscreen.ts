import { BaseSubscreen } from "zois-core/ui";
import { modStorage, syncStorage } from "modules/storage";
import { isImmersiveLockActive, PutPadlockMinimumRole } from "src/modules/deviousPadlock";
import { getText } from "zois-core/localization";
import deviousPadlockImage from "images/devious-padlock.png";

const putMinimumRolesOrder: PutPadlockMinimumRole[] = [
    PutPadlockMinimumRole.PUBLIC,
    PutPadlockMinimumRole.FRIEND,
    PutPadlockMinimumRole.WHITELIST,
    PutPadlockMinimumRole.LOVER,
    PutPadlockMinimumRole.OWNER
];

const putMinimumRolesNames: Record<PutPadlockMinimumRole, () => string> = {
    [PutPadlockMinimumRole.PUBLIC]: () => getText("common.minimum_roles.public"),
    [PutPadlockMinimumRole.FRIEND]: () => getText("common.minimum_roles.friend"),
    [PutPadlockMinimumRole.WHITELIST]: () => getText("common.minimum_roles.whitelist"),
    [PutPadlockMinimumRole.LOVER]: () => getText("common.minimum_roles.lover"),
    [PutPadlockMinimumRole.OWNER]: () => getText("common.minimum_roles.owner")
};

export class DeviousPadlockSubscreen extends BaseSubscreen {
    public get name(): string {
        return getText("common.devious_padlock");
    }

    public get buttonText(): string {
        return getText("common.devious_padlock");
    }

    public get buttonIcon(): string {
        return deviousPadlockImage;
    }

    public onLoad(): void {
        const immersiveLocked = isImmersiveLockActive();

        // Main Enable Devious Padlocks toggle (locked ON when Immersive Mode is active while wearing a lock)
        this.createCheckbox({
            text: "Enable Devious Padlocks",
            x: 150,
            y: 220,
            width: 850,
            isChecked: Boolean(modStorage.deviousPadlock?.state),
            isDisabled: () => isImmersiveLockActive(),
            onChange: () => {
                if (isImmersiveLockActive()) return;
                modStorage.deviousPadlock.state = !modStorage.deviousPadlock.state;
                syncStorage();
                this.setSubscreen(new DeviousPadlockSubscreen());
            }
        });

        // Optional user-controlled Immersive Mode toggle
        this.createCheckbox({
            text: "Immersive mode (prevent disabling while locked)",
            x: 150,
            y: 320,
            width: 950,
            isChecked: Boolean(modStorage.deviousPadlock?.immersive),
            isDisabled: () => isImmersiveLockActive(),
            onChange: () => {
                if (isImmersiveLockActive()) return;
                modStorage.deviousPadlock.immersive = !modStorage.deviousPadlock.immersive;
                syncStorage();
                this.setSubscreen(new DeviousPadlockSubscreen());
            }
        });

        this.createText({
            text: immersiveLocked
                ? "Immersive mode is currently active: you cannot disable Devious Padlocks or turn off Immersive mode until all active Devious Padlocks are unlocked (or released via Bondage Club's official safeword)."
                : "Optional: When enabled, the 'Enable Devious Padlocks' toggle and this setting are locked while you are wearing at least one active Devious Padlock. Both automatically unlock once all Devious Padlocks are removed.",
            x: 150,
            y: 410,
            width: 1150,
            withBackground: true,
            color: immersiveLocked ? "red" : undefined,
            padding: 2
        });

        // Minimum role required for other players to put a Devious Padlock on you
        this.createText({
            text: "Minimum role to put Devious Padlocks on you:",
            x: 150,
            y: 620,
            width: 900
        });

        const currentRole = modStorage.deviousPadlock?.putMinimumRole ?? PutPadlockMinimumRole.PUBLIC;
        const currentRoleIndex = Math.max(0, putMinimumRolesOrder.indexOf(currentRole));

        this.createBackNextButton({
            x: 150,
            y: 690,
            width: 800,
            height: 80,
            currentIndex: currentRoleIndex,
            items: putMinimumRolesOrder.map((role) => [putMinimumRolesNames[role](), role]),
            onChange: (value: PutPadlockMinimumRole) => {
                modStorage.deviousPadlock.putMinimumRole = value;
                syncStorage();
            }
        });
    }

    public onExit(): void {
        syncStorage();
    }
}
