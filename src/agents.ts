import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** One chat agent, read from a Markdown file in agents/. */
export interface Agent {
  id: string;
  nama: string;
  peranan: string;
  /** What this agent handles. The router reads it to pick who answers. */
  bidang: string;
  /** Position in lists and the dashboard (1 first). */
  urutan: number;
  /** The agent's own prompt: everything after the front matter. */
  prompt: string;
}

/** The agent that answers when nothing points elsewhere. */
export const DEFAULT_AGENT_ID = "kak-liza";

const SHARED_RULES_FILE = "peraturan-bersama.md";
const REQUIRED = ["id", "nama", "peranan", "bidang"] as const;

export function parseAgent(text: string, source: string): Agent {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${source}: missing the --- front matter at the top`);
  const fields: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const field = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (field) fields[field[1]!] = field[2]!.trim();
  }
  for (const key of REQUIRED) {
    if (!fields[key]) throw new Error(`${source}: front matter needs "${key}:"`);
  }
  const prompt = match[2]!.trim();
  if (!prompt) throw new Error(`${source}: the prompt after the front matter is empty`);
  const urutan = Number(fields.urutan ?? Number.MAX_SAFE_INTEGER);
  return { id: fields.id!, nama: fields.nama!, peranan: fields.peranan!, bidang: fields.bidang!, urutan, prompt };
}

export interface AgentTeam {
  agents: Agent[];
  sharedRules: string;
}

/** Reads every agent file and the shared rules from a folder, ordered by `urutan`. */
export function loadAgentTeam(dir: string): AgentTeam {
  const sharedRules = readFileSync(join(dir, SHARED_RULES_FILE), "utf8").trim();
  const agents = readdirSync(dir)
    .filter((name) => name.endsWith(".md") && name !== SHARED_RULES_FILE)
    .map((name) => parseAgent(readFileSync(join(dir, name), "utf8"), name))
    .sort((a, b) => a.urutan - b.urutan || a.id.localeCompare(b.id));
  const ids = new Set<string>();
  for (const agent of agents) {
    if (ids.has(agent.id)) throw new Error(`Two agent files use the id "${agent.id}"`);
    ids.add(agent.id);
  }
  if (!ids.has(DEFAULT_AGENT_ID)) throw new Error(`No agent file has the id "${DEFAULT_AGENT_ID}"`);
  return { agents, sharedRules };
}

export function findAgent(team: AgentTeam, id: string | undefined): Agent {
  return team.agents.find((agent) => agent.id === id) ?? team.agents.find((agent) => agent.id === DEFAULT_AGENT_ID)!;
}
