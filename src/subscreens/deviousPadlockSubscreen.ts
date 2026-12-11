import { BaseSubscreen } from "zois-core/ui";
import { modStorage, syncStorage } from "modules/storage";
import { isImmersiveLockActive, PutPadlockMinimumRole } from "src/modules/deviousPadlock";
import { getText } from "zois-core/localization";
import deviousPadlockImage from "images/devious-padlock.png";
import { MainSubscreen } from "./mainSubscreen";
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
        let enableCheckboxEl: HTMLElement | null = null;
        let immersiveCheckboxEl: HTMLElement | null = null;

        const updateLockStates = () => {
            const locked = isImmersiveLockActive();
            for (const el of [enableCheckboxEl, immersiveCheckboxEl]) {
                if (!el) continue;
                el.classList.toggle("zcDisabled", locked);
                el.style.pointerEvents = locked ? "none" : "";
                const input = el.matches("input") ? (el as HTMLInputElement) : el.querySelector("input");
                if (input) input.disabled = locked;
            }
        };

        // Main Enable Devious Padlocks toggle (locked ON when Immersive Mode is active while wearing a lock)
        enableCheckboxEl = this.createCheckbox({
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
                updateLockStates();
            }
        });

        // Optional user-controlled Immersive Mode toggle
        immersiveCheckboxEl = this.createCheckbox({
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
                updateLockStates();
            }
        });

        updateLockStates();

        // Minimum role required for other players to put a Devious Padlock on you
        this.createText({
            text: "Minimum role to put Devious Padlocks on you:",
            x: 150,
            y: 440,
            width: 900
        });

        const currentRole = modStorage.deviousPadlock?.putMinimumRole ?? PutPadlockMinimumRole.PUBLIC;
        const currentRoleIndex = Math.max(0, putMinimumRolesOrder.indexOf(currentRole));

        this.createBackNextButton({
            x: 150,
            y: 510,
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

    public exit(): void {
        super.exit?.();
        syncStorage();
        this.setSubscreen(new MainSubscreen());
    }
}
