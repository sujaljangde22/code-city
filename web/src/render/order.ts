/** Draw order. Opaque objects come first by themselves; these sort the blended list. */
export const enum Order {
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
