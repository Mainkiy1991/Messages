export type LinkifiedTextPart = {
  type: "text" | "link";
  value: string;
  href?: string;
};

const trailingPunctuation = new Set([
  ".",
  ",",
  ";",
  ":",
  "!",
  "?",
  '"',
  "'",
  "»",
]);

function startsWithIgnoreCase(text: string, index: number, prefix: string) {
  return text.slice(index, index + prefix.length).toLowerCase() === prefix;
}

function isLinkStart(text: string, index: number) {
  const first = text[index]?.toLowerCase();
  return (
    (first === "h" &&
      (startsWithIgnoreCase(text, index, "http://") ||
        startsWithIgnoreCase(text, index, "https://"))) ||
    (first === "w" && startsWithIgnoreCase(text, index, "www."))
  );
}

function isWhitespace(char: string) {
  return /\s/u.test(char);
}

function getValidatedHref(value: string) {
  const href = startsWithIgnoreCase(value, 0, "www.")
    ? `https://${value}`
    : value;

  try {
    const url = new URL(href);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname
    ) {
      return href;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

export function splitTextWithLinks(text: string): LinkifiedTextPart[] {
  const parts: LinkifiedTextPart[] = [];
  let plainTextStart = 0;
  let index = 0;

  while (index < text.length) {
    if (!isLinkStart(text, index)) {
      index += 1;
      continue;
    }

    const start = index;
    let rawEnd = index;
    let openParentheses = 0;
    let closeParentheses = 0;
    let openBrackets = 0;
    let closeBrackets = 0;

    while (rawEnd < text.length && !isWhitespace(text[rawEnd])) {
      switch (text[rawEnd]) {
        case "(":
          openParentheses += 1;
          break;
        case ")":
          closeParentheses += 1;
          break;
        case "[":
          openBrackets += 1;
          break;
        case "]":
          closeBrackets += 1;
          break;
      }
      rawEnd += 1;
    }

    let end = rawEnd;
    while (end > start) {
      const last = text[end - 1];
      if (trailingPunctuation.has(last)) {
        end -= 1;
      } else if (last === ")" && closeParentheses > openParentheses) {
        end -= 1;
        closeParentheses -= 1;
      } else if (last === "]" && closeBrackets > openBrackets) {
        end -= 1;
        closeBrackets -= 1;
      } else {
        break;
      }
    }

    const value = text.slice(start, end);
    const href = getValidatedHref(value);
    if (href) {
      if (plainTextStart < start) {
        parts.push({ type: "text", value: text.slice(plainTextStart, start) });
      }
      parts.push({ type: "link", value, href });
      plainTextStart = end;
    }
    index = rawEnd;
  }

  if (plainTextStart < text.length) {
    parts.push({ type: "text", value: text.slice(plainTextStart) });
  }
  return parts;
}
