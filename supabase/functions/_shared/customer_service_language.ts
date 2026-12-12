export type CustomerSupportLanguage = "en" | "sn" | "nd";

const catalogueIntroductions = {
  sn: /^(?:ndinoda\s+|ndiri kutsvaga\s+|mune\s+)(.+?)(?:\s+here)?\??$/iu,
  nd: /^(?:ngicela\s+|ngidinga ukuthola\s+|ngidinga\s+)(.+?)\??$/iu,
};

export function localCatalogueQuestion(input: string) {
  for (const language of ["sn", "nd"] as const) {
    const match = input.match(catalogueIntroductions[language]);
    if (match) return { language, query: match[1] };
  }
  return null;
}

export function customerGreetingLanguage(
  text: string,
): CustomerSupportLanguage | null {
  if (/^(help|menu|hi|hello)$/iu.test(text)) return "en";
  if (/^(mhoro|makadii|mhoroi)[!?.]?$/iu.test(text)) return "sn";
  if (/^(sawubona|salibonani)[!?.]?$/iu.test(text)) return "nd";
  return null;
}

export const customerSupportCopy = {
  en: {
    help:
      "Tell us what part you need, for example: Do you have an oil filter? For fitment advice or order enquiries, ask for a team member.",
    results: "Matching products:",
    verify:
      "Open the product page for current pricing and availability. Ask our team to confirm fitment before purchasing.",
    noMatch: "No matching public products were found.",
    handoff:
      "Our counter team can help with that request. Please use the contact options on our website.",
  },
  sn: {
    help:
      "Tiudze chikamu chemotokari chauri kutsvaga, semuenzaniso oil filter.",
    results: "Zvikamu zvatawana:",
    verify:
      "Vhura peji rechikamu kuti uone mutengo wazvino uye kana chiripo. Bvunza vashandi vedu kana chichienderana nemotokari yako usati watenga.",
    noMatch: "Hatina kuwana chikamu chinoenderana nezvawatsvaga.",
    handoff:
      "Vashandi vedu vanogona kukubatsira. Shandisa peji redu rekutibata.",
  },
  nd: {
    help:
      "Sitshele ukuthi udinga yiphi ingxenye yemota, njengokuthi i-oil filter.",
    results: "Izingxenye esizitholileyo:",
    verify:
      "Vula ikhasi lengxenye ukuze ubone intengo yamanje lokuthi ikhona yini. Buza abasebenzi bethu ukuthi iyayifanela yini imota yakho ungakathengi.",
    noMatch: "Asitholanga ingxenye ehambelana lalokho okudingayo.",
    handoff:
      "Abasebenzi bethu bangakunceda. Sebenzisa ikhasi lethu lokuxhumana.",
  },
} satisfies Record<CustomerSupportLanguage, Record<string, string>>;
