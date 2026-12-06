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
import { GITHUB_REPO_URL } from "./constants";
import { loadDialogs } from "modules/dialogs";
import { logger } from "zois-core/logging";
import { getText } from "zois-core/localization";
import changelog from "../changelog.json";
import { showChangelogModal } from "zois-core/changelogs";

const MOD_VERSION = "Experimental 1.0";
const experimentalChangelog = (
    changelog && typeof changelog === "object" && !Array.isArray(changelog) && "version" in changelog
        ? { ...changelog, version: MOD_VERSION }
        : changelog
) as NonNullable<ModData["changelog"]>["data"];

let hasInitialized = false;

bootstrap({
    name: "DOGS",
    fullName: "Devious Obligate Great Stuff",
    key: "DOGS",
    version: MOD_VERSION,
    repository: GITHUB_REPO_URL,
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
        translationsFolderPath: IS_DEV ? `http://localhost:8000/localization` : "https://furryzoi.github.io/Devious-Obligate-Great-Stuff/localization"
    },
    changelog: {
        data: experimentalChangelog
    },
    onReady: initializeDOGS
});

function initializeDOGS(): void {
    if (hasInitialized) return;
    hasInitialized = true;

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
