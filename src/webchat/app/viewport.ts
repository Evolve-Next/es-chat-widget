/** Small screens, and any screen zoomed in far enough to be one: the chat fills it. Same query as `app.scss`. */
export const PHONE_QUERY = "(max-width: 480px), (max-height: 480px)";

/**
 * Keeps the full-screen chat in the part of the screen that the on-screen keyboard leaves free. Browsers do not shrink
 * the page for the keyboard, only the visual viewport.
 */
export const followVisualViewport = (panel: HTMLElement, phone: MediaQueryList) => {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const fit = () => {
    // Zoomed in with two fingers, the visual viewport is the part being looked at: nothing to do with the keyboard
    const follow = phone.matches && Math.abs(viewport.scale - 1) < 0.01;
    panel.style.setProperty("--view-top", follow ? `${viewport.offsetTop}px` : "0px");
    panel.style.setProperty("--view-height", follow ? `${viewport.height}px` : "100%");
  };
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  phone.addEventListener("change", fit);
  fit();
  return () => {
    viewport.removeEventListener("resize", fit);
    viewport.removeEventListener("scroll", fit);
    phone.removeEventListener("change", fit);
  };
};
