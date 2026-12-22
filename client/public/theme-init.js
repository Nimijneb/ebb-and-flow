(function () {
  try {
    var k = "envelope-budget-theme";
    var s = localStorage.getItem(k);
    if (s === "dark") document.documentElement.classList.add("dark");
    else if (s === "light") document.documentElement.classList.remove("dark");
    else if (window.matchMedia("(prefers-color-scheme: dark)").matches)
      document.documentElement.classList.add("dark");
    document.documentElement.style.colorScheme =
      document.documentElement.classList.contains("dark") ? "dark" : "light";
  } catch (e) {}
})();
