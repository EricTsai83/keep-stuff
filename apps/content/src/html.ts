const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Markup that is already safe to insert. Only the `html` tag creates it. */
class SafeHtml {
  readonly markup: string;
  constructor(markup: string) {
    this.markup = markup;
  }
  toString() {
    return this.markup;
  }
}

type Value = string | number | SafeHtml | SafeHtml[];

/** Builds markup with every inserted value escaped, unless it came from `html` itself. */
export function html(strings: TemplateStringsArray, ...values: Value[]): SafeHtml {
  const markup = strings.reduce((result, text, i) => result + render(values[i - 1]) + text);
  return new SafeHtml(markup);
}

function render(value: Value | undefined): string {
  if (value === undefined) return "";
  if (value instanceof SafeHtml) return value.markup;
  if (Array.isArray(value)) return value.join("");
  return String(value).replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

export type { SafeHtml };
