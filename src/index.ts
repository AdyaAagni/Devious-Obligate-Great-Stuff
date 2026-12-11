import "reflect-metadata";
import { initStorage, modStorage, syncStorage } from "modules/storage";
import { loadRemoteControl } from "modules/remoteControl";
import { loadSettingsMenu } from "modules/settingsMenu";
import { loadDeviousPadlock } from "modules/deviousPadlock";
import { bootstrap, ModData, waitFor, MOD_DATA } from "zois-core";
import { toastsManager } from "zois-core/toasts";
import { messagesManager } from "zois-core/messaging";
import { DeviousPadlockSubscreen } from "./subscreens/deviousPadlockSubscreen";
import { MainSubscreen } from "subscreens/mainSubscreen";
import { RemoteControlSubscreen } from "subscreens/remoteControlSubscreen";
import { ProfilesSubscreen } from "subscreens/profilesSubscreen";
import { loadDialogs } from "modules/dialogs";
import { logger } from "zois-core/logging";
import { getText } from "zois-core/localization";
import changelog from "../changelog.json";
import { showChangelogModal } from "zois-core/changelogs";

const MOD_VERSION = "Experimental 1.04-beta";
const MY_GITHUB_REPO_URL = "https://github.com/AdyaAagni/Devious-Obligate-Great-Stuff";

const CHANGELOG_ENTRIES: Array<{ title: string; items: string[] }> = [
    {
        title: "Experimental 1.04-beta",
        items: [
            "Fixed a conflict where authorized Remote Control (/connect) updates could be blocked or reverted by the anti-cheat system.",
            "Fixed Magic School Rescue lock removal when anti-cheat protection is enabled.",
            "Fixed misaligned click hitboxes in the Padlock Syncing tab so all body zones select accurately.",
            "Improved performance by removing unnecessary background cloning and unused event listeners, and updated outdated UI texts and links."
        ]
    },
    {
        title: "Experimental 1.03",
        items: [
            "Added a 'Players in room' quick-select list inside the Key Holders tab so you can add or remove present players with a single click/tap.",
            "Enabled Member Numbers on ALL Base Locks (Exclusive, Lovers, and Owner), manageable strictly by the lock owner (or the wearer's Owner on Owner Padlocks) — allowing authorized DOGS members to configure locked items (such as Chastity Belts) while non-DOGS players remain natively blocked.",
            "Added an optional Immersive Mode checkbox in the Devious Padlock settings menu that locks the Enable switch while wearing an active Devious Padlock.",
            "Added a 'Locked on: <timestamp>' line to the General tab showing when the padlock was placed."
        ]
    },
    {
        title: "Experimental 1.02",
        items: [
            "Fixed a crash when using Remote Control (/connect) in current Bondage Club versions (R134+) and improved Remote Control menu stability.",
            "Fixed an issue where outfits with many Devious Padlocks (e.g. BCX item imports) failed to sync properly by drastically reducing room sync payload size.",
            "Strengthened anti-cheat protection against external mods, covering direct packet bypasses, silent tampering, and unauthorized attempts to free other players.",
            "Expanded the blocked cheat command list and clarified in the Advanced tab that automatic lock reapplying always stays enabled.",
            "Added a subtle golden Devious Padlock badge above DOGS users in chat rooms (red for outdated versions, hover or tap on tablets for version tooltip)."
        ]
    },
    {
        title: "Experimental 1.01",
        items: [
            "Fixed cross-player padlock syncing leaks and hardened packet target & permission validation.",
            "Fixed the Member Numbers editor for Exclusive Padlocks.",
            "Added an Advanced option to block external cheat mod buttons while keeping official safewords working.",
            "Added the legacy lock cleanup button in the main menu and a startup warning for duplicate FUSAM installs."
        ]
    }
];

const experimentalChangelog = (
    changelog && typeof changelog === "object" && !Array.isArray(changelog) && "version" in changelog
        ? { ...changelog, version: MOD_VERSION }
        : changelog
) as NonNullable<ModData["changelog"]>["data"];

let hasInitialized = false;
let hasInstalledChangelogObserver = false;
let hasShownDuplicateDogsWarning = false;

function hasLegacyDogsDetectedBeforeBootstrap(): boolean {
    try {
        const sdk = (window as unknown as { bcModSdk?: { getModsInfo?: () => Array<{ name?: string; fullName?: string; version?: string }> } }).bcModSdk;
        const mods = sdk?.getModsInfo?.();
        if (Array.isArray(mods)) {
            const existingDogs = mods.filter(
                (m) => m?.name === "DOGS" || m?.fullName === "Devious Obligate Great Stuff"
            );
            if (existingDogs.length > 0) return true;
        }
    } catch {
        // Ignore SDK inspection errors
    }
    return false;
}

const legacyDogsPresentAtStart = hasLegacyDogsDetectedBeforeBootstrap();

function isOldOrDuplicateDogsActive(): boolean {
    if (legacyDogsPresentAtStart) return true;

    try {
        const sdk = (window as unknown as { bcModSdk?: { getModsInfo?: () => Array<{ name?: string; fullName?: string; version?: string }> } }).bcModSdk;
        const mods = sdk?.getModsInfo?.();
        if (Array.isArray(mods)) {
            const dogsMods = mods.filter(
                (m) => m?.name === "DOGS" || m?.fullName === "Devious Obligate Great Stuff"
            );
            if (dogsMods.length > 1 || dogsMods.some((m) => m.version && m.version !== MOD_VERSION)) {
                return true;
            }
        }
    } catch {
        // Ignore SDK inspection errors
    }

    try {
        const rawFusam = window.localStorage?.getItem("fusam.settings");
        if (rawFusam) {
            const parsed = JSON.parse(rawFusam) as {
                enabledDistribution?: Record<string, unknown>;
                addons?: Record<string, unknown>;
            };
            const distVal = parsed?.enabledDistribution?.DOGS ?? parsed?.enabledDistribution?.dogs;
            if (
                typeof distVal === "string" &&
                distVal.trim() !== "" &&
                !["off", "none", "disabled"].includes(distVal.toLowerCase())
            ) {
                return true;
            }
            if (distVal === true) {
                return true;
            }
        }
    } catch {
        // Ignore localStorage parse errors
    }

    try {
        for (const script of Array.from(document.scripts)) {
            const src = (script.src ?? "").toLowerCase();
            if (
                src.includes("furryzoi.github.io/devious-obligate-great-stuff") ||
                src.includes("furryzoi/devious-obligate-great-stuff")
            ) {
                return true;
            }
        }
    } catch {
        // Ignore script inspection errors
    }

    return false;
}

function showDuplicateDogsWarningModal(): void {
    if (hasShownDuplicateDogsWarning || !document.body) return;
    hasShownDuplicateDogsWarning = true;

    const overlay = document.createElement("div");
    overlay.style.position = "fixed";
    overlay.style.inset = "0";
    overlay.style.background = "rgba(0, 0, 0, 0.72)";
    overlay.style.display = "flex";
    overlay.style.alignItems = "center";
    overlay.style.justifyContent = "center";
    overlay.style.zIndex = "100000";
    overlay.style.padding = "20px";
    overlay.style.fontFamily = CommonGetFontName();

    const modal = document.createElement("div");
    modal.style.width = "100%";
    modal.style.maxWidth = "560px";
    modal.style.background = "#ffffff";
    modal.style.borderRadius = "12px";
    modal.style.border = "3px solid #dc2626";
    modal.style.boxShadow = "0 20px 45px rgba(0, 0, 0, 0.45)";
    modal.style.overflow = "hidden";

    const header = document.createElement("div");
    header.style.background = "#dc2626";
    header.style.color = "#ffffff";
    header.style.padding = "16px 22px";
    header.style.fontSize = "20px";
    header.style.fontWeight = "bold";
    header.textContent = "WARNING: Old DOGS Version Still Enabled";
    modal.appendChild(header);

    const body = document.createElement("div");
    body.style.padding = "20px 22px";
    body.style.color = "#111827";
    body.style.fontSize = "16px";
    body.style.lineHeight = "1.55";
    body.style.display = "flex";
    body.style.flexDirection = "column";
    body.style.gap = "12px";

    const p1 = document.createElement("p");
    p1.style.margin = "0";
    p1.style.fontWeight = "bold";
    p1.style.color = "#b91c1c";
    p1.style.background = "#fef2f2";
    p1.style.border = "1px solid #fecaca";
    p1.style.borderRadius = "8px";
    p1.style.padding = "12px 14px";
    p1.textContent = `An older or duplicate version of DOGS is currently active alongside DOGS ${MOD_VERSION}. Running both versions at the same time causes conflicts and padlock bugs.`;

    const p2 = document.createElement("p");
    p2.style.margin = "0";
    p2.textContent = "Please open FUSAM, disable the old DOGS addon there, and reload Bondage Club (F5).";

    body.appendChild(p1);
    body.appendChild(p2);
    modal.appendChild(body);

    const footer = document.createElement("div");
    footer.style.display = "flex";
    footer.style.justifyContent = "flex-end";
    footer.style.padding = "14px 22px 20px";
    footer.style.background = "#f9fafb";
    footer.style.borderTop = "1px solid #e5e7eb";

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.textContent = "Understood";
    okBtn.style.padding = "10px 20px";
    okBtn.style.borderRadius = "8px";
    okBtn.style.border = "none";
    okBtn.style.background = "#dc2626";
    okBtn.style.color = "#ffffff";
    okBtn.style.fontSize = "15px";
    okBtn.style.fontWeight = "bold";
    okBtn.style.cursor = "pointer";
    okBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        overlay.remove();
    });

    footer.appendChild(okBtn);
    modal.appendChild(footer);
    overlay.appendChild(modal);
    overlay.addEventListener("click", (e) => e.stopPropagation());

    document.body.appendChild(overlay);
}

function checkAndWarnDuplicateDogs(): void {
    if (isOldOrDuplicateDogsActive()) {
        showDuplicateDogsWarningModal();
    }
}

function patchChangelogModal(root: Node): void {
    if (!(root instanceof HTMLElement)) return;

    const textContent = root.textContent ?? "";
    if (!textContent.includes("Changelog") || !textContent.includes("DOGS")) return;

    const candidates = [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))];
    let titleEl: HTMLElement | null = null;
    for (const el of candidates) {
        const elText = el.textContent ?? "";
        if (elText.includes("Changelog") && elText.includes("DOGS")) {
            titleEl = el;
        }
    }
    if (!titleEl) return;

    let headerEl: HTMLElement | null = titleEl;
    let modalBox: HTMLElement | null = null;
    while (headerEl && headerEl.parentElement && headerEl.parentElement !== document.body) {
        const parent = headerEl.parentElement;
        const otherChildren = Array.from(parent.children).filter(
            (child): child is HTMLElement => child instanceof HTMLElement && child !== headerEl
        );
        const hasChangelogBody = otherChildren.some((child) => {
            const t = child.textContent ?? "";
            return (
                t.includes("Contributors") ||
                t.includes("Changes") ||
                child.querySelector("img") !== null
            );
        });
        if (hasChangelogBody) {
            modalBox = parent;
            break;
        }
        headerEl = parent;
    }

    if (!modalBox || !headerEl) return;
    if (modalBox.dataset.dogsCustomChangelog === "true") return;
    modalBox.dataset.dogsCustomChangelog = "true";

    // Remove the extra "v" in "vExperimental 1.04-beta" inside the modal header
    const walker = document.createTreeWalker(headerEl, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode) {
        if (textNode.nodeValue && textNode.nodeValue.includes(`v${MOD_VERSION}`)) {
            textNode.nodeValue = textNode.nodeValue.replace(`v${MOD_VERSION}`, MOD_VERSION);
        }
        textNode = walker.nextNode();
    }

    // Remove old contributors, photos, and commit list while preserving the header and close button
    const headerHasCloseButton = headerEl.querySelector("button") !== null;
    for (const child of Array.from(modalBox.children)) {
        if (child === headerEl) continue;
        if (!headerHasCloseButton && child.tagName === "BUTTON") continue;
        child.remove();
    }

    const body = document.createElement("div");
    body.style.padding = "20px 24px";
    body.style.fontSize = "16px";
    body.style.lineHeight = "1.55";
    body.style.color = "#1f2937";
    body.style.maxHeight = "65vh";
    body.style.overflowY = "auto";

    for (const section of CHANGELOG_ENTRIES) {
        const heading = document.createElement("h3");
        heading.textContent = section.title;
        heading.style.margin = "0 0 10px 0";
        heading.style.fontSize = "19px";
        heading.style.color = "#111827";
        body.appendChild(heading);

        const list = document.createElement("ul");
        list.style.margin = "0 0 16px 0";
        list.style.paddingLeft = "20px";
        list.style.display = "flex";
        list.style.flexDirection = "column";
        list.style.gap = "8px";

        for (const itemText of section.items) {
            const li = document.createElement("li");
            li.textContent = itemText;
            list.appendChild(li);
        }
        body.appendChild(list);
    }

    modalBox.appendChild(body);
}

function installCustomChangelogObserver(): void {
    if (hasInstalledChangelogObserver || !document.body) return;
    hasInstalledChangelogObserver = true;

    const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            const target = mutation.target;
            if (target instanceof HTMLElement && target.closest("#TextAreaChatLog")) {
                continue;
            }
            for (const node of mutation.addedNodes) {
                patchChangelogModal(node);
            }
        }
    });

    observer.observe(document.body, { childList: true, subtree: true });
}

bootstrap({
    name: "DOGS",
    fullName: "Devious Obligate Great Stuff",
    key: "DOGS",
    version: MOD_VERSION,
    repository: MY_GITHUB_REPO_URL,
    fontFamily: CommonGetFontName(),
    subscreens: {
        DeviousPadlockSubscreen,
        ProfilesSubscreen,
        MainSubscreen,
        RemoteControlSubscreen
    },
    localization: {
        locales: {
            default: "en",
            supported: ["en"]
        },
        translationsFolderPath: IS_DEV ? "http://localhost:8000/localization" : "https://adyaaagni.github.io/Devious-Obligate-Great-Stuff/localization"
    },
    changelog: {
        data: experimentalChangelog
    },
    onReady: initializeDOGS
});

function initializeDOGS(): void {
    if (hasInitialized) return;
    hasInitialized = true;

    installCustomChangelogObserver();
    initStorage();
    loadSettingsMenu();
    loadDialogs();
    loadRemoteControl();
    void loadDeviousPadlock();
    logger.log(`Ready! ${MOD_VERSION}`);
    toastsManager.success({
        title: getText("toasts.mod_loaded", { name: "DOGS" }),
        message: MOD_VERSION,
        duration: 4000
    });

    // Check immediately and again shortly after in case FUSAM finishes loading asynchronously
    checkAndWarnDuplicateDogs();
    window.setTimeout(checkAndWarnDuplicateDogs, 3000);

    if (modStorage.version !== MOD_DATA.version) {
        waitFor(() => !!document.getElementById("InputChat")).then(() => {
            modStorage.version = MOD_DATA.version;
            syncStorage();
            const text = document.createElement("p");
            text.style.margin = "0";
            text.textContent = `DOGS (${MOD_VERSION}) was updated, click here to read changelog`;
            text.onclick = showChangelogModal;
            messagesManager.sendLocal(text);
        });
    }
}
