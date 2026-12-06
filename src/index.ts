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

const MOD_VERSION = "Experimental 1.0";
const CUSTOM_CHANGELOG_TEXT = "Testversion";
const MY_GITHUB_REPO_URL = "https://github.com/AdyaAagni/Devious-Obligate-Great-Stuff";
const experimentalChangelog = (
    changelog && typeof changelog === "object" && !Array.isArray(changelog) && "version" in changelog
        ? { ...changelog, version: MOD_VERSION }
        : changelog
) as NonNullable<ModData["changelog"]>["data"];

let hasInitialized = false;
let hasInstalledChangelogObserver = false;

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

    // Remove the extra "v" in "vExperimental 1.0" inside the modal header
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
    body.style.padding = "24px";
    body.style.fontSize = "18px";
    body.style.lineHeight = "1.5";
    body.style.color = "#1f2937";
    body.textContent = CUSTOM_CHANGELOG_TEXT;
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
            supported: ["en", "ru"]
        },
        translationsFolderPath: IS_DEV ? `http://localhost:8000/localization` : "https://adyaaagni.github.io/Devious-Obligate-Great-Stuff/localization"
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
        title: getText(`toasts.mod_loaded`, { name: "DOGS" }),
        message: MOD_VERSION,
        duration: 4000
    });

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
