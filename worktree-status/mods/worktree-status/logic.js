// Decisions for worktree-status: which spaces are worktrees, which group each
// one is in, and how a drop changes that. No Herdr imports, so node:test runs it.

/** @typedef {"hold" | "progress" | "testing" | "review" | "done"} Status */
/** @typedef {Partial<Record<Status, string[]>>} Board Stored order of keys per group. */
/** @typedef {{ key: string, repo: string, checkout: string }} Checkout */
/**
 * @template T
 * @typedef {{ status: Status, label: string, items: (T & Checkout)[] }} Group
 */

/** @type {{ status: Status, label: string }[]} */
export const GROUPS = [
  { status: "hold", label: "On hold" },
  { status: "progress", label: "In progress" },
  { status: "testing", label: "Testing" },
  { status: "review", label: "In review" },
  { status: "done", label: "Done" },
];

/** Where a worktree goes before anyone drags it. */
export const DEFAULT = /** @type {Status} */ ("progress");

const CHECKOUT = /\/\.herdr\/worktrees\/([^/]+)\/([^/]+)\/*$/;

/**
 * The worktree a space folder is, or null for any other folder.
 * Keyed by machine and `<repo>/<checkout>`, so a status survives the space being
 * closed and reopened, and a checkout recreated under the same name.
 * @param {string} folder
 * @param {string | null} machine
 * @returns {Checkout | null}
 */
export function checkoutOf(folder, machine) {
  const m = CHECKOUT.exec(folder ?? "");
  if (!m) return null;
  return { key: `${machine ?? ""}|${m[1]}/${m[2]}`, repo: m[1], checkout: m[2] };
}

/**
 * The status a key has on the board.
 * @param {Board} board
 * @param {string} key
 * @returns {Status}
 */
export function statusOf(board, key) {
  for (const { status } of GROUPS) if (board[status]?.includes(key)) return status;
  return DEFAULT;
}

/**
 * The shown worktrees in their groups. Stored order first, unknown ones appended
 * to the default group in the order they come.
 * @template {{ folder: string, machine: string | null }} T
 * @param {Board} board
 * @param {T[]} spaces
 * @returns {Group<T>[]}
 */
export function groups(board, spaces) {
  /** @type {Map<string, T & Checkout>} */
  const byKey = new Map();
  for (const s of spaces) {
    const c = checkoutOf(s.folder, s.machine);
    if (c && !byKey.has(c.key)) byKey.set(c.key, { ...s, ...c });
  }
  const placed = new Set();
  const out = GROUPS.map(({ status, label }) => {
    const items = (board[status] ?? [])
      .filter((k) => byKey.has(k) && !placed.has(k))
      .map((k) => {
        placed.add(k);
        return /** @type {T & Checkout} */ (byKey.get(k));
      });
    return { status, label, items };
  });
  const rest = [...byKey.values()].filter((i) => !placed.has(i.key));
  /** @type {Group<T>} */ (out.find((g) => g.status === DEFAULT)).items.push(...rest);
  return out;
}

/**
 * The board after dropping `key` into `status`, before `before` (a key in that
 * group), or at the group's end when `before` is null or not in it.
 * @param {Board} board
 * @param {string} key
 * @param {Status} status
 * @param {string | null} before
 * @returns {Board}
 */
export function move(board, key, status, before) {
  /** @type {Board} */
  const next = {};
  for (const { status: s } of GROUPS) {
    const list = (board[s] ?? []).filter((k) => k !== key);
    if (list.length) next[s] = list;
  }
  const list = next[status] ?? [];
  const at = before ? list.indexOf(before) : -1;
  list.splice(at === -1 ? list.length : at, 0, key);
  next[status] = list;
  return next;
}

/**
 * Drops keys whose worktree is gone, so the stored board doesn't grow forever.
 * `exists` says whether a key's checkout is still there; unknown keys (another
 * machine, not checked) are kept.
 * @param {Board} board
 * @param {(key: string) => boolean | null} exists
 * @returns {Board}
 */
export function prune(board, exists) {
  /** @type {Board} */
  const next = {};
  for (const { status } of GROUPS) {
    const list = (board[status] ?? []).filter((k) => exists(k) !== false);
    if (list.length) next[status] = list;
  }
  return next;
}

/**
 * True when two boards hold the same keys in the same order.
 * @param {Board} a
 * @param {Board} b
 */
export function same(a, b) {
  return GROUPS.every(
    ({ status }) => (a[status] ?? []).join("\n") === (b[status] ?? []).join("\n"),
  );
}

const INSIDE = /\/\.herdr\/worktrees\/([^/]+)\/([^/]+)(?:\/|$)/;

/**
 * The worktree a path is in (the checkout folder or below it), or null.
 * @param {string | null | undefined} path
 * @param {string | null} machine
 * @returns {Checkout | null}
 */
export function checkoutIn(path, machine) {
  const m = INSIDE.exec(path ?? "");
  if (!m) return null;
  return { key: `${machine ?? ""}|${m[1]}/${m[2]}`, repo: m[1], checkout: m[2] };
}

/**
 * One terminal from `hc ls --json`. A remote one's address has a machine prefix
 * (`konstantin/t4z`); its `parent` can be local (`t17k`) or remote.
 * @typedef {{ address: string, cwd?: string, parent?: string, status?: string,
 *   name?: string, agent?: string, state?: string, where?: string }} Terminal
 */
/** @typedef {{ machine: string, label: string, status: "working" | "blocked" }} RemoteAgent */
/** @typedef {{ status: "working" | "blocked", agents: RemoteAgent[] }} Remote */

/**
 * Remote agents that work or wait for the user, per local worktree key. An agent
 * belongs to the worktree of its nearest local ancestor terminal. When that
 * ancestor is gone (finished terminals are not listed), the agent's `where` names
 * the space it was started from, matched by name to a local worktree space.
 * Blocked wins over working.
 * @param {Terminal[]} terminals
 * @param {{ name: string, key: string }[]} spaces local worktree spaces
 * @returns {Record<string, Remote>}
 */
export function remotes(terminals, spaces) {
  const byAddress = new Map(terminals.map((t) => [t.address, t]));
  const byName = new Map(spaces.map((s) => [s.name, s.key]));
  /** @param {Terminal} t @returns {string | null} */
  const owner = (t) => {
    const seen = new Set();
    for (
      let p = byAddress.get(t.parent ?? "");
      p && !seen.has(p);
      p = byAddress.get(p.parent ?? "")
    ) {
      seen.add(p);
      if (!p.address.includes("/")) {
        const c = checkoutIn(p.cwd, null);
        if (c) return c.key;
        break;
      }
    }
    return byName.get((t.where ?? "").split(" / ")[0]) ?? null;
  };
  /** @type {Record<string, Remote>} */
  const out = {};
  for (const t of terminals) {
    const slash = t.address.indexOf("/");
    if (slash < 0 || (t.state && t.state !== "live")) continue;
    if (t.status !== "working" && t.status !== "blocked") continue;
    const key = owner(t);
    if (!key) continue;
    const r = (out[key] ??= { status: "working", agents: [] });
    r.agents.push({
      machine: t.address.slice(0, slash),
      label: t.name ?? t.agent ?? t.address,
      status: t.status,
    });
    if (t.status === "blocked") r.status = "blocked";
  }
  return out;
}

/** @typedef {"pending" | "success" | "failure" | "queued" | null} Checks */
/** @typedef {"approved" | "required" | "changes" | null} Review */
/** @typedef {{ number: number, url: string, title: string, checks: Checks, review: Review }} Pr */

/**
 * One GraphQL query for the newest open PR of each branch, by alias b0, b1, ….
 * Branch names go in as variables, never into the query text.
 * @param {string[]} branches
 * @returns {{ query: string, variables: Record<string, string> }}
 */
export function prQuery(branches) {
  const fields =
    "number url title isInMergeQueue reviewDecision commits(last:1){nodes{commit{statusCheckRollup{state}}}}";
  const params = branches.map((_, i) => `$b${i}:String!`).join(",");
  const parts = branches.map(
    (_, i) =>
      `b${i}:pullRequests(headRefName:$b${i},states:[OPEN],first:1,orderBy:{field:CREATED_AT,direction:DESC}){nodes{${fields}}}`,
  );
  /** @type {Record<string, string>} */
  const variables = {};
  branches.forEach((b, i) => (variables[`b${i}`] = b));
  return {
    query: `query($owner:String!,$name:String!${params ? "," + params : ""}){repository(owner:$owner,name:$name){${parts.join(" ")}}}`,
    variables,
  };
}

/** @param {string | null | undefined} state @returns {Checks} */
function checksOf(state) {
  if (state === "SUCCESS") return "success";
  if (state === "FAILURE" || state === "ERROR") return "failure";
  if (state === "PENDING" || state === "EXPECTED") return "pending";
  return null;
}

/** @param {string | null | undefined} decision @returns {Review} */
function reviewOf(decision) {
  if (decision === "APPROVED") return "approved";
  if (decision === "CHANGES_REQUESTED") return "changes";
  if (decision === "REVIEW_REQUIRED") return "required";
  return null;
}

/**
 * The open PR per branch from prQuery's answer. A branch with no open PR is left out.
 * @param {any} json
 * @param {string[]} branches
 * @returns {Record<string, Pr>}
 */
export function parsePrs(json, branches) {
  /** @type {Record<string, Pr>} */
  const out = {};
  const repo = json?.data?.repository ?? {};
  branches.forEach((branch, i) => {
    const pr = repo[`b${i}`]?.nodes?.[0];
    if (!pr) return;
    const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
    out[branch] = {
      number: pr.number,
      url: pr.url,
      title: pr.title ?? "",
      checks: pr.isInMergeQueue ? "queued" : checksOf(rollup),
      review: reviewOf(pr.reviewDecision),
    };
  });
  return out;
}
