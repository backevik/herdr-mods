import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkoutOf,
  statusOf,
  groups,
  move,
  prune,
  same,
  prQuery,
  parsePrs,
  checkoutIn,
  remotes,
  DEFAULT,
} from "../mods/worktree-status/logic.js";

const ROOT = "/home/me/.herdr/worktrees";

/** @param {string} checkout @param {string | null} [machine] */
const space = (checkout, machine = null) => ({
  id: checkout,
  folder: `${ROOT}/app/${checkout}`,
  machine,
});

test("checkoutOf finds worktree folders only", () => {
  assert.deepEqual(checkoutOf(`${ROOT}/app/fix-thing`, null), {
    key: "|app/fix-thing",
    repo: "app",
    checkout: "fix-thing",
  });
  assert.deepEqual(checkoutOf(`${ROOT}/app/fix-thing/`, "vps"), {
    key: "vps|app/fix-thing",
    repo: "app",
    checkout: "fix-thing",
  });
  assert.equal(checkoutOf("/home/me", null), null);
  assert.equal(checkoutOf(`${ROOT}/app`, null), null);
  assert.equal(checkoutOf(`${ROOT}/app/fix-thing/src`, null), null);
  assert.equal(checkoutOf("", null), null);
});

test("groups puts unknown worktrees in the default group, in space order", () => {
  const g = groups({}, [space("a"), { id: "home", folder: "/home/me", machine: null }, space("b")]);
  assert.deepEqual(
    g.map((x) => [x.status, x.items.map((i) => i.id)]),
    [
      ["hold", []],
      ["progress", ["a", "b"]],
      ["testing", []],
      ["review", []],
      ["done", []],
    ],
  );
});

test("groups follows the stored board and skips gone keys", () => {
  const board = { review: ["|app/b", "|app/gone"], progress: ["|app/c"], testing: ["|app/d"] };
  const g = groups(board, [space("a"), space("b"), space("c"), space("d")]);
  assert.deepEqual(Object.fromEntries(g.map((x) => [x.status, x.items.map((i) => i.id)])), {
    hold: [],
    progress: ["c", "a"],
    testing: ["d"],
    review: ["b"],
    done: [],
  });
});

test("groups shows a checkout once when two spaces share it", () => {
  const g = groups({}, [space("a"), { ...space("a"), id: "a2" }]);
  assert.deepEqual(g.find((x) => x.status === "progress")?.items.map((i) => i.id), ["a"]);
});

test("groups keeps machines apart", () => {
  const g = groups({ done: ["vps|app/a"] }, [space("a"), space("a", "vps")]);
  /** @param {string} status */
  const keys = (status) => g.find((x) => x.status === status)?.items.map((i) => i.key);
  assert.deepEqual(keys("progress"), ["|app/a"]);
  assert.deepEqual(keys("done"), ["vps|app/a"]);
});

test("move appends, inserts before a key, and leaves the old group", () => {
  let b = move({}, "a", "review", null);
  assert.deepEqual(b, { review: ["a"] });
  b = move(b, "b", "review", "a");
  assert.deepEqual(b, { review: ["b", "a"] });
  b = move(b, "a", "done", "missing");
  assert.deepEqual(b, { review: ["b"], done: ["a"] });
  b = move(b, "b", "done", null);
  assert.deepEqual(b, { done: ["a", "b"] });
});

test("move reorders inside a group", () => {
  assert.deepEqual(move({ hold: ["a", "b", "c"] }, "c", "hold", "a"), { hold: ["c", "a", "b"] });
  assert.deepEqual(move({ hold: ["a", "b", "c"] }, "a", "hold", null), { hold: ["b", "c", "a"] });
});

test("statusOf defaults for unknown keys", () => {
  assert.equal(statusOf({ done: ["a"] }, "a"), "done");
  assert.equal(statusOf({ done: ["a"] }, "b"), DEFAULT);
});

test("prune drops only keys known to be gone", () => {
  const b = { hold: ["a", "b"], done: ["c"] };
  assert.deepEqual(
    prune(b, (k) => (k === "a" ? false : k === "c" ? false : null)),
    { hold: ["b"] },
  );
});

test("same compares order", () => {
  assert.equal(same({ hold: ["a"] }, { hold: ["a"], done: [] }), true);
  assert.equal(same({ hold: ["a", "b"] }, { hold: ["b", "a"] }), false);
});

test("prQuery puts branches in variables, one alias each", () => {
  const { query, variables } = prQuery(["a/b", 'x"y']);
  assert.deepEqual(variables, { b0: "a/b", b1: 'x"y' });
  assert.match(query, /\$b0:String!,\$b1:String!/);
  assert.match(query, /b1:pullRequests\(headRefName:\$b1,states:\[OPEN\]/);
  assert.doesNotMatch(query, /a\/b/);
});

test("parsePrs maps checks, merge queue and review", () => {
  /** @param {object} pr */
  const node = (pr) => ({ nodes: [pr] });
  /** @param {string} state */
  const commits = (state) => ({ nodes: [{ commit: { statusCheckRollup: { state } } }] });
  const json = {
    data: {
      repository: {
        b0: node({
          number: 1,
          url: "u1",
          title: "Add x",
          isInMergeQueue: false,
          reviewDecision: "APPROVED",
          commits: commits("SUCCESS"),
        }),
        b1: node({
          number: 2,
          url: "u2",
          isInMergeQueue: false,
          reviewDecision: "REVIEW_REQUIRED",
          commits: commits("PENDING"),
        }),
        b2: node({
          number: 3,
          url: "u3",
          isInMergeQueue: true,
          reviewDecision: "APPROVED",
          commits: commits("PENDING"),
        }),
        b3: node({
          number: 4,
          url: "u4",
          isInMergeQueue: false,
          reviewDecision: "CHANGES_REQUESTED",
          commits: commits("ERROR"),
        }),
        b4: node({
          number: 5,
          url: "u5",
          isInMergeQueue: false,
          reviewDecision: null,
          commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
        }),
        b5: { nodes: [] },
      },
    },
  };
  const prs = parsePrs(json, ["a", "b", "c", "d", "e", "f"]);
  assert.deepEqual(prs, {
    a: { number: 1, url: "u1", title: "Add x", checks: "success", review: "approved" },
    b: { number: 2, url: "u2", title: "", checks: "pending", review: "required" },
    c: { number: 3, url: "u3", title: "", checks: "queued", review: "approved" },
    d: { number: 4, url: "u4", title: "", checks: "failure", review: "changes" },
    e: { number: 5, url: "u5", title: "", checks: null, review: null },
  });
  assert.deepEqual(parsePrs({ errors: [{}] }, ["a"]), {});
});

test("checkoutIn finds the worktree of a folder or one below it", () => {
  assert.equal(checkoutIn(`${ROOT}/app/a`, null)?.key, "|app/a");
  assert.equal(checkoutIn(`${ROOT}/app/a/frontend/src`, null)?.key, "|app/a");
  assert.equal(checkoutIn(`${ROOT}/app/a`, "kai")?.key, "kai|app/a");
  assert.equal(checkoutIn(`${ROOT}/app`, null), null);
  assert.equal(checkoutIn("/home/me/projects/main", null), null);
  assert.equal(checkoutIn(undefined, null), null);
});

test("remotes links remote agents to the worktree of their local ancestor", () => {
  const spaces = [
    { name: "a", key: "|app/a" },
    { name: "b", key: "|app/b" },
  ];
  /** @type {import("../mods/worktree-status/logic.js").Terminal[]} */
  const terminals = [
    { address: "t1", cwd: `${ROOT}/app/a/frontend`, status: "done", where: "a / 1" },
    { address: "kai/t2", parent: "t1", name: "planner", status: "working", state: "live", where: "a / 1" },
    { address: "kai/t3", parent: "kai/t2", name: "impl", status: "blocked", state: "live", where: "a / 1" },
    // Parent finished and is not listed: fall back to the space name in `where`.
    { address: "kai/t4", parent: "t9", agent: "opencode", status: "working", state: "live", where: "b / 1" },
    // Idle, done and local agents are not shown.
    { address: "kai/t5", parent: "t1", status: "idle", state: "live", where: "a / 1" },
    { address: "kai/t6", parent: "t1", status: "done", state: "live", where: "a / 1" },
    { address: "t7", cwd: `${ROOT}/app/b`, status: "working", where: "b / 1" },
    // No owner: a remote space of its own.
    { address: "kai/t8", status: "working", state: "live", where: "main / 1" },
    // Not live.
    { address: "kai/t10", parent: "t1", status: "working", state: "finished", where: "a / 1" },
  ];
  assert.deepEqual(remotes(terminals, spaces), {
    "|app/a": {
      status: "blocked",
      agents: [
        { machine: "kai", label: "planner", status: "working" },
        { machine: "kai", label: "impl", status: "blocked" },
      ],
    },
    "|app/b": { status: "working", agents: [{ machine: "kai", label: "opencode", status: "working" }] },
  });
});

test("remotes survives a parent cycle", () => {
  const terminals = [
    { address: "kai/t1", parent: "kai/t2", status: "working", state: "live" },
    { address: "kai/t2", parent: "kai/t1", status: "working", state: "live" },
  ];
  assert.deepEqual(remotes(terminals, []), {});
});
