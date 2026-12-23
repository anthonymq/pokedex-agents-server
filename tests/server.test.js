// The Pokedex agents server (src/server.js) over real HTTP, on a free port, with its state in a temp folder.
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.POKEDEX_STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pokedex-server-"));
process.env.POKEDEX_NO_CLIPBOARD = "1";
const { startServer } = await import("../src/server.js");
const { setShared, shared, notes } = await import("../src/store.js");
const { GAME, CAUGHT, PARTNERS, BALLS, WILD_MAX, SAVE_VERSION } = await import("../src/game.js");

let server, base;
beforeAll(() => {
  server = startServer({ port: 0, log: () => {} });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => {
  server.stop();
  fs.rmSync(process.env.POKEDEX_STATE, { recursive: true, force: true });
});

const call = (action, ...args) =>
  fetch(`${base}/call`, { method: "POST", body: JSON.stringify({ action, args }) }).then((r) => r.json());
// An agent event an app queued while the server was down, sent with the time it happened.
const callAt = (at, action, ...args) =>
  fetch(`${base}/call`, { method: "POST", body: JSON.stringify({ action, args, at }) }).then((r) => r.json());
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const saveFile = () => fs.readFileSync(path.join(process.env.POKEDEX_STATE, "shared.json"), "utf8");

// Reads server-sent `state` events until one passes `test`.
async function nextState(reader, test) {
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error("stream ended");
    buf += decoder.decode(value, { stream: true });
    let end;
    while ((end = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, end);
      buf = buf.slice(end + 2);
      const data = block.split("\n").find((l) => l.startsWith("data: "));
      if (data && test(JSON.parse(data.slice(6)))) return JSON.parse(data.slice(6));
    }
  }
}

test("changes go through named actions and land in the saved game", async () => {
  expect((await call("setPartner", "/code/app", 25)).ok).toBe(false); // a mascot is a caught Pokemon
  setShared(CAUGHT, [25]);
  expect(await call("setPartner", "/code/app", 25)).toEqual({ ok: true, value: null });
  expect(Object.values(shared(PARTNERS))).toEqual([25]);
  expect((await call("catch", 4)).ok).toBe(false); // a debug action
  process.env.POKEDEX_DEBUG = "1";
  try {
    expect((await call("catch", 4)).ok).toBe(true);
  } finally {
    delete process.env.POKEDEX_DEBUG;
  }
  expect(shared(CAUGHT)).toContain(4);
  expect((await call("release", 4)).ok).toBe(true);
  expect(shared(CAUGHT) ?? []).not.toContain(4);
});

test("spawnWild is refused without debug mode and leaves the save unchanged", async () => {
  const debug = process.env.POKEDEX_DEBUG;
  delete process.env.POKEDEX_DEBUG;
  const before = saveFile();
  try {
    expect(await call("spawnWild", 25)).toEqual({ ok: false, error: "spawnWild is a debug action: start the server with POKEDEX_DEBUG=1" });
    expect(saveFile()).toBe(before);
  } finally {
    if (debug !== undefined) process.env.POKEDEX_DEBUG = debug;
  }
});

test("debug spawnWild saves a normal encounter first and counts it as seen", async () => {
  const debug = process.env.POKEDEX_DEBUG;
  process.env.POKEDEX_DEBUG = "1";
  setShared(GAME, { wild: [] });
  try {
    expect(await call("spawnWild", 25)).toEqual({ ok: true, value: 25 });
    const state = await (await fetch(`${base}/state`)).json();
    const g = state.shared[GAME];
    expect(g.wild[0]).toEqual({ id: 25, at: expect.any(Number), balls: BALLS, weak: 0, project: null });
    expect(g.encounter).toEqual(g.wild[0]);
    expect(g.encounters.seen).toBe(1);
    expect(g.stats.days[dayKey(new Date())].seen).toBe(1);
    expect(JSON.parse(saveFile())[GAME].wild[0]).toEqual(g.wild[0]);
  } finally {
    if (debug === undefined) delete process.env.POKEDEX_DEBUG;
    else process.env.POKEDEX_DEBUG = debug;
  }
});

test("debug spawnWild evicts the oldest non-staying encounter from a full queue", async () => {
  const debug = process.env.POKEDEX_DEBUG;
  process.env.POKEDEX_DEBUG = "1";
  const at = Date.now();
  const wild = [
    { id: 144, at: at - 100, staying: true },
    { id: 4, at: at - 20 }, { id: 7, at: at - 50 }, { id: 10, at: at - 10 }, { id: 13, at },
  ].map((e) => ({ balls: BALLS, weak: 0, project: null, ...e }));
  setShared(GAME, { wild });
  try {
    expect((await call("spawnWild", 150)).ok).toBe(true);
    const g = JSON.parse(saveFile())[GAME];
    expect(g.wild.map((e) => e.id)).toEqual([150, 144, 4, 10, 13]);
    expect(g.wild).toHaveLength(WILD_MAX);
    expect(g.wild[0].staying).toBeUndefined();
    expect(g.wild[1].staying).toBe(true);
    expect(g.encounters).toEqual({ seen: 1, caught: 0, fled: 1 });
  } finally {
    if (debug === undefined) delete process.env.POKEDEX_DEBUG;
    else process.env.POKEDEX_DEBUG = debug;
  }
});

test("debug spawnWild rejects an invalid Kanto number without changing the save", async () => {
  const debug = process.env.POKEDEX_DEBUG;
  process.env.POKEDEX_DEBUG = "1";
  const before = saveFile();
  try {
    expect(await call("spawnWild", 152)).toEqual({ ok: false, error: "152 is not a Kanto number (1 to 151)" });
    expect(saveFile()).toBe(before);
  } finally {
    if (debug === undefined) delete process.env.POKEDEX_DEBUG;
    else process.env.POKEDEX_DEBUG = debug;
  }
});

test("project names are hashed in the save and kept readable only on this machine", async () => {
  setShared(CAUGHT, [...new Set([...(shared(CAUGHT) ?? []), 7])]);
  await call("setPartner", "/work/secret-client-repo", 7);
  await call("resolveProject", "client space", "/work/secret-client-repo");
  const [key] = Object.entries(shared(PARTNERS)).find(([, id]) => id === 7);
  expect(key).toMatch(/^p:[0-9a-f]{16}$/);
  expect(saveFile()).not.toContain("secret-client");
  expect(saveFile()).not.toContain("client space");
  const state = await (await fetch(`${base}/state`)).json();
  expect(state.shared["pokedex.labels"][key]).toBe("secret-client-repo");
  expect(state.shared["pokedex.keys"]["/work/secret-client-repo"]).toBe(key);
  expect(state.shared["pokedex.projects"]["client space"]).toBe("/work/secret-client-repo");
});

test("a save with readable project keys is hashed when it comes in", async () => {
  const game = { version: 5, party: [4], pokemon: { 4: 100 }, dex: { 4: { at: 1, project: "/old/repo", how: "wild" } }, happy: { "/old/repo": true } };
  expect((await call("import", { [GAME]: game, [CAUGHT]: [4], [PARTNERS]: { "/old/repo": 4 } })).ok).toBe(true);
  const key = (await (await fetch(`${base}/state`)).json()).shared["pokedex.keys"]["/old/repo"];
  expect(shared(PARTNERS)[key]).toBe(4);
  expect(shared(GAME).dex[4].project).toBe(key);
  expect(shared(GAME).happy).toEqual({ [key]: true });
  expect(saveFile()).not.toContain("/old/repo");
});

test("the state carries what the apps draw from the clock, and the rules' versions", async () => {
  const version = await (await fetch(`${base}/version`)).json();
  expect(version).toEqual({ rules: expect.any(Number), save: expect.any(Number) });
  const { view } = await (await fetch(`${base}/state`)).json();
  expect(view).toMatchObject({ rules: version.rules, save: version.save, streak: expect.any(Number), week: expect.any(Number) });
  expect(view.quests.some((q) => q.id === "d-tasks")).toBe(true);
});

test("a queued turn counts on the day it happened; one older than 3 days is refused", async () => {
  const yesterday = new Date(Date.now() - 86400000);
  yesterday.setHours(10, 0, 0, 0);
  expect((await callAt(yesterday.getTime(), "taskFinished", "/q/repo", 4, 60000)).ok).toBe(true);
  expect(shared(GAME).stats.days[dayKey(yesterday)].turns).toBe(1);
  const old = await callAt(Date.now() - 4 * 86400000, "taskFinished", "/q/repo", 4, 60000);
  expect(old.ok).toBe(false);
});

test("a turn counts for at most 6 hours, and reports per minute are capped", async () => {
  await call("taskFinished", "/cap/repo", 4, 10 * 86400000);
  expect(shared(GAME).stats.lengths.at(-1)).toBe(6 * 3600000);
  const at = Date.now() - 3600000; // an hour ago: no turn reported yet in that minute
  const replies = [];
  for (let i = 0; i < 31; i++) replies.push(await callAt(at, "taskFinished", "/cap/repo", 4, 1000));
  expect(replies.slice(0, 30).every((r) => r.ok)).toBe(true);
  expect(replies[30]).toEqual({ ok: false, error: "too many taskFinished reports in one minute" });
});

test("bad input is refused without touching the game", async () => {
  expect(await call("catch", 152)).toEqual({ ok: false, error: "152 is not a Kanto number (1 to 151)" });
  expect((await call("eval", "anything")).ok).toBe(false);
  const res = await fetch(`${base}/call`, { method: "POST", body: "not json" });
  expect(res.status).toBe(400);
});

test("a thrown ball plays the encounter on the server and returns the outcome", async () => {
  setShared(GAME, { encounter: { id: 143, at: Date.now(), balls: 1 } });
  const realRandom = Math.random;
  Math.random = () => 0; // always caught
  try {
    expect(await call("throwBall", "poke")).toEqual({ ok: true, value: "caught" });
  } finally {
    Math.random = realRandom;
  }
  expect(shared(GAME).encounter).toBeNull();
  expect(shared(CAUGHT)).toContain(143);
});

test("party actions validate forms and persist both variants with their own XP", async () => {
  setShared(CAUGHT, [4, 10, 25]);
  setShared(GAME, {
    party: [4], pokemon: { 25: 256, "-25": 16 }, bag: { thunder: 1 }, shiny: [25],
    captures: { classic: { 4: 0, 10: 8 }, shiny: { 25: 1 } },
  });
  expect(await call("setLead", -10)).toEqual({ ok: false, error: "Shiny Caterpie isn't in your Pokedex" });
  expect(await call("setLead", 25)).toEqual({ ok: false, error: "Pikachu isn't in your Pokedex" });
  setShared(GAME, { ...shared(GAME), captures: { classic: { 4: 0, 10: 8, 25: 1 }, shiny: { 25: 1 } } });
  expect(await call("setParty", [25, -25])).toEqual({ ok: true, value: [25, -25] });
  expect(await call("setLead", -25)).toEqual({ ok: true, value: [-25, 25] });
  expect(await call("useItem", -25, "thunder")).toEqual({ ok: true, value: -26 });
  expect(JSON.parse(saveFile())[GAME]).toMatchObject({
    party: [-26, 25], pokemon: { 25: 256, "-26": 16 },
    captures: { classic: { 25: 1 }, shiny: { 25: 1, 26: 0 } },
  });
});

test("a merge awards the medals the joined progress has earned", async () => {
  setShared(GAME, { tasks: 40, badges: [] });
  setShared("pokedex.merged", []);
  expect(await call("merge", "other", { [GAME]: { tasks: 20 } })).toEqual({ ok: true, value: "merged" });
  expect(shared(GAME).tasks).toBe(60);
  expect(shared(GAME).medals).toContain("tasks50");
});

test("a fresh app's empty save (null keys) is recorded as merged, changing nothing", async () => {
  setShared(GAME, { tasks: 7, badges: [] });
  setShared("pokedex.merged", []);
  const before = saveFile();
  expect(await call("merge", "fresh", { [GAME]: null, [CAUGHT]: null })).toEqual({ ok: true, value: "nothing to merge" });
  expect(shared(GAME).tasks).toBe(7);
  expect(shared("pokedex.merged")).toEqual(["fresh"]);
  expect(JSON.parse(saveFile())[GAME]).toEqual(JSON.parse(before)[GAME]);
  // Recorded, so the same app's later copy of the server's save is never added on top.
  expect(await call("merge", "fresh", { [GAME]: { tasks: 7 } })).toEqual({ ok: true, value: "already merged" });
  expect(shared(GAME).tasks).toBe(7);
});

test("/share returns an X post with the totals and writes a readable card", async () => {
  setShared(CAUGHT, [1, 4, 7, 25]);
  setShared(GAME, { tasks: 12, badges: ["boulder"], shiny: [25] });
  const r = await fetch(`${base}/share`, { method: "POST", body: "{}" }).then((res) => res.json());
  expect(r.ok).toBe(true);
  expect(r.text).toContain("4/151 caught (1 shiny");
  expect(r.text).toContain("1/8 badges · 12 tasks");
  expect(new URL(r.url).searchParams.get("text")).toBe(r.text);
  expect(r.copied).toBe(false);
  const { decodePng } = await import("../src/share.js");
  const card = decodePng(fs.readFileSync(r.card));
  expect(card.width).toBe(1200);
  expect(card.height).toBe(675);
});

test("/events sends the state at once, then again after a change", async () => {
  const res = await fetch(`${base}/events`);
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  const reader = res.body.getReader();
  const first = await nextState(reader, () => true);
  expect(first).toHaveProperty("shared");
  expect(first).toHaveProperty("notes");
  const changed = nextState(reader, (s) => s.shared["agents.sort"] === "grouped");
  await call("setSort", "grouped");
  expect((await changed).shared["agents.sort"]).toBe("grouped");
  await reader.cancel();
});

test("/ws sends the state on open, then again after a change", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
  const states = [];
  let wake = null;
  ws.onmessage = (e) => { states.push(JSON.parse(e.data)); wake?.(); };
  const until = (test) => new Promise((resolve) => {
    const check = () => { const hit = states.find(test); if (hit) resolve(hit); };
    wake = check;
    check();
  });
  expect(await until(() => true)).toHaveProperty("shared");
  await new Promise((r) => (ws.readyState === 1 ? r() : (ws.onopen = r)));
  await call("setSort", "priority");
  expect((await until((s) => s.shared["agents.sort"] === "priority")).shared["agents.sort"]).toBe("priority");
  ws.close();
});

test("a merge upgrades an old app's save first: its XP, party and Classic badges come along", async () => {
  setShared(GAME, { version: SAVE_VERSION, tasks: 2, party: [], pokemon: {}, bank: 30, lifetime: 30, captures: { classic: {}, shiny: {} }, gyms: { at: 0, since: "2027-01-01", need: [[5]], c: {}, head: false } });
  setShared(CAUGHT, []);
  setShared(PARTNERS, {});
  setShared("pokedex.merged", []);
  // What pokemon-herdr saved before this server existed: no version, XP per project.
  const old = { [GAME]: { xp: { "/a": 9000, "/b": 3000 }, tasks: 400, badges: ["boulder"] }, [CAUGHT]: [25], [PARTNERS]: { "/a": 6, "/b": 25 } };
  expect(await call("merge", "herdr", old)).toEqual({ ok: true, value: "merged" });
  expect(shared(GAME)).toMatchObject({ version: SAVE_VERSION, tasks: 402, lifetime: 12030, bank: 0, party: [6, 25], pokemon: { 6: 9030, 25: 3000 }, badges: [], classic: ["boulder"], gyms: { at: 0, head: true } });
  expect(shared(CAUGHT)).toEqual([6, 25]);
});

test("a merge keeps the legendaries still waiting, on either side, and drops one already caught", async () => {
  const waiting = (id) => ({ id, at: 1, balls: 3, weak: 0, project: null, staying: true });
  const save = (wild, legends) => ({ version: SAVE_VERSION, wild, legends, captures: { classic: {}, shiny: {} } });
  setShared(GAME, save([waiting(151), waiting(144), { id: 16, at: Date.now(), balls: 3 }], { run: 0, week: null, mew: true }));
  setShared(CAUGHT, [1]);
  setShared("pokedex.merged", []);
  await call("merge", "herdr", { [GAME]: save([waiting(151), waiting(150)], { run: 0, week: null, mew: false }), [CAUGHT]: [144] });
  expect(shared(GAME).wild.map((e) => e.id)).toEqual([151, 150]);
  expect(shared(GAME).encounter.id).toBe(151);
});

test("a released Pokemon leaves the party and its projects; the whole party can't go", async () => {
  setShared(GAME, { version: SAVE_VERSION, party: [4, 25], pokemon: { 4: 100, 25: 50 }, captures: { classic: { 4: 0, 25: 1 }, shiny: {} } });
  setShared(CAUGHT, [4, 25]);
  setShared(PARTNERS, { "p:0000000000000001": 4 });
  expect((await call("release", 4)).ok).toBe(true);
  expect(shared(CAUGHT)).toEqual([25]);
  expect(shared(GAME)).toMatchObject({ party: [25], pokemon: { 4: 100, 25: 50 } });
  expect(shared(PARTNERS)).toEqual({ "p:0000000000000001": 25 });
  expect((await call("setLead", 25)).ok).toBe(true);
  expect((await call("release", 25)).error).toContain("whole party");
  expect(shared(CAUGHT)).toEqual([25]);
});

test("web pages are refused: a foreign Origin or Host reads and changes nothing", async () => {
  const before = saveFile();
  const post = (headers) => fetch(`${base}/call`, { method: "POST", headers, body: JSON.stringify({ action: "setOption", args: ["alert", "off"] }) });
  for (const headers of [{ origin: "https://evil.example" }, { origin: "null" }, { origin: "http://localhost:3000" }, { host: "evil.example" }]) {
    expect((await post(headers)).status).toBe(403);
    for (const route of ["/state", "/events", "/version", "/ws"]) expect((await fetch(`${base}${route}`, { headers })).status).toBe(403);
    expect((await fetch(`${base}/share`, { method: "POST", headers, body: "{}" })).status).toBe(403);
  }
  expect(saveFile()).toBe(before);
  const opened = (origin) => new Promise((resolve) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws`, { headers: { origin } });
    ws.onmessage = () => { ws.close(); resolve(true); };
    ws.onerror = () => resolve(false);
  });
  expect(await opened("https://evil.example")).toBe(false);
  expect(await opened(base)).toBe(true); // a client that names the server itself
  expect((await post({ host: `localhost:${server.port}` })).status).toBe(200);
});

test("notes from one call each have their own time, so an app that skips up to the last one shows them all", async () => {
  const at = Date.now();
  setShared(GAME, { version: SAVE_VERSION, party: [4], pokemon: { 4: 1020 }, lifetime: 990, tasks: 49, captures: { classic: { 4: 0 }, shiny: {} } });
  setShared(CAUGHT, [4]);
  await call("taskFinished", "/repo/notes", 4, 60000);
  const times = notes().filter((n) => n.at >= at).map((n) => n.at);
  expect(times.length).toBeGreaterThan(2); // Eevee, the evolution, the medal
  expect(times).toEqual([...new Set(times)].sort((a, b) => a - b));
});

const damaged = () => fs.readdirSync(process.env.POKEDEX_STATE).filter((n) => n.includes(".damaged-"));
test("a save damaged while the server runs is kept aside, and the last good one comes back", async () => {
  setShared(GAME, { version: SAVE_VERSION, tasks: 77, captures: { classic: {}, shiny: {} } });
  fs.writeFileSync(path.join(process.env.POKEDEX_STATE, "shared.json"), '{"pokedex.game":{"tasks":7');
  expect((await call("setOption", "alert", "on")).ok).toBe(true);
  expect(shared(GAME).tasks).toBe(77);
  expect(damaged()).toHaveLength(1);
  expect(notes().at(-1).title).toBe("Your Pokedex save was damaged");
});

test("a save damaged before the server starts is kept aside, not written over", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pokedex-damaged-"));
  const text = '{"pokedex.game":{"lifetime":99999';
  fs.writeFileSync(path.join(dir, "shared.json"), text);
  const boot = `const { startServer } = await import(${JSON.stringify(path.resolve(import.meta.dir, "../src/server.js"))}); startServer({ port: 0, log() {} }).stop(); process.exit(0);`;
  const run = Bun.spawnSync([process.execPath, "-e", boot], { env: { ...process.env, POKEDEX_STATE: dir }, stderr: "pipe" });
  expect(run.exitCode).toBe(0);
  const kept = fs.readdirSync(dir).find((n) => n.includes(".damaged-"));
  expect(fs.readFileSync(path.join(dir, kept), "utf8")).toBe(text);
  expect(JSON.parse(fs.readFileSync(path.join(dir, "shared.json"), "utf8"))[GAME].lifetime).toBe(0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a save replaced from outside (a restored backup) reaches the apps", async () => {
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws`);
  const restored = new Promise((resolve) => { ws.onmessage = (e) => { if (JSON.parse(e.data).shared[GAME].tasks === 1234) resolve(true); }; });
  await new Promise((resolve) => { ws.onopen = resolve; });
  const file = path.join(process.env.POKEDEX_STATE, "shared.json");
  fs.writeFileSync(`${file}.restore`, JSON.stringify({ [GAME]: { version: SAVE_VERSION, tasks: 1234, captures: { classic: {}, shiny: {} } } }));
  fs.renameSync(`${file}.restore`, file);
  expect(await Promise.race([restored, Bun.sleep(2000).then(() => false)])).toBe(true);
  ws.close();
});
