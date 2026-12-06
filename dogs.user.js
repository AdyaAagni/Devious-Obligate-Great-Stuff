// ==UserScript==
// @name         DOGS (Experimental 1.0)
// @namespace    https://www.bondageprojects.com/
// @version      Experimental 1.0
// @description  Lädt DOGS (Experimental 1.0) für Bondage Club
// @author       AdyaAagni
// @match        https://bondageprojects.elementfx.com/*
// @match        https://www.bondageprojects.elementfx.com/*
// @match        https://bondage-europe.com/*
// @match        https://www.bondage-europe.com/*
// @match        https://bondage-asia.com/*
// @match        https://www.bondage-asia.com/*
// @run-at       document-end
// @grant        none
// ==/UserScript==

(function () {
    "use strict";
    const script = document.createElement("script");
    script.src = "https://adyaaagni.github.io/Devious-Obligate-Great-Stuff/bundle.js?t=" + Date.now();
    document.head.appendChild(script);
})();
