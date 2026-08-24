#!/usr/bin/env bun
//
// gh-stack worktree cooperation wrapper.
//
// gh stack init/rebase/sync check out stack branches in the worktree they run
// from, and git refuses to check out a branch held by another worktree — in a
// worktree-per-branch workflow this makes gh stack unusable as-is
// (see github/gh-stack#35).
//
// gh stack must run at the repository root (git's "main working tree"): its
// local tracking state lives in the root's git dir (.git/gh-stack) and it
// resolves that file through the per-worktree git dir, so linked worktrees
// cannot see or safely update it.
//
// The wrapper therefore runs gh stack at the repository root after
// temporarily detaching HEAD in every other worktree that holds a stack
// branch. Since gh stack derives the "current stack" from the current branch,
// the relevant branch (the invoking worktree's branch, or the base branch
// when extending a stack) is also temporarily checked out at the repository
// root, so the command targets the intended stack. Everything is restored
// afterwards: the repository root returns to its original head, and each
// detached worktree is checked out again, fast-forwarding it to the (possibly
// rebased) tip of its branch.
//
// For rebase and sync, the wrapper performs the stack rebases ITSELF, with
// exact boundaries: each branch's own commits are delimited by its recorded
// base from gh's state file, and replayed via git rebase --onto. gh runs
// afterwards, finds every branch settled, and acts as a no-op that verifies
// the result and records fresh bases. gh's own rebase machinery is sidelined
// because it discards a recorded base that is no longer in the parent's
// history (e.g. after the parent was amended) and falls back to a merge-base
// below the rewrite, replaying the parent's old commits into its children —
// producing bogus conflicts or, worse, silent duplicates.
//
// On a genuine rebase conflict, the wrapper stops WITHOUT restoring: the
// conflict must be resolved at the repository root, then the run finished
// with `continue` (or unwound with `abort`). The interrupted state — original
// branch tips, detached worktrees, remaining rebases — is persisted in
// .git/gh-stack-wt.pause, and every other mode refuses to start while it
// exists.
//
// init doubles as "extend": when <base> is the top branch of an existing
// stack, the stack's local tracking is deleted (gh stack unstack --local)
// and recreated (gh stack init) with the new branches appended. This is a
// workaround: gh stack has no non-interactive command that adopts an
// existing branch onto an existing stack.
//
// That recreation is safe for live stacked PRs. Verified against real PRs
// in a scratch repository:
// - unstack --local deletes local tracking only; the remote is untouched.
// - re-running init is also purely local.
// - The next sync or submit finds the existing stack object on GitHub and
//   reuses the existing PRs. With an unchanged branch list, the PRs are not
//   modified at all (timestamps included). With appended branches, the
//   stack object is updated in place and PRs are created only for the new
//   branches.
//
// Extending refuses when any stack branch needs a rebase: re-init recomputes
// branch bases, and doing that over un-propagated history edits silently
// replays a parent's old commits into its children.
//
// Usage:
//   scripts/gh-stack-wt.ts init <base> <branch> [<branch>...]
//   scripts/gh-stack-wt.ts rebase [--downstack] [--upstack] [--preserve-dates] [--remote <name>]
//   scripts/gh-stack-wt.ts sync   [--remote <name>]
//   scripts/gh-stack-wt.ts drop
//   scripts/gh-stack-wt.ts continue
//   scripts/gh-stack-wt.ts abort
//   scripts/gh-stack-wt.ts view   [gh stack view args...]
//   scripts/gh-stack-wt.ts push   [--push-trunk] [gh stack push args...]
//   scripts/gh-stack-wt.ts submit [--push-trunk] [gh stack submit args...]
//
// (But do not invoke directly! Invoke via the `make` commands — cf. docs/monorepo-setup.md)
//
// Every command targets the stack of the invoking worktree's checked out
// branch (or the repository root's own branch when invoked there).

import { existsSync } from "node:fs"
import { dirname } from "node:path"
import { $ } from "bun"

// "Parking" (used throughout the implementation): temporarily checking a
// chosen branch out at the repository root, so that gh stack — which
// resolves "the current stack" from its cwd's checked out branch — targets
// the intended stack. If a worktree holds that branch, its HEAD is detached
// first (git refuses to check out one branch in two worktrees); the root's
// original HEAD and every detached worktree are restored once the gh command
// finishes. Parking is distinct from the plain detaching of other worktrees
// holding stack branches, which only frees those branches for gh's own
// checkouts and never moves the root's HEAD.
type Mode = "rebase" | "sync"
type Worktree = { path: string; branch: string | null }
type StackBranch = { name: string; base: string | null }
type Stack = { trunk: string; branches: StackBranch[] }
type InitPlan = { park: string | null; preUnstack: boolean; ghArgs: string[]; toFree: string[] }
// One wrapper-performed rebase: replay boundary..branch onto parent's tip.
type PlanStep = { branch: string; parent: string; boundary: string }
type Pause = {
    mode: Mode
    rootHead: string
    detached: Worktree[]
    originalTips: Record<string, string>
    remaining: PlanStep[]
    ghArgs: string[]
    preserveDates: boolean
    remote: string
}

$.throws(true)

// Precondition violation: reported to the user, then everything is restored.
class Refusal extends Error {}

function die(msg: string): never {
    console.error(`✗ ${msg}`)
    process.exit(1)
}

async function attempt(run: () => Promise<unknown>): Promise<number> {
    try {
        await run()
        return 0
    } catch (err) {
        return (err as { exitCode?: number })?.exitCode ?? 1
    }
}

async function listWorktrees(): Promise<Worktree[]> {
    const raw = await $`git worktree list --porcelain`.quiet().text()
    const out: Worktree[] = []
    let path = ""
    let branch: string | null = null
    const flush = () => {
        if (path) out.push({ path, branch })
        path = ""
        branch = null
    }
    for (const line of raw.split("\n")) {
        if (line.startsWith("worktree ")) {
            flush()
            path = line.slice("worktree ".length)
        } else if (line.startsWith("branch refs/heads/")) {
            branch = line.slice("branch refs/heads/".length)
        } else if (line === "") {
            flush()
        }
    }
    flush()
    return out
}

// "refs/heads/<name>" when on a branch, a commit sha when detached.
async function headState(wt: string): Promise<string> {
    const sym = await $`git -C ${wt} symbolic-ref -q HEAD`.nothrow().quiet().text()
    return sym.trim() || (await $`git -C ${wt} rev-parse HEAD`.quiet().text()).trim()
}

async function assertDetachable(wt: string): Promise<void> {
    // Untracked files are tolerated: git checkout leaves them alone unless
    // they collide with the target branch, in which case git itself refuses.
    const unstaged = await $`git -C ${wt} diff --quiet`.nothrow().quiet()
    const staged = await $`git -C ${wt} diff --cached --quiet`.nothrow().quiet()
    if (unstaged.exitCode !== 0 || staged.exitCode !== 0) {
        throw new Refusal(`${wt} has uncommitted changes to tracked files`)
    }
    const gitDir = (await $`git -C ${wt} rev-parse --path-format=absolute --git-dir`.quiet().text()).trim()
    // existsSync, not Bun.file().exists(): rebase-merge/rebase-apply are
    // directories, which the latter reports as absent.
    for (const f of ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
        if (existsSync(`${gitDir}/${f}`)) {
            throw new Refusal(`${wt} has an in-progress ${f}`)
        }
    }
}

// gh-stack's local tracking state. Read-only — all mutations go through the
// gh CLI, so a schema change can only break our reads, which we detect.
async function readStacks(commonDir: string): Promise<Stack[]> {
    const file = Bun.file(`${commonDir}/gh-stack`)
    if (!(await file.exists())) return []
    const parsed = JSON.parse(await file.text()) as {
        schemaVersion?: number
        stacks?: { trunk: { branch: string }; branches: { branch: string; base?: string }[] }[]
    }
    if (parsed.schemaVersion !== 1) {
        die(`unsupported gh-stack state schema (version ${parsed.schemaVersion}); update this script`)
    }
    return (parsed.stacks ?? []).map(s => ({
        trunk: s.trunk.branch,
        branches: s.branches.map(b => ({ name: b.branch, base: b.base ?? null })),
    }))
}

async function isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    return (await $`git merge-base --is-ancestor ${ancestor} ${descendant}`.nothrow().quiet()).exitCode === 0
}

async function tip(branch: string): Promise<string> {
    return (await $`git rev-parse refs/heads/${branch}`.quiet().text()).trim()
}

async function pickStack(candidates: Stack[], context: string): Promise<Stack> {
    if (!process.stdin.isTTY) {
        throw new Refusal(
            `${context} belongs to multiple stacks; re-run interactively or from a worktree of the intended stack`,
        )
    }
    console.log(`${context} belongs to multiple stacks:`)
    candidates.forEach((s, i) => {
        console.log(`  ${i + 1}. ${s.trunk} <- ${s.branches.map(b => b.name).join(" <- ")}`)
    })
    process.stdout.write("Pick a stack (number): ")
    const answer = await new Promise<string>(resolve => {
        process.stdin.setEncoding("utf8")
        process.stdin.once("data", d => {
            process.stdin.pause()
            resolve(String(d).trim())
        })
    })
    const chosen = candidates[Number(answer) - 1]
    if (chosen === undefined) throw new Refusal(`invalid selection: ${answer}`)
    return chosen
}

// The stack the command should operate on, resolved from the branch checked
// out where the user invoked us (a member branch, or the trunk of a stack).
// Ambiguity prompts for a pick in interactive terminals, and refuses
// otherwise.
async function selectStack(stacks: Stack[], context: string | null): Promise<Stack> {
    if (context === null) throw new Refusal("not on a branch; check out a stack branch first")
    const member = stacks.filter(s => s.branches.some(b => b.name === context))
    if (member.length === 1) return member[0] as Stack
    if (member.length > 1) return pickStack(member, context)
    const trunked = stacks.filter(s => s.trunk === context)
    if (trunked.length === 1) return trunked[0] as Stack
    if (trunked.length > 1) return pickStack(trunked, context)
    throw new Refusal(`${context} is not part of a tracked stack`)
}

// Computes the exact rebase each branch needs. The boundary delimiting a
// branch's own commits is its recorded base when still valid; when the base
// was invalidated on the branch side (e.g. the branch was rewritten by hand),
// the parent's pre-run tip still works provided the branch currently contains
// it. Neither holding means the branch's own commits cannot be identified —
// manual repair territory. The repair recipe: find the last inherited commit
// (the branch's effective old base) with git log/reflog, replay only the
// branch's own commits with `git rebase --onto <parent> <old-base> <branch>`,
// then run `make restack` to verify and re-record bases.
async function buildRebasePlan(stack: Stack): Promise<PlanStep[]> {
    const plan: PlanStep[] = []
    let parent = stack.trunk
    for (const b of stack.branches) {
        const parentTip = await tip(parent)
        let boundary: string
        if (b.base !== null && (await isAncestor(b.base, b.name))) {
            boundary = b.base
        } else if (await isAncestor(parentTip, b.name)) {
            boundary = parentTip
        } else {
            throw new Refusal(
                `cannot determine ${b.name}'s own commits: its recorded base is not among its ancestors, ` +
                    `and neither is ${parent}'s tip — repair manually with git rebase --onto`,
            )
        }
        plan.push({ branch: b.name, parent, boundary })
        parent = b.name
    }
    return plan
}

function pausePath(commonDir: string): string {
    return `${commonDir}/gh-stack-wt.pause`
}

async function readPause(commonDir: string): Promise<Pause | null> {
    const file = Bun.file(pausePath(commonDir))
    if (!(await file.exists())) return null
    return JSON.parse(await file.text()) as Pause
}

async function writePause(commonDir: string, pause: Pause): Promise<void> {
    await Bun.write(pausePath(commonDir), JSON.stringify(pause, null, 2))
}

function rebaseInProgress(commonDir: string): boolean {
    // existsSync, not Bun.file().exists(): these are directories, which the
    // latter reports as absent.
    return existsSync(`${commonDir}/rebase-merge`) || existsSync(`${commonDir}/rebase-apply`)
}

function printPaused(): void {
    console.error("⚠ rebase conflict — nothing was restored.")
    console.error("  Resolve the conflict at the repository root (git add the fixed files), then run:")
    console.error("    make restack-continue")
    console.error("  Or unwind everything with:")
    console.error("    make restack-abort")
}

// Runs the planned rebases bottom-up, skipping branches that already contain
// their parent's tip. On conflict, persists the pause state and reports it.
// Returns true when the whole plan completed.
async function executePlan(
    commonDir: string,
    repoRoot: string,
    steps: PlanStep[],
    pauseBase: Omit<Pause, "remaining">,
): Promise<boolean> {
    for (let i = 0; i < steps.length; i++) {
        const step = steps[i] as PlanStep
        const parentTip = await tip(step.parent)
        if (await isAncestor(parentTip, step.branch)) continue
        console.log(`→ rebasing ${step.branch} onto ${step.parent}`)
        const dateFlags = pauseBase.preserveDates ? ["--committer-date-is-author-date"] : []
        const res =
            await $`git -C ${repoRoot} rebase ${dateFlags} --onto ${parentTip} ${step.boundary} ${step.branch}`.nothrow()
        if (res.exitCode !== 0) {
            if (rebaseInProgress(commonDir)) {
                await writePause(commonDir, { ...pauseBase, remaining: steps.slice(i + 1) })
                printPaused()
                return false
            }
            throw new Refusal(`rebase of ${step.branch} failed without leaving a rebase in progress`)
        }
    }
    return true
}

async function checkoutHead(wt: string, head: string): Promise<number> {
    const target = head.startsWith("refs/heads/")
        ? ["checkout", "--quiet", head.slice("refs/heads/".length)]
        : ["checkout", "--quiet", "--detach", head]
    return (await $`git -C ${wt} ${target}`.nothrow().quiet()).exitCode
}

async function restoreAll(repoRoot: string, rootHead: string, detached: Worktree[]): Promise<void> {
    // Restore the repository root first: parking and gh stack init both leave
    // it on a stack branch, which must be freed before its worktree can
    // re-attach.
    if ((await headState(repoRoot)) !== rootHead && (await checkoutHead(repoRoot, rootHead)) !== 0) {
        console.error(`⚠ failed to restore ${repoRoot} to ${rootHead}`)
    }
    for (const wt of detached) {
        console.log(`← re-attaching ${wt.branch} in ${wt.path}`)
        const res = await $`git -C ${wt.path} checkout --quiet ${wt.branch!}`.nothrow().quiet()
        if (res.exitCode !== 0) {
            console.error(`⚠ failed to re-attach — run: git -C "${wt.path}" checkout "${wt.branch}"`)
        }
    }
}

// gh stack sync reports success even when its internal push fails (observed:
// "⚠ Push failed" followed by "✓ Stack synced" and exit code 0). Verify the
// pushes ourselves and fail loudly instead.
async function assertBranchesPushed(repoRoot: string, branches: string[], remote: string): Promise<number> {
    const unpushed: string[] = []
    for (const b of branches) {
        const local = (await $`git -C ${repoRoot} rev-parse refs/heads/${b}`.nothrow().quiet().text()).trim()
        const remoteTip = (
            await $`git -C ${repoRoot} rev-parse refs/remotes/${remote}/${b}`.nothrow().quiet().text()
        ).trim()
        if (local !== remoteTip) unpushed.push(b)
    }
    if (unpushed.length === 0) return 0
    console.error(`✗ sync did not push: ${unpushed.join(", ")} — run 'make stack-push'`)
    return 1
}

// After the wrapper's own rebases, gh finds every branch settled: it verifies
// the chain, skips rebasing, and records fresh bases — the bookkeeping we
// rely on for the next run's boundaries.
async function ghRecordingPass(commonDir: string, repoRoot: string, pause: Pause): Promise<number> {
    const exitCode = await attempt(() => $`gh stack ${pause.mode} ${pause.ghArgs}`.cwd(repoRoot))
    if (exitCode !== 0 && rebaseInProgress(commonDir)) {
        // Impossible by construction: the wrapper settled every branch, so gh
        // has nothing to rebase. The pause file is still written so that
        // 'make restack-abort' can restore everything after investigation.
        await writePause(commonDir, { ...pause, remaining: [] })
        die(
            "gh stack left a rebase in progress after the wrapper settled the stack — this should be " +
                "impossible, please investigate; recover with 'make restack-abort'",
        )
    }
    if (exitCode === 0 && pause.mode === "sync") {
        return assertBranchesPushed(repoRoot, Object.keys(pause.originalTips), pause.remote)
    }
    return exitCode
}

// Decides between creating a new stack (base is a trunk or untracked branch)
// and extending an existing one (base is the top of a tracked stack).
async function planInit(commonDir: string, base: string, added: string[]): Promise<InitPlan> {
    const stacks = await readStacks(commonDir)
    for (const b of added) {
        if (stacks.some(s => s.branches.some(sb => sb.name === b))) {
            throw new Refusal(`${b} is already part of a stack`)
        }
    }
    const containing = stacks.filter(s => s.branches.some(sb => sb.name === base))
    if (containing.length === 0) {
        return { park: null, preUnstack: false, ghArgs: [base, ...added], toFree: added }
    }
    if (containing.length > 1) throw new Refusal(`${base} belongs to multiple stacks`)
    const stack = containing[0] as Stack
    if (stacks.some(s => s !== stack && s.trunk === base)) {
        throw new Refusal(`${base} is also the trunk of another stack; extending would be ambiguous`)
    }
    const names = stack.branches.map(b => b.name)
    const top = names[names.length - 1]
    if (top !== base) {
        throw new Refusal(`${base} is not the top of its stack (top: ${top}); gh stack does not support forked stacks`)
    }
    let parent = stack.trunk
    for (const b of names) {
        if (!(await isAncestor(parent, b))) {
            throw new Refusal(`stack is not settled: ${b} needs a rebase onto ${parent} — run 'make restack' first`)
        }
        parent = b
    }
    return {
        park: base,
        preUnstack: true,
        ghArgs: [stack.trunk, ...names, ...added],
        toFree: [...names, ...added],
    }
}

// gh stack push/submit only ever push stack branches, never the trunk (in
// the canonical flow the trunk only moves via PR merges). In a solo-dev
// repo that pushes the trunk directly, an unpushed-ahead trunk would make
// PR diffs include its commits — the --push-trunk flag opts into
// fast-forward-pushing it first. A diverged trunk is reported and left
// alone (never force-pushed).
async function pushTrunkIfAhead(repoRoot: string, commonDir: string): Promise<void> {
    const stacks = await readStacks(commonDir)
    if (stacks.length === 0) return
    const rootHead = await headState(repoRoot)
    const rootBranch = rootHead.startsWith("refs/heads/") ? rootHead.slice("refs/heads/".length) : null
    const trunks = [...new Set(stacks.map(s => s.trunk))]
    const member = rootBranch === null ? undefined : stacks.find(s => s.branches.some(b => b.name === rootBranch))
    const trunk =
        member?.trunk ??
        (rootBranch !== null && trunks.includes(rootBranch) ? rootBranch : trunks.length === 1 ? trunks[0] : null)
    if (trunk === null || trunk === undefined) return
    await $`git -C ${repoRoot} fetch --quiet origin ${trunk}`.nothrow().quiet()
    const local = (
        await $`git -C ${repoRoot} rev-parse --verify --quiet refs/heads/${trunk}`.nothrow().quiet().text()
    ).trim()
    const remote = (
        await $`git -C ${repoRoot} rev-parse --verify --quiet refs/remotes/origin/${trunk}`.nothrow().quiet().text()
    ).trim()
    if (!local || local === remote) return
    if (remote && !(await isAncestor(`refs/remotes/origin/${trunk}`, `refs/heads/${trunk}`))) {
        console.error(`⚠ trunk ${trunk} has diverged from origin/${trunk}; not pushing it`)
        return
    }
    console.log(`→ pushing trunk ${trunk} (ahead of origin/${trunk})`)
    const res = await $`git -C ${repoRoot} push --quiet origin ${trunk}:${trunk}`.nothrow()
    if (res.exitCode !== 0) die(`failed to push trunk ${trunk}`)
}

async function runContinue(commonDir: string, repoRoot: string): Promise<never> {
    const pause = await readPause(commonDir)
    if (pause === null) die("no paused restack to continue")
    if (rebaseInProgress(commonDir)) {
        // core.editor=true keeps git from opening an editor for the resumed
        // commit's message.
        const res = await $`git -C ${repoRoot} -c core.editor=true rebase --continue`.nothrow()
        if (res.exitCode !== 0 || rebaseInProgress(commonDir)) {
            printPaused()
            process.exit(1)
        }
    }
    let exitCode = 0
    try {
        if (!(await executePlan(commonDir, repoRoot, pause.remaining, pause))) process.exit(1)
        exitCode = await ghRecordingPass(commonDir, repoRoot, pause)
    } catch (err) {
        if (!(err instanceof Refusal)) throw err
        console.error(`✗ ${err.message}`)
        exitCode = 1
    }
    await restoreAll(repoRoot, pause.rootHead, pause.detached)
    await Bun.file(pausePath(commonDir)).delete()
    process.exit(exitCode)
}

async function runAbort(commonDir: string, repoRoot: string): Promise<never> {
    const pause = await readPause(commonDir)
    if (pause === null) die("no paused restack to abort")
    if (rebaseInProgress(commonDir)) {
        // A plain git abort suffices whatever started the rebase: the
        // force-resets below restore every branch from originalTips.
        await $`git -C ${repoRoot} rebase --abort`.nothrow()
    }
    // The root must leave the stack branches before they can be force-reset:
    // git refuses to move a checked out branch.
    if ((await headState(repoRoot)) !== pause.rootHead && (await checkoutHead(repoRoot, pause.rootHead)) !== 0) {
        console.error(`⚠ failed to restore ${repoRoot} to ${pause.rootHead}`)
    }
    for (const [branch, sha] of Object.entries(pause.originalTips)) {
        if ((await tip(branch)) !== sha) {
            console.log(`← resetting ${branch} to ${sha.slice(0, 7)}`)
            await $`git branch -f ${branch} ${sha}`.quiet()
        }
    }
    await restoreAll(repoRoot, pause.rootHead, pause.detached)
    await Bun.file(pausePath(commonDir)).delete()
    console.log("✓ restack aborted; all branches restored")
    process.exit(0)
}

async function main() {
    const [modeArg, ...args] = process.argv.slice(2)
    const passthrough = ["view", "push", "submit"]
    const known = ["init", "rebase", "sync", "drop", "continue", "abort", ...passthrough]
    if (!known.includes(modeArg ?? "")) {
        die(`mode required (${known.join("|")}), got: ${modeArg ?? "(nothing)"}`)
    }
    if (modeArg === "init" && args.length < 2) die("init requires <base> <branch> [<branch>...]")

    // The wrapper owns the rebases, so gh flags are only meaningful if the
    // wrapper implements them too — anything unimplemented is rejected
    // rather than silently forwarded to the gh recording no-op.
    let preserveDates = false
    let remote = "origin"
    let down = false
    let up = false
    if (modeArg === "rebase" || modeArg === "sync") {
        for (let i = 0; i < args.length; i++) {
            const a = args[i] as string
            if (a === "--remote") {
                const v = args[++i]
                if (v === undefined) die("--remote requires a value")
                remote = v
            } else if (modeArg === "rebase" && a === "--downstack") down = true
            else if (modeArg === "rebase" && a === "--upstack") up = true
            else if (modeArg === "rebase" && a === "--preserve-dates") preserveDates = true
            else if (a === "--continue" || a === "--abort") {
                die(`use 'make restack-continue' / 'make restack-abort' instead of ${a}`)
            } else if (a === "--prune") {
                die("--prune is unsupported: it deletes local branches that worktrees hold; prune manually")
            } else die(`unsupported ${modeArg} argument: ${a}`)
        }
    }

    const invoking = (await $`git rev-parse --show-toplevel`.quiet().text()).trim()
    const commonDir = (await $`git rev-parse --path-format=absolute --git-common-dir`.quiet().text()).trim()
    const repoRoot = dirname(commonDir)

    if (modeArg === "continue") await runContinue(commonDir, repoRoot)
    if (modeArg === "abort") await runAbort(commonDir, repoRoot)
    if ((await readPause(commonDir)) !== null) {
        die("a paused restack exists — finish it with 'make restack-continue' or 'make restack-abort'")
    }

    if (modeArg === "drop") {
        const invokingHead = await headState(invoking)
        const context = invokingHead.startsWith("refs/heads/") ? invokingHead.slice("refs/heads/".length) : null
        let stack: Stack
        try {
            stack = await selectStack(await readStacks(commonDir), context)
        } catch (err) {
            if (err instanceof Refusal) die(err.message)
            throw err
        }
        const names = stack.branches.map(b => b.name)
        // Dropping only deletes local tracking metadata — no branch or file
        // mutations — so relaxed parking applies. The root is parked on a
        // member branch (not the trunk) so that gh resolves the right stack
        // even when several stacks share the trunk.
        const parkOn = context !== null && names.includes(context) ? context : (names[names.length - 1] as string)
        const rootHead = await headState(repoRoot)
        let holder: Worktree | undefined
        const parked = `refs/heads/${parkOn}` !== rootHead
        if (parked) {
            holder = (await listWorktrees()).find(wt => wt.branch === parkOn && wt.path !== repoRoot)
            if (holder) await $`git -C ${holder.path} checkout --quiet --detach`
            const res = await $`git -C ${repoRoot} checkout --quiet ${parkOn}`.nothrow()
            if (res.exitCode !== 0) {
                if (holder) await $`git -C ${holder.path} checkout --quiet ${parkOn}`.nothrow().quiet()
                die(`cannot check out ${parkOn} at ${repoRoot} (local changes in the way?)`)
            }
        }
        const res = await $`gh stack unstack --local`.cwd(repoRoot).nothrow()
        if (parked) {
            if ((await checkoutHead(repoRoot, rootHead)) !== 0) {
                console.error(`⚠ failed to restore ${repoRoot} to ${rootHead}`)
            }
            if (holder) {
                const back = await $`git -C ${holder.path} checkout --quiet ${parkOn}`.nothrow().quiet()
                if (back.exitCode !== 0) {
                    console.error(`⚠ failed to re-attach — run: git -C "${holder.path}" checkout "${parkOn}"`)
                }
            }
        }
        process.exit(res.exitCode)
    }

    if (passthrough.includes(modeArg as string)) {
        // Relaxed parking, so these commands target the invoking worktree's
        // stack: none of them mutate local branches or files, so detaching
        // the invoking worktree in place is safe even when dirty (HEAD stays
        // on the same commit), and the root checkout can rely on git's own
        // collision detection instead of requiring pristine trees.
        const invokingHead = await headState(invoking)
        const rootHead = await headState(repoRoot)
        let parkedBranch: string | null = null
        if (invoking !== repoRoot && invokingHead.startsWith("refs/heads/") && invokingHead !== rootHead) {
            const branch = invokingHead.slice("refs/heads/".length)
            await $`git -C ${invoking} checkout --quiet --detach`
            const res = await $`git -C ${repoRoot} checkout --quiet ${branch}`.nothrow()
            if (res.exitCode !== 0) {
                await $`git -C ${invoking} checkout --quiet ${branch}`.nothrow().quiet()
                die(`cannot check out ${branch} at ${repoRoot} (local changes in the way?)`)
            }
            parkedBranch = branch
        }

        let ghArgs = args
        if (modeArg !== "view" && ghArgs[0] === "--push-trunk") {
            ghArgs = ghArgs.slice(1)
            await pushTrunkIfAhead(repoRoot, commonDir)
        }
        const res = await $`gh stack ${modeArg} ${ghArgs}`.cwd(repoRoot).nothrow()

        if (parkedBranch !== null) {
            if ((await checkoutHead(repoRoot, rootHead)) !== 0) {
                console.error(`⚠ failed to restore ${repoRoot} to ${rootHead}`)
            }
            const back = await $`git -C ${invoking} checkout --quiet ${parkedBranch}`.nothrow().quiet()
            if (back.exitCode !== 0) {
                console.error(`⚠ failed to re-attach — run: git -C "${invoking}" checkout "${parkedBranch}"`)
            }
        }
        process.exit(res.exitCode)
    }

    const repoRootHead = await headState(repoRoot)
    const worktrees = await listWorktrees()

    const detached: Worktree[] = []
    let exitCode = 0
    let paused = false
    try {
        let park: string | null = null
        let preUnstack = false
        let ghArgs = args
        let toFree: string[] = []
        let plan: PlanStep[] = []
        const originalTips: Record<string, string> = {}
        if (modeArg === "init") {
            const [base, ...added] = args
            ;({ park, preUnstack, ghArgs, toFree } = await planInit(commonDir, base as string, added))
        } else {
            const invokingHead = await headState(invoking)
            const context = invokingHead.startsWith("refs/heads/") ? invokingHead.slice("refs/heads/".length) : null
            const stack = await selectStack(await readStacks(commonDir), context)
            plan = await buildRebasePlan(stack)
            // The trunk is deliberately not freed: nothing checks it out
            // (our rebases target its tip in place, and gh handles a trunk
            // it cannot fast-forward by rebasing onto the fetched origin
            // ref instead of the local branch).
            toFree = stack.branches.map(b => b.name)
            if (down || up) {
                const idx = plan.findIndex(s => s.branch === context)
                if (idx === -1) throw new Refusal("--downstack/--upstack require running from a stack branch")
                if (down && !up) plan = plan.slice(0, idx + 1)
                else if (up && !down) plan = plan.slice(idx)
            }
            for (const b of toFree) originalTips[b] = await tip(b)
            if (invoking !== repoRoot && context !== null) park = context
            ghArgs = [
                ...(down ? ["--downstack"] : []),
                ...(up ? ["--upstack"] : []),
                ...(preserveDates ? ["--preserve-dates"] : []),
                ...(remote !== "origin" ? ["--remote", remote] : []),
            ]
        }

        if (park !== null && `refs/heads/${park}` !== repoRootHead) {
            const holder = worktrees.find(wt => wt.branch === park && wt.path !== repoRoot)
            if (holder) await assertDetachable(holder.path)
            await assertDetachable(repoRoot)
            if (holder) {
                console.log(`→ detaching ${holder.branch} in ${holder.path}`)
                await $`git -C ${holder.path} checkout --quiet --detach`
                detached.push(holder)
            }
            await $`git -C ${repoRoot} checkout --quiet ${park}`
        }
        if (modeArg !== "init") await assertDetachable(repoRoot)

        const toDetach = worktrees.filter(
            wt =>
                wt.path !== repoRoot &&
                wt.branch !== null &&
                toFree.includes(wt.branch) &&
                !detached.some(d => d.path === wt.path),
        )

        // Validate everything before detaching anything, so a refusal never
        // leaves a worktree detached.
        for (const wt of toDetach) await assertDetachable(wt.path)
        for (const wt of toDetach) {
            console.log(`→ detaching ${wt.branch} in ${wt.path}`)
            await $`git -C ${wt.path} checkout --quiet --detach`
            detached.push(wt)
        }

        if (modeArg === "init") {
            if (preUnstack) {
                exitCode = await attempt(() => $`gh stack unstack --local`.cwd(repoRoot))
            }
            if (exitCode === 0) {
                const [base, ...branches] = ghArgs
                exitCode = await attempt(() => $`gh stack init --base ${base} ${branches}`.cwd(repoRoot))
            }
        } else {
            const pauseBase: Omit<Pause, "remaining"> = {
                mode: modeArg as Mode,
                rootHead: repoRootHead,
                detached,
                originalTips,
                ghArgs,
                preserveDates,
                remote,
            }
            if (!(await executePlan(commonDir, repoRoot, plan, pauseBase))) {
                paused = true
            } else {
                const gh = await ghRecordingPass(commonDir, repoRoot, { ...pauseBase, remaining: [] })
                if (gh === -1) paused = true
                else exitCode = gh
            }
        }
    } catch (err) {
        if (!(err instanceof Refusal)) throw err
        console.error(`✗ ${err.message}; refusing to touch worktrees`)
        exitCode = 1
    }

    if (paused) process.exit(1)
    await restoreAll(repoRoot, repoRootHead, detached)
    process.exit(exitCode)
}

await main()
