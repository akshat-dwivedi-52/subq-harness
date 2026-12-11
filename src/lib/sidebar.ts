/** Where this browser remembers whether the sidebar is open (`open` or `closed`) on a wide window. */
export const SIDEBAR_KEY = "subq.sidebar";

/** At or below this width the sidebar opens over the page instead of pushing it aside (keep in step with the media query in theme.css). */
export const NARROW_QUERY = "(max-width: 900px)";

/**
 * Runs in <head> before the first paint: puts the remembered state on <html data-sidebar>, which the page layout reads from CSS, so a closed sidebar never flashes open.
 * A narrow window always starts closed (open, it would cover the page). A constant of this app, never user input.
 */
export const SIDEBAR_INIT_SCRIPT = `try{var n=matchMedia("${NARROW_QUERY}").matches;document.documentElement.dataset.sidebar=n||localStorage.getItem("${SIDEBAR_KEY}")==="closed"?"closed":"open"}catch(e){document.documentElement.dataset.sidebar="open"}`;
