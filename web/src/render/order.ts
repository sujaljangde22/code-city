/** Draw order. Opaque objects come before blended ones by themselves, and each of the two lists is sorted by these. */
export const enum Order {
  /** Up to 1 more for blocks further away. */
  Buildings = -2,
  /** After the buildings, which hide most of it. */
  Life = -1,
  Tunnels = 10,
  Ground = 20,
  Land = 21,
  Water = 30,
  Sky = 40,
  Roads = 50,
  Glass = 55,
  Lamps = 60,
  Smoke = 70,
  Fire = 71,
  Labels = 80,
}
