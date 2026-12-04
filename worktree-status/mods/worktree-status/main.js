// Worktree spaces in five groups (On hold, In progress, Testing, In review, Done) that you
// set by hand: drag a row onto another row or a group's header. Click a row to
// switch to its space, a header to fold its group. A worktree with an open PR
// gets a second line: the PR number (a link) and icons for its CI and review state,
// from GitHub through `gh`. Agents on another machine (`hc`) that were started from
// the worktree show a server icon next to the local spinner while they work or wait.
//
// Plain JavaScript (herdr-app runs no TypeScript), typed with JSDoc against the app's
// gpui-kit.d.ts. This file reads spaces and draws; logic.js decides.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, run, theme, shared, setShared, home, layout, exec, hc, window } from "herdr";
import * as fs from "fs/promises";
import { checkoutOf, groups, move, prune, same, prQuery, parsePrs, remotes } from "./logic.js";

/** @typedef {import("gpui-kit").Context} Context */
/** @typedef {import("gpui-kit").Color} Color */
/** @typedef {import("gpui-kit").Element} Element */
/** @typedef {import("herdr").SpaceInfo} SpaceInfo */
/** @typedef {import("./logic.js").Status} Status */
/** @typedef {import("./logic.js").Board} Board */
/** @typedef {import("./logic.js").Checkout} Checkout */
/** @typedef {import("./logic.js").Pr} Pr */
/** @typedef {import("./logic.js").Checks} Checks */
/** @typedef {import("./logic.js").Review} Review */
/** @typedef {import("./logic.js").Remote} Remote */
/** @typedef {{ status: Status, before: string | null }} Target */

const BOARD = "worktree-status.board";
const FOLDED = "folded";
const PRS = "prs";
// How often PRs are asked for while the window is in front. One GraphQL call per repo.
const PR_EVERY = 60000;

// The mod's own Lucide icons. A circle is CI, a person is review.
/** @param {string} name */
const icon = (name) => `mods/worktree-status/icons/${name}.svg`;

/** CI icon, theme color and tooltip. */
/** @type {Record<Exclude<Checks, null>, [string, string, string]>} */
const CHECKS = {
  pending: ["circle-dashed", "ansi3", "CI running"],
  success: ["circle-check", "ansi2", "CI passed"],
  failure: ["circle-x", "ansi1", "CI failed"],
  queued: ["git-merge", "ansi6", "In the merge queue"],
};

/** Review icon, theme color and tooltip. */
/** @type {Record<Exclude<Review, null>, [string, string, string]>} */
const REVIEW = {
  approved: ["user-check", "ansi2", "Approved"],
  required: ["user", "ansi3", "Needs approval"],
  changes: ["user-x", "ansi1", "Changes requested"],
};

/** Each group's dot, a theme color name. */
/** @type {Record<Status, string>} */
const TONE = { hold: "ansi3", progress: "ansi4", testing: "ansi6", review: "ansi5", done: "ansi2" };

/** @param {any} node @param {string} id @returns {any} */
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same rule as the Spaces list: the sidebar is a rail when it is narrow.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

/** @returns {Board} */
const board = () => /** @type {Board} */ (shared(BOARD) ?? {});

export default class WorktreeStatus extends View {
  /** @param {unknown} _props @param {Context} cx */
  init(_props, cx) {
    /** @type {string | null} the key being dragged */
    this.pressed = null;
    /** @type {Target | null} where it would land */
    this.over = null;
    /** @type {Set<Status>} */
    this.folded = new Set(JSON.parse(localStorage.getItem(FOLDED) ?? "[]"));
    /** @type {Record<string, Pr>} worktree key -> its open PR, from the last look */
    this.prs = JSON.parse(localStorage.getItem(PRS) ?? "{}");
    this.prsAt = 0;
    /** @type {number} when the last look succeeded, 0: never in this run */
    this.prsOk = 0;
    /** @type {string} the worktree keys of the last look */
    this.prsFor = "";
    this.fetching = false;
    /** @type {Record<string, Remote>} worktree key -> its agents on other machines */
    this.remote = {};
    this.listing = false;
    cx.spawn(async () => this.prune());
    cx.timer.every(5000, (cx) => this.tick(cx));
    this.tick(cx);
  }

  // Asks again when the worktrees shown change, or PR_EVERY has passed with the window in front.
  /** @param {Context} cx */
  tick(cx) {
    this.listRemote(cx);
    const keys = this.local()
      .map((w) => w.key)
      .join("\n");
    const due = keys !== this.prsFor || (window()?.active && Date.now() - this.prsAt > PR_EVERY);
    if (!due || this.fetching) return;
    this.prsFor = keys;
    this.prsAt = Date.now();
    this.fetching = true;
    cx.spawn(async (cx) => {
      try {
        this.prs = await this.fetchPrs();
        this.prsOk = Date.now();
        localStorage.setItem(PRS, JSON.stringify(this.prs));
      } catch (e) {
        console.log(`worktree-status: PR lookup failed: ${e}`);
      }
      this.fetching = false;
      cx.notify();
    });
  }

  // Remote agents, from the terminal list of herdr-core (local, about 20 ms).
  /** @param {Context} cx */
  listRemote(cx) {
    if (this.listing) return;
    this.listing = true;
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["ls", "--json"]);
        if (r.code !== 0) throw new Error(r.stderr || "hc ls failed");
        const named = spaces().flatMap((s) => {
          const c = s.machine ? null : checkoutOf(s.folder, null);
          return c ? [{ name: s.name, key: c.key }] : [];
        });
        const next = remotes(JSON.parse(r.stdout).terminals ?? [], named);
        if (JSON.stringify(next) !== JSON.stringify(this.remote)) {
          this.remote = next;
          cx.notify();
        }
      } catch (e) {
        console.log(`worktree-status: hc ls failed: ${e}`);
      }
      this.listing = false;
    });
  }

  // The refresh button: ask now, whatever the timer says.
  /** @param {Context} cx */
  refresh(cx) {
    this.prsFor = "";
    this.prsAt = 0;
    this.tick(cx);
    cx.notify();
  }

  /** Worktree spaces on this computer (gh runs here), one per checkout. */
  local() {
    /** @type {Map<string, { key: string, repo: string, folder: string }>} */
    const out = new Map();
    for (const s of spaces()) {
      if (s.machine) continue;
      const c = checkoutOf(s.folder, null);
      if (c && !out.has(c.key)) out.set(c.key, { key: c.key, repo: c.repo, folder: s.folder });
    }
    return [...out.values()];
  }

  // Branch per checkout (git), then one GraphQL query per repo (gh).
  /** @returns {Promise<Record<string, Pr>>} */
  async fetchPrs() {
    /** @type {Map<string, { folder: string, list: { key: string, branch: string }[] }>} */
    const byRepo = new Map();
    for (const w of this.local()) {
      const r = await exec("git", ["symbolic-ref", "--short", "-q", "HEAD"], { cwd: w.folder });
      const branch = (r.stdout ?? "").trim();
      if (r.code !== 0 || !branch) continue;
      const repo = byRepo.get(w.repo) ?? { folder: w.folder, list: [] };
      repo.list.push({ key: w.key, branch });
      byRepo.set(w.repo, repo);
    }
    /** @type {Record<string, Pr>} */
    const out = {};
    for (const { folder, list } of byRepo.values()) {
      const nwo = await exec(
        "gh",
        ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"],
        { cwd: folder },
      );
      const [owner, name] = (nwo.stdout ?? "").trim().split("/");
      if (nwo.code !== 0 || !owner || !name) throw new Error(nwo.stderr || "gh repo view failed");
      const branches = [...new Set(list.map((l) => l.branch))];
      const { query, variables } = prQuery(branches);
      const args = [
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
      ];
      for (const [k, v] of Object.entries(variables)) args.push("-f", `${k}=${v}`);
      const r = await exec("gh", args, { cwd: folder });
      if (r.code !== 0) throw new Error(r.stderr || "gh api graphql failed");
      const prs = parsePrs(JSON.parse(r.stdout), branches);
      for (const { key, branch } of list) if (prs[branch]) out[key] = prs[branch];
    }
    return out;
  }

  // Forget checkouts on this computer whose folder is gone (removed worktrees).
  async prune() {
    const root = `${home()}/.herdr/worktrees`;
    const b = board();
    /** @type {Map<string, boolean>} */
    const seen = new Map();
    for (const list of Object.values(b)) {
      for (const key of list ?? []) {
        const [machine, rel] = key.split("|");
        if (!machine) seen.set(key, await fs.exists(`${root}/${rel}`));
      }
    }
    const next = prune(b, (k) => seen.get(k) ?? null);
    if (!same(b, next)) setShared(BOARD, next);
  }

  /** @param {Target} target */
  drop(target) {
    const key = this.pressed;
    if (!key || target.before === key) return;
    const next = move(board(), key, target.status, target.before);
    if (!same(board(), next)) setShared(BOARD, next);
  }

  /** @param {Target} target @param {Context} cx */
  hover(target, cx) {
    if (this.pressed === null) return;
    if (this.over?.status === target.status && this.over?.before === target.before) return;
    this.over = target;
    cx.notify();
  }

  /** @param {Context} cx */
  release(cx) {
    this.pressed = null;
    this.over = null;
    cx.notify();
  }

  /**
   * @param {Record<string, Color>} t
   * @param {Status} status
   * @param {string} label
   * @param {number} count
   */
  header(t, status, label, count) {
    const folded = this.folded.has(status);
    const target =
      this.pressed !== null && this.over?.status === status && this.over.before === null;
    return h_flex()
      .id(`group-${status}`)
      .h(26)
      .flex_none()
      .px(8)
      .gap(7)
      .items_center()
      .rounded(7)
      .text_size(11.5)
      .text_color(t.dim)
      .cursor_pointer()
      .when(target, (el) => el.bg(t.selected))
      .when(!target, (el) => el.hover((s) => s.bg(t.hover)))
      .on_mouse_move((_e, cx) => this.hover({ status, before: null }, cx))
      .on_mouse_up("left", (_e, cx) => {
        if (this.pressed !== null) this.drop({ status, before: null });
        else {
          folded ? this.folded.delete(status) : this.folded.add(status);
          localStorage.setItem(FOLDED, JSON.stringify([...this.folded]));
        }
        cx.stop_propagation();
        this.release(cx);
      })
      .child(div().size(7).rounded(4).flex_none().bg(t[TONE[status]]))
      .child(div().flex_1().truncate().child(label))
      .child(div().flex_none().child(String(count)))
      .child(
        svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`)
          .size(11)
          .flex_none(),
      );
  }

  /**
   * @param {Record<string, Color>} t
   * @param {SpaceInfo & Checkout} w
   * @param {Status} status
   * @param {boolean} repos more than one repo is shown: name it on each row
   */
  row(t, w, status, repos) {
    const dragging = this.pressed === w.key;
    const target = this.pressed !== null && !dragging && this.over?.before === w.key;
    const attention = w.status === "blocked" || w.status === "done";
    const pr = this.prs[w.key];
    return v_flex()
      .relative()
      .id(`wt-${w.key}`)
      .flex_none()
      .pl(22)
      .pr(8)
      .when(!!pr, (el) => el.pb(5))
      .rounded(8)
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .when(dragging && this.over !== null && this.over.before !== w.key, (el) => el.opacity(0.5))
      .when(target, (el) => el.child(div().absolute().left(0).right(0).top(0).h(2).bg(t.accent)))
      .on_mouse_down("left", (_e, cx) => {
        this.pressed = w.key;
        this.over = { status, before: w.key };
        cx.notify();
      })
      .on_mouse_move((_e, cx) => this.hover({ status, before: w.key }, cx))
      .on_mouse_up("left", (_e, cx) => {
        if (this.pressed === w.key && this.over?.before === w.key)
          run("space.select", { id: w.id });
        else if (this.pressed !== null) this.drop({ status, before: w.key });
        cx.stop_propagation();
        this.release(cx);
      })
      .child(
        h_flex()
          .h(28)
          .gap(8)
          .items_center()
          .child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(w.name))
          .when(repos, (el) =>
            el.child(
              div().flex_none().max_w(80).truncate().text_size(11.5).text_color(t.dim).child(w.repo),
            ),
          )
          .when(attention, (el) =>
            el.child(
              div()
                .flex_none()
                .text_color(t[w.status] ?? t.unknown)
                .child("●"),
            ),
          )
          // Same spinner as the Agents list. The space reports its most urgent agent,
          // so a blocked or done agent shows its dot instead.
          .when(w.status === "working", (el) =>
            el.child(
              svg("mods/workspace-chrome/spinner.svg")
                .size(12)
                .flex_none()
                .text_color(t.working)
                .spin(900),
            ),
          )
          .children(this.remoteMark(t, w.key)),
      )
      .when(!!pr, (el) => el.child(this.prLine(t, w.key, /** @type {Pr} */ (pr))));
  }

  /**
   * Agents on other machines: a server icon, with a spinner while they work.
   * Blocked wins and shows in the blocked color.
   * @param {Record<string, Color>} t
   * @param {string} key
   * @returns {Element[]}
   */
  remoteMark(t, key) {
    const r = this.remote[key];
    if (!r) return [];
    const blocked = r.status === "blocked";
    const tip = r.agents.map((a) => `${a.machine}: ${a.label} ${a.status}`).join("\n");
    return [
      h_flex()
        .id(`remote-${key}`)
        .flex_none()
        .gap(3)
        .items_center()
        .tooltip(tip)
        .child(svg(icon("server")).size(12).text_color(blocked ? t.blocked : t.working))
        .when(!blocked, (el) =>
          el.child(
            svg("mods/workspace-chrome/spinner.svg").size(10).text_color(t.working).spin(900),
          ),
        ),
    ];
  }

  /**
   * The second line: the PR number, which opens the PR, then its CI and review icons.
   * @param {Record<string, Color>} t
   * @param {string} key
   * @param {Pr} pr
   */
  prLine(t, key, pr) {
    return h_flex()
      .h(16)
      .pl(21)
      .gap(6)
      .items_center()
      .text_size(11.5)
      .child(
        div()
          .id(`pr-${key}`)
          .flex_none()
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground).underline())
          .tooltip(pr.title ? `#${pr.number}: ${pr.title}` : `Open #${pr.number} on GitHub`)
          // Own the press, so the row neither starts a drag nor selects its space.
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_up("left", (_e, cx) => {
            cx.stop_propagation();
            if (this.pressed === null && pr.url) cx.open_url(pr.url);
            this.release(cx);
          })
          .child(`#${pr.number}`),
      )
      .children(this.prMarks(t, key, pr));
  }

  /**
   * The PR's CI and review icons, each with a tooltip.
   * @param {Record<string, Color>} t
   * @param {string} key
   * @param {Pr} pr
   * @returns {Element[]}
   */
  prMarks(t, key, pr) {
    /** @type {[string, string, string, string][]} */
    const marks = [];
    if (pr.checks) marks.push(["ci", ...CHECKS[pr.checks]]);
    if (pr.review) marks.push(["review", ...REVIEW[pr.review]]);
    return marks.map(([kind, name, tone, tip]) =>
      div()
        .id(`${kind}-${key}`)
        .flex_none()
        .tooltip(tip)
        .child(svg(icon(name)).size(12).text_color(t[tone])),
    );
  }

  /** @param {Record<string, Color>} t */
  refreshButton(t) {
    const secs = Math.round((Date.now() - this.prsOk) / 1000);
    const age = !this.prsOk
      ? ""
      : secs < 60
        ? `, updated ${secs}s ago`
        : `, updated ${Math.round(secs / 60)}m ago`;
    return div()
      .id("worktree-status-refresh")
      .size(26)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(6)
      .text_size(14)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(this.fetching ? "Updating PR status…" : `Refresh PR status${age}`)
      .on_click((_e, cx) => this.refresh(cx))
      .child(
        this.fetching
          ? svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)
          : "↻",
      );
  }

  render() {
    const t = /** @type {Record<string, Color>} */ (theme());
    const list = groups(board(), spaces());
    const collapsed = narrow();
    const repos = new Set(list.flatMap((g) => g.items.map((i) => i.repo))).size > 1;

    if (collapsed) {
      return v_flex()
        .size_full()
        .min_h(0)
        .bg(t.chrome)
        .pt(8)
        .gap(2)
        .text_size(12)
        .children(
          list.map((g) =>
            h_flex()
              .id(`rail-${g.status}`)
              .h(24)
              .justify_center()
              .gap(5)
              .items_center()
              .text_color(t.muted)
              .tooltip(`${g.label}: ${g.items.length}`)
              .child(div().size(7).rounded(4).bg(t[TONE[g.status]]))
              .child(String(g.items.length)),
          ),
        );
    }

    /** @type {Element[]} */
    const rows = [];
    for (const g of list) {
      rows.push(this.header(t, g.status, g.label, g.items.length));
      if (!this.folded.has(g.status))
        for (const w of g.items) rows.push(this.row(t, w, g.status, repos));
    }
    const empty = list.every((g) => g.items.length === 0);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .child(
        h_flex()
          .h(31)
          .pl(16)
          .pr(10)
          .flex_none()
          .items_center()
          .text_size(11.5)
          .text_color(t.dim)
          .justify_between()
          .child("Status")
          .child(this.refreshButton(t)),
      )
      .child(
        v_flex()
          .id("worktree-status-list")
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(14)
          .overflow_y_scrollbar()
          .on_mouse_up("left", (_e, cx) => this.release(cx))
          .when(empty, (el) =>
            el.child(
              div().px(8).py(4).text_size(12).text_color(t.dim).child("No worktree spaces open."),
            ),
          )
          .when(!empty, (el) => el.children(rows)),
      );
  }
}
