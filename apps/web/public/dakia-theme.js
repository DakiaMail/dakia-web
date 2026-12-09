let theme;
try { theme = localStorage.getItem("dakia-theme"); } catch {}
document.documentElement.dataset.theme = theme === "dark"
    || (theme === "auto" && matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
