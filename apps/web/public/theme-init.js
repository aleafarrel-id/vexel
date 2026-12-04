(() => {
  try {
    const pref = localStorage.getItem("vexel:theme:v1") || "system";
    const mode =
      pref === "light" || pref === "dark"
        ? pref
        : window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    document.documentElement.setAttribute("data-theme", mode);
    document.documentElement.style.colorScheme = mode;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", mode === "dark" ? "#111318" : "#F8FAFC");
    }
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }
})();
