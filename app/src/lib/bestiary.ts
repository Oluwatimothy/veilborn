import type { Element } from "./game";

export interface Species {
  name: string;
  latin: string;
  note: string; // one line of field-guide lore
}

/** Index = species id stored onchain. Art lives at /creatures/NN.png (ink on transparent). */
export const SPECIES: Species[] = [
  { name: "Hollowstare", latin: "Strix vigilans", note: "Counts your breaths from the rafters." },
  { name: "Inkmother", latin: "Octopoda atramenta", note: "Leaves no wake, only doubt." },
  { name: "Antlerback", latin: "Lucanus ferox", note: "Wrestles oaks for sport." },
  { name: "Duskwing", latin: "Sphinx crepuscula", note: "Drinks the last light of a room." },
  { name: "Mirefather", latin: "Bufo senex", note: "Older than the pond that hides him." },
  { name: "Cinderling", latin: "Salamandra ignita", note: "Sleeps inside the coals you forgot." },
  { name: "Nightmouth", latin: "Chiroptera vorax", note: "Hears your name before you say it." },
  { name: "Shellwright", latin: "Cancer faber", note: "Builds its armour from drowned keys." },
  { name: "Gallowcrow", latin: "Corvus funestus", note: "Remembers every face that looked away." },
  { name: "Moonhare", latin: "Lepus lunaris", note: "Outruns its own shadow, barely." },
  { name: "Coilwyrm", latin: "Serpens tacitus", note: "Its patience is a kind of venom." },
  { name: "Greyhush", latin: "Vulpes silens", note: "Steps where the snow forgets." },
];

export const ELEMENTS: { name: string; key: "ember" | "tide" | "moss"; verb: string }[] = [
  { name: "Ember", key: "ember", verb: "scorches" },
  { name: "Tide", key: "tide", verb: "drowns" },
  { name: "Moss", key: "moss", verb: "strangles" },
];

const PLACES = [
  "the Ninth Fen",
  "Saltgrave",
  "the Unlit Mill",
  "Wether Hollow",
  "the Drowned Chapel",
  "Ashcombe",
  "the Long Ditch",
  "Gallow Moor",
  "the Weir",
  "Coldharbour",
  "the Bone Orchard",
  "Thornwick",
  "the Silt Road",
  "Hob's Cross",
];

export function roman(n: number): string {
  if (n <= 0) return "N";
  const map: [number, string][] = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let out = "";
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
}

export function creatureName(species: number, id: number) {
  return `${SPECIES[species]?.name ?? "Unknown"} of ${PLACES[(id * 7 + species) % PLACES.length]}`;
}

export const artFor = (species: number) => `/creatures/${String(species + 1).padStart(2, "0")}.png`;

export const elementOf = (e: Element) => ELEMENTS[e];
