import * as fs from "fs-extra"
import * as vscode from "vscode"

import { ActionKeys } from "../../shared/lib"
import {
  bringBackMovedExercises,
  findAccountSwitch,
  moocAccountIdOf,
  moveExercisesAside,
  refreshLocalExercises,
} from "../actions"
import type { ReadyActionContext } from "../actions/types"
import type { NotificationButton } from "../api/dialog"
import type { ReportedActionSpec } from "../ui/actionRegistry"
import { runAction } from "../ui/actionRegistry"
import { submissionViews } from "../ui/submissionViews"
import { isGoneFromReachableParent, Logger, SerialQueue } from "../utilities"

function openFolderButton(folder: string): NotificationButton {
  return [
    "Open Folder",
    (): void => void vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(folder)),
  ]
}

/**
 * After a login, checks whether the exercises on disk belong to the account that logged in.
 * When only other accounts' are there, closes their submissions and offers to move their
 * exercises aside; otherwise records the account as theirs. Then brings back the account's own
 * exercises that an earlier login moved aside.
 */
export function handOverExercises(actionContext: ReadyActionContext): Promise<void> {
  // A login and the account check it triggers must not both offer to move the exercises.
  return handOverQueue.run(() => handOverOnce(actionContext))
}

const handOverQueue = new SerialQueue()

async function handOverOnce(
  actionContext: ReadyActionContext,
  knownAccountId?: string,
): Promise<void> {
  const accountSwitch = await findAccountSwitch(actionContext, knownAccountId)
  if (accountSwitch.err) {
    Logger.warn("Could not tell which account logged in", accountSwitch.val)
    return
  }
  if (accountSwitch.val === undefined) {
    return
  }
  const { accountId, isSwitch } = accountSwitch.val
  checkedAccountId = accountId
  if (isSwitch && !(await offerToMoveAside(actionContext, accountId))) {
    return
  }
  await bringBackOwnExercises(actionContext, accountId)
}

/** The account {@link handOverExercises} last checked the exercises against in this window. */
let checkedAccountId: string | undefined

/**
 * Runs {@link handOverExercises} when `accountId` is not the account last checked, as when
 * another window logged in as someone else or courses.mooc.fi named the account only later.
 */
export function handOverExercisesOnAccountChange(
  actionContext: ReadyActionContext,
  accountId: string,
): Promise<void> {
  // Checked in the queue, as a check queued before this one may have covered the account.
  return handOverQueue.run(async () => {
    // The session may have changed while this waited behind another handover.
    const isCurrent = moocAccountIdOf(actionContext.authState) === accountId
    if (isCurrent && accountId !== checkedAccountId) {
      await handOverOnce(actionContext, accountId)
    }
  })
}

/**
 * Asks whether to move another account's exercises aside, and records the outcome.
 *
 * @returns Whether the exercises folder is now `accountId`'s alone.
 */
async function offerToMoveAside(
  actionContext: ReadyActionContext,
  accountId: string,
): Promise<boolean> {
  const { dialog } = actionContext
  const { accountHandover, keptCopies, resources } = actionContext.startup
  submissionViews.clear()
  // The paste links and fingerprints are the other account's.
  await keptCopies.clear()
  const isMovedAside = await dialog.choose(
    "These exercises belong to another MOOC.fi account. Move them aside?",
    {
      detail:
        `They move out of ${resources.projectsDirectory ?? "the exercises folder"} and come ` +
        "back when that account logs in here again. Nothing is deleted.",
    },
    ["Move Aside", true],
    ["Keep Here", false],
  )
  if (isMovedAside === undefined) {
    return false
  }
  if (!isMovedAside) {
    await accountHandover.addExercisesAccountId(accountId)
    return false
  }
  const previousOwners = accountHandover.exercisesAccountIds
  const moved = await runAction(
    dialog,
    handOverAction(
      "Moving the other account's exercises aside",
      "Could not move the exercises aside.",
    ),
    async () => {
      const folder = await moveExercisesAside(actionContext)
      if (folder.err) {
        return folder
      }
      // Their courses and progress are theirs too, and must not show to whoever logged in now.
      const courses = await actionContext.startup.userData.takeAllCourses()
      if (courses.err) {
        Logger.warn("Could not set the other account's courses aside", courses.val)
      }
      await accountHandover.recordMovedAside({
        folder: folder.val,
        accountIds: previousOwners,
        courses: courses.ok ? courses.val : undefined,
      })
      await accountHandover.setExercisesAccountIds([accountId])
      return folder
    },
  )
  if (moved.err) {
    return false
  }
  void dialog.notification(
    `Moved the other account's exercises to ${moved.val}. They come back when that account ` +
      "logs in here again.",
    openFolderButton(moved.val),
  )
  return true
}

/** Moving the exercises folder from one account to another, which nothing else may run beside. */
function handOverAction(label: string, failure: string): ReportedActionSpec {
  return {
    key: ActionKeys.global("handOver"),
    label,
    feedback: { kind: "notification" },
    whenRunning: "join",
    failure: { failure },
  }
}

/** Moves back the newest of `accountId`'s exercises that were moved aside, if any remain. */
async function bringBackOwnExercises(
  actionContext: ReadyActionContext,
  accountId: string,
): Promise<void> {
  const { dialog } = actionContext
  const { accountHandover } = actionContext.startup
  const own = accountHandover.movedAside.filter((moved) => moved.accountIds.includes(accountId))
  const states = await Promise.all(
    own.map(async (moved) => ({
      moved,
      isPresent: await fs.pathExists(moved.folder),
      isGone: await isGoneFromReachableParent(moved.folder),
    })),
  )
  for (const { moved } of states.filter(({ isGone }) => isGone)) {
    await accountHandover.forgetMovedAside(moved.folder)
  }
  const newest = states.findLast(({ isPresent }) => isPresent)?.moved
  if (!newest) {
    return
  }
  const brought = await runAction(
    dialog,
    handOverAction("Bringing back your exercises", "Could not bring back your exercises."),
    () => bringBackMovedExercises(actionContext, newest.folder),
  )
  if (brought.err) {
    return
  }
  if (!brought.val) {
    void dialog.notification(
      `Your exercises from an earlier login are still in ${newest.folder}: the exercises ` +
        "folder already has other files in it.",
      openFolderButton(newest.folder),
    )
    return
  }
  if (newest.courses) {
    const restored = await actionContext.startup.userData.restoreCourses(newest.courses)
    if (restored.err) {
      Logger.warn("Could not bring back the courses set aside with the exercises", restored.val)
    }
    // The exercises came back before their courses, which they are listed under.
    await refreshLocalExercises(actionContext)
  }
  await accountHandover.forgetMovedAside(newest.folder)
  await accountHandover.setExercisesAccountIds(newest.accountIds)
  void dialog.notification("Brought back your exercises that another login moved aside.")
}
