// Two saves made one: the server's and another app's (Herdr's shared.json), each earned on its
// own agents. Counts add up, sets join, and for a choice both made (a partner) `theirs` wins.
import { GAME, CAUGHT, PARTNERS, PROJECTS, GYMS, withCaptureForms, withPartyForms } from "./game.js";

const sumBy = (a = {}, b = {}) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
  return out;
};
const union = (a = [], b = []) => [...new Set([...a, ...b])];

// Days add up field by field; recent turn lengths are joined.
function mergeStats(a, b) {
  if (!a && !b) return undefined;
  const days = { ...(a?.days ?? {}) };
  for (const [k, d] of Object.entries(b?.days ?? {})) days[k] = sumBy(days[k], d);
  return { days, lengths: [...(a?.lengths ?? []), ...(b?.lengths ?? [])].slice(-200) };
}

function mergeGame(a, b, caught) {
  const sa = a.streak ?? { last: null, days: 0, best: 0 }, sb = b.streak ?? { last: null, days: 0, best: 0 };
  const later = (sb.last ?? "") > (sa.last ?? "") ? sb : sa;
  // The earlier of two entries for the same Pokemon is when it was really first caught.
  const dex = { ...(b.dex ?? {}) };
  for (const [id, e] of Object.entries(a.dex ?? {})) if (!dex[id] || e.at < dex[id].at) dex[id] = e;
  const recentLen = Math.max(a.recent?.length ?? 0, b.recent?.length ?? 0);
  const stats = mergeStats(a.stats, b.stats);
  const gymOwner = a.gyms ? a : b, classic = union(a.classic, b.classic);
  // A newer save on the other side can skip migration of this older open gym.
  let gyms = gymOwner.gyms?.at === 7 && (gymOwner.version ?? 1) < 7
    ? { ...gymOwner.gyms, need: GYMS[7].options.map((parts) => parts.map((p) => p.min)) }
    : gymOwner.gyms;
  // The open gym's Classic badge may come from the other side.
  if (gyms && classic.includes(GYMS[gyms.at]?.id)) gyms = { ...gyms, head: true };
  const party = a.party?.length ? a.party : b.party ?? [];
  const pokemon = sumBy(a.pokemon, b.pokemon);
  // XP waiting for a starter goes to the lead the other side brings: nothing would ever claim it.
  let bank = (a.bank ?? 0) + (b.bank ?? 0);
  if (party.length && bank) {
    pokemon[party[0]] = (pokemon[party[0]] ?? 0) + bank;
    bank = 0;
  }
  // Legendaries from milestones wait until caught, whichever side they're on: they never come twice.
  const wild = [...(a.wild ?? []), ...(b.wild ?? [])]
    .filter((e, i, all) => e.staying && !caught.includes(e.id) && all.findIndex((x) => x.staying && x.id === e.id) === i);
  return {
    ...b, ...a,
    xp: sumBy(a.xp, b.xp),
    // One party: ours if we have one; each Pokemon's XP and the trainer's lifetime XP add up.
    pokemon,
    party,
    lifetime: (a.lifetime ?? 0) + (b.lifetime ?? 0),
    bank,
    gifts: { got: union(a.gifts?.got, b.gifts?.got), pending: union(a.gifts?.pending, b.gifts?.pending) },
    results: {},
    seen: union(a.seen, b.seen),
    tasks: (a.tasks ?? 0) + (b.tasks ?? 0),
    subtasks: (a.subtasks ?? 0) + (b.subtasks ?? 0),
    evolutions: (a.evolutions ?? 0) + (b.evolutions ?? 0),
    streak: { ...later, best: Math.max(sa.best ?? 0, sb.best ?? 0) },
    badges: union(a.badges, b.badges),
    medals: union(a.medals, b.medals),
    classic,
    deliveries: union(union(a.deliveries, b.deliveries), Object.entries(stats?.days ?? {}).filter(([, d]) => d.merged > 0).map(([k]) => k)).sort().slice(-40),
    gyms,
    shiny: union(a.shiny, b.shiny),
    captures: {
      classic: sumBy(a.captures.classic, b.captures.classic),
      shiny: sumBy(a.captures.shiny, b.captures.shiny),
    },
    encounter: wild[0] ?? null,
    wild,
    happy: {},
    encounters: sumBy(a.encounters, b.encounters),
    recent: [...(a.recent ?? []), ...(b.recent ?? [])].sort((x, y) => y.at - x.at).slice(0, recentLen),
    dex,
    bag: sumBy(a.bag, b.bag),
    fainted: { ...(b.fainted ?? {}), ...(a.fainted ?? {}) },
    quests: a.quests ?? b.quests ?? null,
    // An unversioned save is version 1. The server upgrades both sides first: the result takes the newer
    // version, so an upgrade the older side still needed would never run.
    version: Math.max(a.version ?? 1, b.version ?? 1),
    stats,
  };
}

// `mine` and `theirs` hold the save keys (GAME, CAUGHT, PARTNERS, PROJECTS); returns the merged ones.
export function mergeSaves(mine, theirs) {
  const formsOf = (save) => withPartyForms(withCaptureForms(save[GAME] ?? {}, save[CAUGHT]));
  const caught = union(mine[CAUGHT] ?? [], theirs[CAUGHT] ?? []).sort((x, y) => x - y);
  return {
    [GAME]: mergeGame(formsOf(mine), formsOf(theirs), caught),
    [CAUGHT]: caught,
    [PARTNERS]: { ...(mine[PARTNERS] ?? {}), ...(theirs[PARTNERS] ?? {}) },
    [PROJECTS]: { ...(mine[PROJECTS] ?? {}), ...(theirs[PROJECTS] ?? {}) },
  };
}
