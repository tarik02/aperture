(() => {
  if (window.InspectorCSSParser) return;

  const symbols = {
    ":": "Colon",
    ";": "Semicolon",
    ",": "Comma",
    "(": "ParenthesisBlock",
    ")": "CloseParenthesis",
    "[": "SquareBracketBlock",
    "]": "CloseSquareBracket",
    "{": "CurlyBracketBlock",
    "}": "CloseCurlyBracket",
    "~=": "IncludeMatch",
    "|=": "DashMatch",
    "^=": "PrefixMatch",
    "$=": "SuffixMatch",
    "*=": "SubstringMatch",
    "<!--": "CDO",
    "-->": "CDC",
  };
  const whitespace = /[ \t\r\n\f]+/y;
  const continuation = /\\(?:\r\n|[\r\n\f]|$)/y;
  const identStart = /--|-?(?:[a-zA-Z_\0\x80-\uffff]|\\(?![\r\n\f]))/y;
  const numeric = /[+-]?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?/y;

  window.InspectorCSSParser = class InspectorCSSParser {
    #input;
    #pos = 0;
    #line = 0;
    #lineStart = 0;
    lineNumber = 0;
    columnNumber = 0;

    constructor(input) {
      this.#input = String(input);
    }

    #take(pattern) {
      pattern.lastIndex = this.#pos;
      const match = pattern.exec(this.#input);
      if (!match) return "";
      this.#pos = pattern.lastIndex;
      return match[0];
    }

    #at(pattern) {
      pattern.lastIndex = this.#pos;
      return pattern.test(this.#input);
    }

    #escape() {
      this.#pos++;
      const hex = this.#take(/[a-fA-F0-9]{1,6}/y);
      if (!hex) {
        const ch = this.#take(/[\s\S]/y);
        return !ch || ch === "\0" ? "\ufffd" : ch;
      }
      this.#take(/\r\n|[ \t\r\n\f]/y);
      const code = parseInt(hex, 16);
      return !code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
        ? "\ufffd"
        : String.fromCodePoint(code);
    }

    #name() {
      let value = "";
      for (;;) {
        value += this.#take(/[a-zA-Z0-9_\0\x80-\uffff-]+/y).replaceAll("\0", "\ufffd");
        if (this.#input[this.#pos] !== "\\" || /[\r\n\f]/.test(this.#input[this.#pos + 1])) {
          return value;
        }
        value += this.#escape();
      }
    }

    #string(quote) {
      let value = "";
      while (this.#pos < this.#input.length) {
        const ch = this.#input[this.#pos];
        if (/[\r\n\f]/.test(ch)) return { tokenType: "BadString", value };
        if (ch === "\\") {
          if (!this.#take(continuation)) value += this.#escape();
        } else {
          this.#pos++;
          if (ch === quote) break;
          value += ch === "\0" ? "\ufffd" : ch;
        }
      }
      return { tokenType: "QuotedString", value };
    }

    #url() {
      this.#take(whitespace);
      const start = this.#pos;
      let value = "";
      while (this.#pos < this.#input.length) {
        const space = this.#take(whitespace);
        if (this.#pos === this.#input.length || this.#take(/\)/y)) break;
        const ch = this.#input[this.#pos];
        if (
          space ||
          /["'(]/.test(ch) ||
          (ch > "\0" && ch < " ") ||
          ch === "\x7f" ||
          (ch === "\\" && /[\r\n\f]/.test(this.#input[this.#pos + 1]))
        ) {
          this.#take(/(?:[^)\\]|\\[\s\S]?)+/y);
          value = this.#input.slice(start, this.#pos);
          this.#take(/\)/y);
          return { tokenType: "BadUrl", value };
        }
        if (ch === "\\") value += this.#escape();
        else {
          this.#pos++;
          value += ch === "\0" ? "\ufffd" : ch;
        }
      }
      return { tokenType: "UnquotedUrl", value };
    }

    #scan() {
      if (this.#take(whitespace)) return { tokenType: "WhiteSpace" };
      if (this.#take(/\/\*/y)) {
        const end = this.#input.indexOf("*/", this.#pos);
        const value = this.#input.slice(this.#pos, end < 0 ? undefined : end);
        this.#pos = end < 0 ? this.#input.length : end + 2;
        return { tokenType: "Comment", value };
      }
      const quote = this.#take(/["']/y);
      if (quote) return this.#string(quote);
      const symbol = this.#take(/<!--|-->|[~|^$*]=|[:;,(){}[\]]/y);
      if (symbol) return { tokenType: symbols[symbol] };
      const digits = this.#take(numeric);
      if (digits) {
        const percent = this.#take(/%/y);
        // ESR exposes percentages as fractions and rounds all numbers to hundredths.
        const n = Math.fround(Number(digits) / (percent ? 100 : 1));
        const number = (Math.sign(n) * Math.round(Math.fround(Math.abs(n) * 100))) / 100;
        if (percent) return { tokenType: "Percentage", number };
        if (this.#at(identStart)) return { tokenType: "Dimension", number, unit: this.#name() };
        return { tokenType: "Number", number };
      }
      if (this.#take(/#/y)) {
        const id = this.#at(identStart);
        const value = this.#name();
        return value ? { tokenType: id ? "IDHash" : "Hash", value } : { tokenType: "Delim" };
      }
      const at = this.#take(/@/y);
      if (this.#at(identStart)) {
        const value = this.#name();
        if (at) return { tokenType: "AtKeyword", value };
        if (!this.#take(/\(/y)) return { tokenType: "Ident", value };
        if (value.toLowerCase() === "url" && !this.#at(/[ \t\r\n\f]*["']/y)) {
          return this.#url();
        }
        return { tokenType: "Function", value };
      }
      if (!at) this.#pos++;
      return { tokenType: "Delim" };
    }

    nextToken() {
      const start = this.#pos;
      this.lineNumber = this.#line;
      this.columnNumber = start - this.#lineStart;
      if (start >= this.#input.length) return null;
      const token = this.#scan();
      const text = this.#input.slice(start, this.#pos);
      if (/[\r\n\f]/.test(text)) {
        for (const match of text.matchAll(/\r\n|[\r\n\f]/g)) {
          this.#line++;
          this.#lineStart = start + match.index + match[0].length;
        }
      }
      return { number: null, text, unit: null, value: null, ...token };
    }
  };
})();
