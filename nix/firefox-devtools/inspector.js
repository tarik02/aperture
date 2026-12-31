window.InspectorUtils = {
  getCSSWideKeywords: () => ["inherit", "unset", "initial", "revert", "revert-layer"],
  getComputationStepsSupportedCSSFunctions: () => [],
  isValidCSSColor: (value) => CSS.supports("color", value),
  valueMatchesSyntax: (_, value, syntax) =>
    syntax === "<number>" ? Number.isFinite(+value) : CSS.supports("width", value),
  colorToRGBA(color) {
    if (
      !CSS.supports("color", color) ||
      [...this.getCSSWideKeywords(), "currentcolor"].includes(color.toLowerCase()) ||
      color.includes("var(")
    ) {
      return null;
    }
    const node = document.createElement("span");
    node.style.color = color;
    document.body.appendChild(node);
    const computed = getComputedStyle(node).color;
    node.remove();
    if (!computed.startsWith("rgb")) return null;
    const [r, g, b, a = 1] = computed.match(/[.\d]+/g).map(Number);
    return { r, g, b, a };
  },
  rgbToColorName: () => null,
  rgbToNearestColorName: () => ({ exact: false, colorName: "" }),
  rgbToHsv(r, g, b) {
    const v = Math.max(r, g, b);
    const c = v - Math.min(r, g, b);
    const hue = !c ? 0 : v === r ? (g - b) / c : v === g ? (b - r) / c + 2 : (r - g) / c + 4;
    return [((hue + 6) % 6) / 6, v ? c / v : 0, v];
  },
  hsvToRgb(h, s, v) {
    return [5, 3, 1].map((n) => {
      const k = (n + 6 * h) % 6;
      return v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
    });
  },
};
