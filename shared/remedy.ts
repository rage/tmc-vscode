import { z } from "zod"

/**
 * A command a webview may ask the host to run. The webview cannot pass arguments: the host
 * supplies them, `testMyCode.logLevel` for openSettings, this extension's id for
 * openIssueReporter, and the exercise the screen shows for the exercise commands.
 */
export const RunnableCommandSchema = z.enum([
  "tmc.changeTmcDataPath",
  "tmc.enrollOnCourse",
  "tmc.logs",
  "tmc.myCourses",
  "tmc.openTroubleshooting",
  "tmc.showAiUseProblem",
  "tmc.showMoocLogin",
  "tmc.showSubmissionSize",
  "tmc.submitExercise",
  "tmc.trustCourseWorkspace",
  "tmc.viewInitializationErrorHelp",
  "tmcTreeView.refreshCourses",
  "workbench.action.restartExtensionHost",
  "workbench.action.openSettings",
  "workbench.action.openIssueReporter",
  "workbench.extensions.action.checkForUpdates",
])

export type RunnableCommand = z.infer<typeof RunnableCommandSchema>

/** A failure's remedy, shown as a button that runs `command` or opens `url` in the browser. */
export const RemedySchema = z.union([
  z.object({ label: z.string(), command: RunnableCommandSchema }),
  z.object({ label: z.string(), url: z.url() }),
])

export type Remedy = z.infer<typeof RemedySchema>
