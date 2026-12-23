import { describe, expect, it } from "vitest";
import { encodeQr, qrPath } from "./qrCode";

const EXPECTED = `
#######.#.###....##.#.#######
#.....#...###...##.#..#.....#
#.###.#..#..##.###.#..#.###.#
#.###.#.#.#.#.###.#...#.###.#
#.###.#.##.####.#.....#.###.#
#.....#.##..####...##.#.....#
#######.#.#.#.#.#.#.#.#######
........####..#..#.#.........
#...#.#####..###.#.#.#####..#
..##................#########
..#.#.#.....####......###...#
#...#...#.#.##..####.##.##.##
.####.##.##.##..######.....#.
###.#..###..####.##...#.#####
.#..###...###..#..#.###.###.#
...#.#..##.#..#..#....##...##
.#.##.#########.##.#.#.....#.
#.........#....#.##.#.####.##
..#.#.#.#.######..#.##....#.#
..##...#..##.#.###....##...##
#######.#..#.#..##.#######..#
........###..###..###...#...#
#######.#.###..#.####.#.###.#
#.....#.....#.##.####...#..#.
#.###.#.#....##.##.#######...
#.###.#..#.....#...###......#
#.###.#..##..#.####..#...####
#.....#..#.#.##.##.##....#.##
#######.#...#..######..#.#.#.
`.trim();

const draw = (modules: boolean[][]) =>
  modules.map((row) => row.map((on) => (on ? "#" : ".")).join("")).join("\n");

describe("encodeQr", () => {
  it("matches a code that a real scanner read back", () => {
    expect(draw(encodeQr("https://mac.tail0a1b2c.ts.net:5173"))).toBe(EXPECTED);
  });

  it("grows with the text and refuses what doesn't fit", () => {
    expect(encodeQr("a".repeat(14))).toHaveLength(21);
    expect(encodeQr("a".repeat(15))).toHaveLength(25);
    expect(encodeQr("a".repeat(213))).toHaveLength(57);
    expect(() => encodeQr("a".repeat(214))).toThrow(RangeError);
  });
});

describe("qrPath", () => {
  it("merges each run of modules and keeps the quiet zone clear", () => {
    expect(
      qrPath(
        [
          [true, true, false],
          [false, false, true],
        ],
        4,
      ),
    ).toBe("M4 4h2v1h-2zM6 5h1v1h-1z");
  });
});
