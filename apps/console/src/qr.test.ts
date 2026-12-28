// @vitest-environment node
import { expect, it } from "vitest";
import { errorCorrection, formatBits, qrModules, versionBits } from "./qr";

// Published values: the "HELLO WORLD" 1-M worked example, and the format and
// version information tables of ISO/IEC 18004.
it("computes the published error correction codewords and information bits", () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  expect(errorCorrection(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  expect(formatBits(0).toString(2)).toBe("111011111000100");
  expect(formatBits(4).toString(2)).toBe("110011000101111");
  expect(versionBits(7).toString(2).padStart(18, "0")).toBe("000111110010010100");
});

// This symbol was read back correctly by the macOS QR detector (Core Image),
// as were symbols of every supported version.
const VERIFIED = `
#######.#....#.##.#######
#.....#.#..##.#.#.#.....#
#.###.#.##..#.#...#.###.#
#.###.#.###.###...#.###.#
#.###.#..##.####..#.###.#
#.....#.###..#....#.....#
#######.#.#.#.#.#.#######
..........##..###........
##..###...#.#..##..#.####
.####..#.....####..##..#.
#....##..##..#.#..#####..
#..###.###..#.#...###.##.
##...##....##..#.###..###
#..#...##.#.##.#.#.##..#.
....#.##..##.#.##...#.#..
..#.##..#......###..#.#.#
###.#.####..#...########.
........###..####...##...
#######..####.#.#.#.#.#..
#.....#.##.#..#.#...#.###
#.###.#.#...#...#######..
#.###.#..##..#...##..#.##
#.###.#..#.##.#.###..###.
#.....#.##.##.....#...##.
#######.####..##.#.#..###`;

it("draws a symbol that a reader decodes", () => {
  const drawn = qrModules("otpauth://totp/x?secret=AB")!
    .map((row) => row.map((dark) => (dark ? "#" : ".")).join(""))
    .join("\n");
  expect(drawn).toBe(VERIFIED.trim());
});

it("picks the smallest version and gives up beyond the tenth", () => {
  expect(qrModules("a".repeat(17))).toHaveLength(21);
  expect(qrModules("a".repeat(18))).toHaveLength(25);
  expect(qrModules("a".repeat(271))).toHaveLength(57);
  expect(qrModules("a".repeat(272))).toBeUndefined();
});
