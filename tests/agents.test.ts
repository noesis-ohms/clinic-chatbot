import assert from "node:assert/strict";
import { test } from "node:test";
import { findAgent, loadAgentTeam, parseAgent } from "../src/agents.ts";

test("the four agents load in the order the clinic set", () => {
  const team = loadAgentTeam("agents");
  assert.deepEqual(
    team.agents.map((agent) => agent.nama),
    ["Kak Liza", "En Razak", "Kak Nina", "En Ahmad"],
  );
  assert.match(team.sharedRules, /999/);
  for (const agent of team.agents) {
    assert.ok(agent.bidang.length > 20, `${agent.id} needs a bidang the router can use`);
    assert.ok(agent.prompt.length > 200, `${agent.id} needs a prompt`);
  }
});

test("an unknown agent id falls back to Kak Liza", () => {
  const team = loadAgentTeam("agents");
  assert.equal(findAgent(team, "nobody").id, "kak-liza");
  assert.equal(findAgent(team, "en-ahmad").nama, "En Ahmad");
});

test("an agent file without front matter or with a missing field is refused", () => {
  assert.throws(() => parseAgent("# no front matter", "x.md"), /front matter/);
  assert.throws(() => parseAgent("---\nid: a\nnama: A\nperanan: B\n---\nprompt", "x.md"), /bidang/);
  assert.throws(() => parseAgent("---\nid: a\nnama: A\nperanan: B\nbidang: C\n---\n", "x.md"), /empty/);
});
