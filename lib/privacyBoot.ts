/** Privacy blur keys (plain module: the server layout reads PRIVACY_BOOT, the client toggle the rest). */
export const PRIVACY_KEY = "nl_blur";
export const PRIVACY_CLASS = "privacy-blur";

/** Inline <head> script: applies a saved blur before the page paints (no flash of names). */
export const PRIVACY_BOOT = `try{if(localStorage.getItem("${PRIVACY_KEY}")==="1")document.documentElement.classList.add("${PRIVACY_CLASS}")}catch(e){}`;
