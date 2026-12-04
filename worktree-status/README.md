# Worktree Status, a Herdr mod

**Sort your worktree spaces into On hold, In progress, Testing, In review and Done by hand.** A small block in the sidebar, between Spaces and Agents.

## How it works

- Every space whose folder is `~/.herdr/worktrees/<repo>/<checkout>` is listed. A new one goes in **In progress**.
- Drag a row onto another row to put it there (in that group, before that row). Drag it onto a group's header to put it at the end of that group.
- Click a row to switch to its space. Click a header to fold its group.
- A spinner after the name means an agent in that space is working. A `●` means one is blocked or done, and wins over the spinner.
- A worktree with an open PR gets a second line: `#<number>` (click it to open the PR on GitHub, hover for its title), then two icons. A circle is CI: yellow dashed running, green check passed, red x failed, cyan merge icon in the merge queue. A person is review: green check approved, yellow needs approval, red x changes requested. Worktrees on other machines get no PR line.
- A server icon after the spinner means agents on another machine (herdr-core, `hc`) work for this worktree: with a spinner while they work, red when one is blocked. Hover for the agents. An agent belongs to the worktree of the local terminal that started it (directly or through other remote agents); when that terminal is gone, to the local worktree space named in its `where`. Idle and done remote agents are not shown.
- The `↻` button in the title row updates PR status now. It spins while an update runs; hover it to see how old the last update is.
- When more than one repo has worktrees, each row names its repo.
- A narrow sidebar shows only the count per group.

The status belongs to the checkout (machine + `<repo>/<checkout>`), not to the space, so it stays when you close and open the space again.

## Install

Requires the [Herdr app](https://herdr.dev) (tested on 0.1.18, macOS), `git`, and for PR markers the [GitHub CLI](https://cli.github.com) signed in (`gh auth status`).

```sh
git clone https://github.com/backevik/herdr-mods.git
cp -R herdr-mods/worktree-status/mods/worktree-status ~/.config/herdr-app/mods/
herdr-app check ~/.config/herdr-app/mods/worktree-status
```

Then add a block to your layout's `sidebar-lists` column, before `agents` (clone a shipped layout first with `layout.clone`):

```json
{
  "id": "worktree-status",
  "type": "block",
  "content": { "mod": "worktree-status" },
  "size": { "weight": 1 },
  "min": 90
}
```

## What this does to your machine

- **Runs** `hc ls --json` every 5 seconds (read-only, a local call to herdr-core, about 20 ms). Also `git symbolic-ref --short -q HEAD` in each worktree on this computer, `gh repo view` once per repo, and `gh api graphql` once per repo: one read-only query for the newest open PR of each branch (number, URL, title, CI rollup, review decision, merge queue). The git and gh calls happen when the list of worktrees changes, every 60 seconds while the window is in front, and when you click `↻`.
- **Network:** only the GitHub API, through `gh` and its login. Clicking `#<number>` opens the PR in your browser.
- **Writes** the groups to Herdr's shared state, key `worktree-status.board` (in `~/.config/herdr-app/shared.json`), and which groups are folded and the last PR results to the mod's own `localStorage`.
- **Reads** whether each stored checkout folder still exists under `~/.herdr/worktrees/` when it starts, and forgets the ones that are gone. Checkouts on other machines are kept.
