import { describe, expect, it } from "vitest";
import { applyTheme, contrast, defaultStyle, THEMES, themeOf } from "./themes";

const theme = (id: string) => THEMES.find((t) => t.id === id)!;

describe("default look", () => {
  it("starts a dark logo on paper and a white one on a dark ground", () => {
    expect(themeOf(defaultStyle(["#111111"], "solid")).id).toBe("paper");
    expect(themeOf(defaultStyle(["#ffffff"], "solid")).id).toBe("night");
  });

  it("does not draw the grid in the colour of the logo", () => {
    expect(defaultStyle(["#111111"], "solid").gridColor).toBe("#2b6cf0");
    expect(defaultStyle(["#1da1f2"], "solid").gridColor).toBe("#e0483e");
    expect(defaultStyle(["#d62976"], "solid").gridColor).toBe("#2b6cf0");
  });
});

describe("changing theme", () => {
  it("swaps a logo colour that would vanish, and gives it back", () => {
    const paper = defaultStyle(["#111111"], "solid");
    expect(paper.logoColor).toBeNull();
    const night = applyTheme(paper, theme("night"), ["#111111"]);
    expect(contrast(night.logoColor!, night.background!)).toBeGreaterThan(10);
    expect(applyTheme(night, theme("white"), ["#111111"]).logoColor).toBeNull();
  });

  it("keeps a colour the user picked, also when a theme would have picked the same", () => {
    for (const logoColor of ["#ff6600", "#ffffff", theme("night").ink]) {
      const style = { ...defaultStyle(["#111111"], "solid"), logoColor, standIn: false };
      expect(applyTheme(style, theme("blueprint"), ["#111111"])).toMatchObject({ logoColor, standIn: false });
    }
  });
});
