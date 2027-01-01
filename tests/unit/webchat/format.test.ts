import { describe, expect, it } from "vitest";

import { formatted } from "../../../src/webchat/app/format";

const html = (text: string) => {
  const box = document.createElement("div");
  box.append(...formatted(text));
  return box.innerHTML;
};

describe("formatted", () => {
  it.each([
    ["*bold*", "<strong>bold</strong>"],
    ["_italic_", "<em>italic</em>"],
    ["~gone~", "<s>gone</s>"],
    ["`code *x*`", "<code>code *x*</code>"],
    ["```a\nb```", "<code>a\nb</code>"],
    ["*_both_*", "<strong><em>both</em></strong>"],
    ["Hi *Asha*, _welcome_!", "Hi <strong>Asha</strong>, <em>welcome</em>!"],
    ["a\nb\r\nc", "a<br>b<br>c"],
    ["*مرحبا* 👋", "<strong>مرحبا</strong> 👋"],
  ])("%j", (text, expected) => expect(html(text)).toBe(expected));

  it.each(["2 * 3 * 4", "snake_case_name", "a*b*c", "*open", "* spaced *", "**", "*a\nb*", "``", "`", "~~"])(
    "leaves %j alone",
    (text) => expect(html(text)).not.toMatch(/<(strong|em|s|code)>/),
  );

  it("shows HTML as typed", () => {
    const box = document.createElement("div");
    const text = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    box.append(...formatted(text));
    expect(box.children).toHaveLength(0);
    expect(box.textContent).toBe(text);
  });

  it.each(["https://example.com/a_b_c?x=1&y=2", "http://example.com/", "mailto:a@example.com", "tel:+919876543210"])(
    "links %s in a new tab, without telling the other site where from",
    (address) => {
      const [link, end] = formatted(`${address}.`) as [HTMLAnchorElement, Text];
      expect(link.href).toBe(address);
      expect(link.textContent).toBe(address);
      expect(link.target).toBe("_blank");
      expect(link.rel).toBe("noopener noreferrer");
      expect(end.data).toBe(".");
    },
  );

  it("links inside formatting", () => {
    expect(html("*https://example.com/*")).toMatch(/^<strong><a [^>]*>https:\/\/example\.com\/<\/a><\/strong>$/);
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "https://", "xhttps://a.b"])(
    "does not link %s",
    (address) => expect(html(address)).not.toContain("<a"),
  );

  it("a long text of addresses that are none does not hold up the page", () => {
    const text = `/${"http://[/".repeat(400)}${".".repeat(4400)}a`;
    const start = performance.now();
    formatted(text);
    // 40 ms, and 14 seconds with a pattern that starts again at each of them
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("handles hostile input quickly", () => {
    const start = performance.now();
    for (const piece of ["*", "*a ", "_*~", "`", "h", "https://"]) formatted(piece.repeat(4096 / piece.length));
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
