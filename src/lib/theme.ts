/** Where this browser remembers the theme (`light` or `dark`). */
export const THEME_KEY = "subq.theme";

/**
 * Runs in <head> before the first paint: puts the remembered theme (else the system's) on <html data-theme>, so a dark page never flashes white.
 * A constant of this app, never user input.
 */
export const THEME_INIT_SCRIPT = `try{var t=localStorage.getItem("${THEME_KEY}");if(t!=="dark"&&t!=="light")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.dataset.theme=t}catch(e){}`;
