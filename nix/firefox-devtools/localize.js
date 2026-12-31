(() => {
  "use strict";
  const { messages, labels } = window.devtoolsStrings;
  const terms = { "-brand-shorter-name": "Firefox", "-profiler-brand-name": "Firefox Profiler" };

  function format(pattern, args) {
    const selector = pattern.match(/^\{\s*\$([\w-]+)\s*->/);
    if (selector) {
      const count = args?.[selector[1]];
      const choices = Object.fromEntries(
        [...pattern.matchAll(/^\*?\[(\w+)\]\s*(.+)$/gm)].map(([, key, value]) => [key, value]),
      );
      pattern = choices[count] ?? (count === 1 ? choices.one : choices.other) ?? "";
    }
    return pattern
      .replace(/\{\s*([\w-]+)\s*\}/g, (_, key) => terms[key] ?? messages[key]?.value ?? key)
      .replace(
        /\{\s*(?:(?:NUMBER|DATETIME)\()?\$([\w-]+)(?:,[^}]+\))?\s*\}/g,
        (_, key) => args?.[key] ?? "",
      );
  }

  const bundle = {
    locales: ["en-US"],
    hasMessage: (id) => Object.hasOwn(messages, id),
    getMessage(id) {
      if (!this.hasMessage(id)) return undefined;
      const { value, ...attributes } = messages[id];
      return { value: value || null, attributes };
    },
    formatPattern: format,
  };

  function translate(el) {
    const message = bundle.getMessage(el.dataset.l10nId);
    if (!message) return;
    const args = JSON.parse(el.dataset.l10nArgs || "null");
    for (const [name, pattern] of Object.entries(message.attributes)) {
      el.setAttribute(name, format(pattern, args));
    }
    if (!message.value) return;
    const text = format(message.value.replace(/<\/?(?:strong|kbd|code|em)>/g, ""), args);
    const link = el.querySelector("a[data-l10n-name]");
    const match = link && text.match(/^(.*?)<a [^>]+>(.*?)<\/a>(.*)$/);
    if (match) {
      link.textContent = match[2];
      el.replaceChildren(match[1], link, match[3]);
    } else if (!el.childElementCount) {
      el.textContent = text;
    }
  }

  class Localization {
    formatValueSync(id, args) {
      return format(messages[id]?.value ?? id, args);
    }
    async formatValue(...args) {
      return this.formatValueSync(...args);
    }
    formatValuesSync(keys) {
      return keys.map((k) => this.formatValueSync(k.id ?? k, k.args));
    }
    async formatValues(keys) {
      return this.formatValuesSync(keys);
    }
    formatMessagesSync(keys) {
      return keys.map((key) => {
        const message = bundle.getMessage(key.id ?? key);
        if (!message) return null;
        const attributes = Object.entries(message.attributes).map(([name, pattern]) => ({
          name,
          value: format(pattern, key.args),
        }));
        return {
          value: message.value && format(message.value, key.args),
          attributes: attributes.length ? attributes : null,
        };
      });
    }
    async formatMessages(keys) {
      return this.formatMessagesSync(keys);
    }
    setAttributes(el, id, args) {
      el.dataset.l10nId = id;
      this.setArgs(el, args);
    }
    setArgs(el, args) {
      if (args) el.dataset.l10nArgs = JSON.stringify(args);
      else delete el.dataset.l10nArgs;
      translate(el);
    }
    getAttributes(el) {
      return { id: el.dataset.l10nId, args: JSON.parse(el.dataset.l10nArgs || "null") };
    }
    async translateElements(nodes) {
      for (const el of nodes) translate(el);
    }
    translateFragment(root) {
      return this.translateElements(root.querySelectorAll("[data-l10n-id]"));
    }
    pauseObserving() {}
    resumeObserving() {}
  }

  window.Localization = window.DOMLocalization = Localization;
  window.L10nRegistry = { getInstance: () => ({ generateBundles: () => [bundle] }) };
  document.l10n = new Localization();
  document.l10n.ready = new Promise((resolve) => {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        for (const el of document.querySelectorAll("[data-localization]")) {
          for (const pair of el.dataset.localization.split(";")) {
            const [attr, key] = pair.split("=");
            if (!Object.hasOwn(labels, key)) continue;
            if (attr === "content") el.textContent = labels[key];
            else el.setAttribute(attr, labels[key]);
          }
        }
        resolve(document.l10n.translateFragment(document));
      },
      { once: true },
    );
  });
})();
